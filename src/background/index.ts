import {
  SIDEPANEL_PORT_NAME,
  type BgToSidePanelMessage,
  type ContentToBgMessage,
  type SidePanelToBgMessage,
} from '../shared/protocol';
import type { ActiveTabInfo } from '../shared/types';
import { McpBridgeController } from './mcpBridge';

const KEEPALIVE_ALARM_NAME = 'chrome-use-bridge-keepalive';

const ports = new Set<chrome.runtime.Port>();

function broadcast(message: BgToSidePanelMessage): void {
  for (const port of Array.from(ports)) {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }
}

function sendWithTimeout(
  tabId: number,
  message: { type: 'PING' },
  timeoutMs = 600
): Promise<{ ok?: boolean } | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    chrome.tabs
      .sendMessage(tabId, message)
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve((res as { ok?: boolean }) ?? null);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

export async function ensureContentScript(tabId: number): Promise<boolean> {
  const ping = await sendWithTimeout(tabId, { type: 'PING' });
  if (ping?.ok) {
    return true;
  }

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return false;
  }

  const url = tab.url ?? '';
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return false;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  } catch {
    return false;
  }

  const verify = await sendWithTimeout(tabId, { type: 'PING' }, 1000);
  return Boolean(verify?.ok);
}

const bridge = new McpBridgeController({
  emit: broadcast,
  ensureContentScript,
});

const ready = bridge.init();

function configureSidePanel(): void {
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
}

function ensureKeepaliveAlarm(): void {
  try {
    chrome.alarms?.create?.(KEEPALIVE_ALARM_NAME, { periodInMinutes: 1 });
  } catch {
    // alarms API optional in restricted test environments
  }
}

configureSidePanel();
ensureKeepaliveAlarm();

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanel();
  ensureKeepaliveAlarm();
});

chrome.runtime.onStartup?.addListener(() => {
  ensureKeepaliveAlarm();
  void ready.then(() => bridge.ensureConnected());
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM_NAME) {
    void ready.then(() => bridge.ensureConnected());
  }
});

async function handlePortMessage(
  port: chrome.runtime.Port,
  message: SidePanelToBgMessage
): Promise<void> {
  await ready;

  switch (message.type) {
    case 'GET_STATE': {
      await bridge.refreshActiveTab();
      port.postMessage({
        type: 'STATE_SYNC',
        state: bridge.getState(),
      } satisfies BgToSidePanelMessage);
      break;
    }

    case 'GET_SETTINGS': {
      port.postMessage({
        type: 'SETTINGS_SYNC',
        settings: bridge.getSettings(),
      } satisfies BgToSidePanelMessage);
      break;
    }

    case 'SAVE_SETTINGS': {
      await bridge.updateSettings(message.settings);
      broadcast({ type: 'TOAST', level: 'success', text: 'Settings saved.' });
      break;
    }

    case 'UPDATE_SETTING': {
      await bridge.patchSettings(message.patch);
      break;
    }

    case 'CONNECT_BRIDGE': {
      bridge.connect();
      break;
    }

    case 'DISCONNECT_BRIDGE': {
      bridge.disconnect(true);
      break;
    }

    case 'STOP_CURRENT': {
      bridge.stopCurrent('Stopped by user.');
      break;
    }

    case 'CLEAR_LOGS': {
      await bridge.clearLogs();
      break;
    }

    case 'CONFIRM_RESPONSE': {
      bridge.respondConfirmation(message.requestId, message.approved);
      break;
    }
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== SIDEPANEL_PORT_NAME) return;

  ports.add(port);

  port.onMessage.addListener((msg: unknown) => {
    if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') {
      return;
    }
    void handlePortMessage(port, msg as SidePanelToBgMessage);
  });

  port.onDisconnect.addListener(() => {
    ports.delete(port);
  });
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const msg = message as Partial<ContentToBgMessage> | undefined;
  if (msg?.type === 'USER_STOP_REQUESTED') {
    bridge.stopCurrent('Stopped from page overlay.');
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

function toActiveTabInfo(tab: chrome.tabs.Tab | undefined): ActiveTabInfo | undefined {
  if (!tab || typeof tab.id !== 'number') return undefined;
  return {
    id: tab.id,
    url: tab.url ?? '',
    title: tab.title ?? '',
  };
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs
    .get(tabId)
    .then((tab) => {
      bridge.setActiveTab(toActiveTabInfo(tab));
    })
    .catch(() => {
      bridge.setActiveTab(undefined);
    });
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (!tab.active) return;
  if (changeInfo.url || changeInfo.title || changeInfo.status === 'complete') {
    bridge.setActiveTab(toActiveTabInfo(tab));
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  bridge.handleTabRemoved(tabId);
});

chrome.tabGroups?.onRemoved?.addListener((group) => {
  if (typeof group?.id === 'number') {
    bridge.handleGroupRemoved(group.id);
  }
});
