import type { BgToContentMessage } from '../shared/protocol';
import type { ActionRequest } from '../shared/types';
import { executeAction } from './actions';
import {
  capturePageSnapshot,
  getElementViewportRect,
  inspectTarget,
  resolveElement,
} from './domSnapshot';
import { flashTarget, hideSomLabels, setAgentActive, showSomLabels } from './overlay';

const FLASH_TOOLS = new Set<ActionRequest['tool']>([
  'click',
  'double_click',
  'type',
  'select',
  'hover',
]);

function highlightActionTarget(action: ActionRequest): void {
  if (!FLASH_TOOLS.has(action.tool)) {
    return;
  }
  const el = resolveElement(action.id, action.selector);
  if (el) {
    const rect = getElementViewportRect(el);
    if (rect.width > 0 && rect.height > 0) {
      flashTarget(rect);
      return;
    }
  }
  if (typeof action.x === 'number' && typeof action.y === 'number') {
    flashTarget(undefined, action.x, action.y);
  }
}

function initContentScript(): void {
  const win = window as unknown as Record<string, unknown>;
  if (win.__chromeUseInjected) {
    return;
  }
  win.__chromeUseInjected = true;

  chrome.runtime.onMessage.addListener(
    (
      message: BgToContentMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ): boolean | void => {
      if (!message || typeof message !== 'object' || !('type' in message)) {
        return;
      }

      switch (message.type) {
        case 'PING': {
          sendResponse({ ok: true });
          return;
        }
        case 'OBSERVE_PAGE': {
          try {
            const snapshot = capturePageSnapshot(message.maxElements, message.maxTextChars);
            sendResponse(snapshot);
          } catch (err) {
            sendResponse({
              ok: false,
              message: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }
        case 'EXECUTE_ACTION': {
          highlightActionTarget(message.action);
          executeAction(message.action)
            .then((result) => sendResponse(result))
            .catch((err) =>
              sendResponse({
                ok: false,
                message: err instanceof Error ? err.message : String(err),
              }),
            );
          return true;
        }
        case 'SHOW_SOM_LABELS': {
          showSomLabels(message.elements);
          sendResponse({ ok: true });
          return;
        }
        case 'HIDE_SOM_LABELS': {
          hideSomLabels();
          sendResponse({ ok: true });
          return;
        }
        case 'SET_AGENT_ACTIVE': {
          setAgentActive(message.active, message.statusText);
          sendResponse({ ok: true });
          return;
        }
        case 'FLASH_TARGET': {
          flashTarget(message.rect, message.x, message.y);
          sendResponse({ ok: true });
          return;
        }
        case 'INSPECT_TARGET': {
          try {
            sendResponse(inspectTarget(message.id, message.selector));
          } catch {
            sendResponse(null);
          }
          return;
        }
      }
    },
  );
}

initContentScript();
