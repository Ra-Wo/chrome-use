import type { BgToContentMessage } from '../shared/protocol';
import type {
  ActionRequest,
  ActionResult,
  ActiveTabInfo,
  AgentToolName,
  BridgeToolName,
  ExtensionSettings,
  InteractiveElementInfo,
  PageSnapshot,
  RiskLevel,
  TargetInspectInfo,
} from '../shared/types';
import { CdpController } from './cdpController';
import { evaluateActionSafety, evaluateDomainAccess, isSensitiveInputField } from './safety';

const TAB_LOAD_TIMEOUT_MS = 12000;
const SOM_PAINT_DELAY_MS = 65;
const OVERLAY_IDLE_HIDE_MS = 2500;
const AGENT_GROUP_TITLE = 'Chrome Use';

export interface ToolExecutionContext {
  commandId: string;
  settings: ExtensionSettings;
  signal: AbortSignal;
  onActiveTabChanged: (tab: ActiveTabInfo | undefined) => void;
  getConnectionInfo: () => { connected: boolean; endpoint: string; extensionVersion: string };
}

export interface ToolExecutionOutcome {
  ok: boolean;
  summary: string;
  result?: unknown;
  resultText?: string;
  error?: string;
  image?: { data: string; mimeType: string };
  screenshotDataUrl?: string;
  risk?: RiskLevel;
  needsConfirmation?: boolean;
  denied?: boolean;
  cancelled?: boolean;
  tabId?: number;
  url?: string;
  maskedArgs: Record<string, unknown>;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

function isRestrictedUrl(url: string | undefined): boolean {
  if (!url) return true;
  return !(url.startsWith('http://') || url.startsWith('https://'));
}

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/s);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function elementDisplayLabel(
  el: Pick<InteractiveElementInfo | TargetInspectInfo, 'text' | 'name' | 'placeholder'> | undefined
): string {
  if (!el) return '';
  return [el.text, el.name, el.placeholder]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .join(' ')
    .trim();
}

export function summarizeBridgeTool(
  tool: BridgeToolName,
  args: Record<string, unknown>,
  el?: Pick<InteractiveElementInfo | TargetInspectInfo, 'text'>,
  isSensitiveType = false
): string {
  const label = el?.text
    ? ` "${el.text.slice(0, 40)}"`
    : args.id !== undefined
      ? ` #${args.id}`
      : '';

  switch (tool) {
    case 'status':
      return 'Check bridge status';
    case 'list_tabs':
      return 'List open tabs';
    case 'active_tab':
      return 'Get active tab';
    case 'new_tab':
      return args.url ? `Open tab: ${String(args.url).slice(0, 48)}` : 'Open new tab';
    case 'switch_tab':
      return `Switch to tab #${String(args.tabId ?? args.id ?? '')}`;
    case 'close_tab':
      return args.tabId !== undefined || args.id !== undefined
        ? `Close tab #${String(args.tabId ?? args.id)}`
        : 'Close current tab';
    case 'navigate':
      return `Navigate to ${String(args.url ?? '').slice(0, 60)}`;
    case 'go_back':
      return 'Go back';
    case 'go_forward':
      return 'Go forward';
    case 'reload':
      return 'Reload page';
    case 'observe':
      return args.includeScreenshot ? 'Observe page + screenshot' : 'Observe page elements';
    case 'screenshot':
      return args.showMarks ? 'Capture screenshot (with marks)' : 'Capture screenshot';
    case 'click':
      return `Click${label || (args.x !== undefined ? ` (${args.x}, ${args.y})` : ' element')}`;
    case 'double_click':
      return `Double-click${label || ' element'}`;
    case 'hover':
      return `Hover${label || ' element'}`;
    case 'type': {
      if (isSensitiveType) {
        return `Type into sensitive field${label}`;
      }
      const preview = typeof args.text === 'string' ? args.text.slice(0, 32) : '';
      return `Type "${preview}"${label ? ` into${label}` : ''}`;
    }
    case 'clear':
      return `Clear${label || ' field'}`;
    case 'select':
      return `Select "${String(args.value ?? '')}"${label ? ` in${label}` : ''}`;
    case 'scroll':
      return `Scroll ${String(args.direction ?? 'down')}`;
    case 'press_key':
      return `Press ${String(args.key ?? 'key')}`;
    case 'extract_text':
      return `Extract text${label || ' from page'}`;
    case 'wait':
      return args.selector ? `Wait for ${String(args.selector)}` : `Wait ${String(args.ms ?? 1000)}ms`;
    case 'upload_file': {
      const count = Array.isArray(args.files) ? args.files.length : 0;
      return `Upload ${count} file${count === 1 ? '' : 's'}${label}`;
    }
    case 'download':
      return `Download ${String(args.filename || args.url || '').slice(0, 48)}`;
    case 'list_downloads':
      return 'List recent downloads';
  }
}

export class ToolExecutor {
  private readonly ensureContentScript: (tabId: number) => Promise<boolean>;
  private readonly cdp = new CdpController();
  private readonly snapshotCache = new Map<number, PageSnapshot>();
  private readonly agentGroupIdsByWindow = new Map<number, number>();
  private readonly agentTabIds = new Set<number>();
  private activeOverlayTabId: number | null = null;
  private overlayHideTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ensureContentScript: (tabId: number) => Promise<boolean>) {
    this.ensureContentScript = ensureContentScript;
  }

  private async sendToTab<T = unknown>(
    tabId: number,
    message: BgToContentMessage
  ): Promise<T | null> {
    try {
      return (await chrome.tabs.sendMessage(tabId, message)) as T;
    } catch {
      return null;
    }
  }

  private cancelOverlayHideTimer(): void {
    if (this.overlayHideTimer !== null) {
      clearTimeout(this.overlayHideTimer);
      this.overlayHideTimer = null;
    }
  }

  private async setOverlayActive(
    tabId: number,
    active: boolean,
    statusText?: string
  ): Promise<void> {
    this.cancelOverlayHideTimer();
    if (active) {
      if (this.activeOverlayTabId !== null && this.activeOverlayTabId !== tabId) {
        await this.sendToTab(this.activeOverlayTabId, { type: 'HIDE_SOM_LABELS' });
        await this.sendToTab(this.activeOverlayTabId, {
          type: 'SET_AGENT_ACTIVE',
          active: false,
        });
      }
      this.activeOverlayTabId = tabId;
    } else if (this.activeOverlayTabId === tabId) {
      this.activeOverlayTabId = null;
    }
    await this.sendToTab(tabId, { type: 'SET_AGENT_ACTIVE', active, statusText });
  }

  scheduleOverlayHide(): void {
    this.cancelOverlayHideTimer();
    if (this.activeOverlayTabId === null) return;
    this.overlayHideTimer = setTimeout(() => {
      this.overlayHideTimer = null;
      void this.hideOverlayNow();
    }, OVERLAY_IDLE_HIDE_MS);
  }

  async hideOverlayNow(): Promise<void> {
    this.cancelOverlayHideTimer();
    if (this.activeOverlayTabId !== null) {
      const tabId = this.activeOverlayTabId;
      this.activeOverlayTabId = null;
      await this.sendToTab(tabId, { type: 'HIDE_SOM_LABELS' });
      await this.sendToTab(tabId, { type: 'SET_AGENT_ACTIVE', active: false });
    }
  }

  async cleanup(): Promise<void> {
    await this.hideOverlayNow();
    await this.cdp.detachAll();
  }

  handleTabRemoved(tabId: number): void {
    this.snapshotCache.delete(tabId);
    this.agentTabIds.delete(tabId);
    if (this.activeOverlayTabId === tabId) {
      this.activeOverlayTabId = null;
    }
  }

  handleGroupRemoved(groupId: number): void {
    for (const [windowId, cachedGroupId] of this.agentGroupIdsByWindow.entries()) {
      if (cachedGroupId === groupId) {
        this.agentGroupIdsByWindow.delete(windowId);
      }
    }
  }

  private isAgentTab(tabId: number | undefined, groupId: number | undefined): boolean {
    if (typeof tabId === 'number' && this.agentTabIds.has(tabId)) {
      return true;
    }
    if (typeof groupId === 'number' && groupId >= 0) {
      for (const cachedGroupId of this.agentGroupIdsByWindow.values()) {
        if (cachedGroupId === groupId) {
          return true;
        }
      }
    }
    return false;
  }

  private async refreshAgentGroupsForWindow(windowId: number | undefined): Promise<void> {
    if (typeof windowId !== 'number' || !chrome.tabGroups?.query) return;
    try {
      const matches = await chrome.tabGroups.query({
        windowId,
        title: AGENT_GROUP_TITLE,
      });
      if (matches[0] && typeof matches[0].id === 'number') {
        this.agentGroupIdsByWindow.set(windowId, matches[0].id);
      }
    } catch {
      // Ignore if tabGroups API is unavailable in this window/environment
    }
  }

  private async addTabToAgentGroup(tab: chrome.tabs.Tab): Promise<number | undefined> {
    if (
      typeof tab.id !== 'number' ||
      typeof tab.windowId !== 'number' ||
      !chrome.tabs?.group ||
      !chrome.tabGroups?.update
    ) {
      return undefined;
    }

    try {
      let groupId = this.agentGroupIdsByWindow.get(tab.windowId);

      if (typeof groupId === 'number') {
        try {
          const existing = await chrome.tabGroups.get(groupId);
          if (existing.windowId !== tab.windowId) {
            groupId = undefined;
          }
        } catch {
          this.agentGroupIdsByWindow.delete(tab.windowId);
          groupId = undefined;
        }
      }

      if (groupId === undefined && chrome.tabGroups?.query) {
        const matches = await chrome.tabGroups.query({
          windowId: tab.windowId,
          title: AGENT_GROUP_TITLE,
        });
        if (matches[0] && typeof matches[0].id === 'number') {
          groupId = matches[0].id;
        }
      }

      if (typeof groupId === 'number') {
        await chrome.tabs.group({ groupId, tabIds: [tab.id] });
      } else {
        const newGroupId = await chrome.tabs.group({
          createProperties: { windowId: tab.windowId },
          tabIds: [tab.id],
        });
        await chrome.tabGroups.update(newGroupId, {
          title: AGENT_GROUP_TITLE,
          color: 'grey',
        });
        groupId = newGroupId;
      }

      this.agentGroupIdsByWindow.set(tab.windowId, groupId);
      this.agentTabIds.add(tab.id);
      return groupId;
    } catch {
      // Never fail new_tab if grouping is unsupported on a special/incognito window
      return undefined;
    }
  }

  async resolveTab(explicitTabId?: number): Promise<chrome.tabs.Tab | null> {
    try {
      if (typeof explicitTabId === 'number' && Number.isFinite(explicitTabId)) {
        return await chrome.tabs.get(explicitTabId);
      }
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tabs[0]) return tabs[0];
      const fallback = await chrome.tabs.query({ active: true, currentWindow: true });
      return fallback[0] ?? null;
    } catch {
      return null;
    }
  }

  private toActiveTabInfo(tab: chrome.tabs.Tab): ActiveTabInfo | undefined {
    if (typeof tab.id !== 'number') return undefined;
    return {
      id: tab.id,
      url: tab.url ?? '',
      title: tab.title ?? '',
    };
  }

  private startNavigationWait(
    tabId: number,
    previousUrl: string,
    timeoutMs: number,
    signal: AbortSignal
  ): { promise: Promise<void>; cancel: () => void } {
    let settled = false;
    let sawLoading = false;
    let sawUrlChange = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let urlSettleTimer: ReturnType<typeof setTimeout> | null = null;
    let resolveFn: () => void = () => {};

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (urlSettleTimer !== null) {
        clearTimeout(urlSettleTimer);
        urlSettleTimer = null;
      }
      chrome.tabs.onUpdated.removeListener(onUpdated);
      signal.removeEventListener('abort', finish);
    };

    const finish = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveFn();
    };

    const onUpdated = (
      updatedId: number,
      info: { status?: string; url?: string }
    ): void => {
      if (updatedId !== tabId) return;
      if (info.status === 'loading') {
        sawLoading = true;
        if (urlSettleTimer !== null) {
          clearTimeout(urlSettleTimer);
          urlSettleTimer = null;
        }
      }
      if (typeof info.url === 'string' && info.url !== previousUrl) {
        sawUrlChange = true;
        if (!sawLoading && urlSettleTimer === null) {
          // Covers SPA pushState / hash / bfcache navigations where status stays 'complete'
          urlSettleTimer = setTimeout(finish, 400);
        }
      }
      if (info.status === 'complete' && (sawLoading || sawUrlChange)) {
        finish();
      }
    };

    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve;
      if (signal.aborted) {
        settled = true;
        resolve();
        return;
      }
      timer = setTimeout(finish, timeoutMs);
      chrome.tabs.onUpdated.addListener(onUpdated);
      signal.addEventListener('abort', finish, { once: true });
    });

    return { promise, cancel: finish };
  }

  private async navigateHistory(
    tabId: number,
    direction: 'back' | 'forward',
    beforeUrl: string,
    signal: AbortSignal
  ): Promise<{ ok: boolean; error?: string; url?: string }> {
    const label = direction === 'back' ? 'go back' : 'go forward';
    const navWait = this.startNavigationWait(tabId, beforeUrl, TAB_LOAD_TIMEOUT_MS, signal);

    try {
      if (direction === 'back') {
        await chrome.tabs.goBack(tabId);
      } else {
        await chrome.tabs.goForward(tabId);
      }
      await navWait.promise;
      await sleep(150, signal);
      const updated = await chrome.tabs.get(tabId).catch(() => null);
      return { ok: true, url: updated?.url ?? beforeUrl };
    } catch (nativeErr) {
      navWait.cancel();
      if (isAbortError(nativeErr)) throw nativeErr;

      // Chromium workaround: chrome.tabs.goBack/goForward can throw
      // "Cannot find a next page in history." even when history.length >= 2.
      if (isRestrictedUrl(beforeUrl)) {
        return {
          ok: false,
          error: `Failed to ${label}: ${nativeErr instanceof Error ? nativeErr.message : String(nativeErr)}`,
        };
      }

      const fallbackWait = this.startNavigationWait(tabId, beforeUrl, 6000, signal);
      try {
        const execResults = await chrome.scripting.executeScript({
          target: { tabId },
          func: (dir: 'back' | 'forward') => {
            const len = history.length;
            if (dir === 'back') {
              history.back();
            } else {
              history.forward();
            }
            return len;
          },
          args: [direction],
        });
        const historyLength =
          typeof execResults?.[0]?.result === 'number' ? execResults[0].result : 0;

        await fallbackWait.promise;
        await sleep(200, signal);

        const updated = await chrome.tabs.get(tabId).catch(() => null);
        const afterUrl = updated?.url ?? beforeUrl;
        if (afterUrl !== beforeUrl) {
          return { ok: true, url: afterUrl };
        }
        if (historyLength <= 1) {
          return {
            ok: false,
            error: `Cannot ${label}: no ${direction} entry in tab history (history.length=${historyLength}).`,
          };
        }
        return {
          ok: false,
          error: `Failed to ${label}: page URL did not change (history.length=${historyLength}).`,
        };
      } catch (fallbackErr) {
        fallbackWait.cancel();
        if (isAbortError(fallbackErr)) throw fallbackErr;
        return {
          ok: false,
          error: `Failed to ${label}: ${nativeErr instanceof Error ? nativeErr.message : String(nativeErr)}`,
        };
      }
    }
  }

  private async waitForDownload(
    downloadId: number,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<chrome.downloads.DownloadItem | undefined> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = async (): Promise<void> => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.downloads.onChanged.removeListener(onChanged);
        signal.removeEventListener('abort', onAbort);
        const found = await chrome.downloads.search({ id: downloadId }).catch(() => []);
        resolve(found[0]);
      };
      const onAbort = (): void => {
        void finish();
      };
      const onChanged = (delta: chrome.downloads.DownloadDelta): void => {
        if (delta.id !== downloadId) return;
        const nextState = delta.state?.current;
        if (nextState === 'complete' || nextState === 'interrupted') {
          void finish();
        }
      };

      const timer = setTimeout(() => {
        void finish();
      }, timeoutMs);

      chrome.downloads.onChanged.addListener(onChanged);
      signal.addEventListener('abort', onAbort, { once: true });

      // Check immediately in case the download already finished before listener attached
      void chrome.downloads.search({ id: downloadId }).then((items) => {
        const current = items[0];
        if (current && (current.state === 'complete' || current.state === 'interrupted')) {
          void finish();
        }
      }).catch(() => {});
    });
  }

  private async waitForTabComplete(
    tabId: number,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<void> {
    try {
      const current = await chrome.tabs.get(tabId);
      if (current.status === 'complete') return;
    } catch {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const onUpdated = (updatedId: number, info: { status?: string }): void => {
        if (updatedId === tabId && info.status === 'complete') {
          finish();
        }
      };
      const timer = setTimeout(finish, timeoutMs);
      chrome.tabs.onUpdated.addListener(onUpdated);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  private async captureTabScreenshot(
    tab: chrome.tabs.Tab,
    showMarks: boolean,
    elements: InteractiveElementInfo[] | undefined,
    signal: AbortSignal
  ): Promise<{ image?: { data: string; mimeType: string }; dataUrl?: string; error?: string }> {
    if (!tab.active || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') {
      return {
        error: `Tab #${tab.id ?? '?'} is not active in its window. Switch to it before taking a screenshot.`,
      };
    }

    if (isRestrictedUrl(tab.url)) {
      return {
        error: `Cannot capture screenshot on restricted browser page (${tab.url ?? 'unknown'}).`,
      };
    }

    const injected = showMarks ? await this.ensureContentScript(tab.id) : false;
    try {
      if (showMarks && injected && elements && elements.length > 0) {
        const somItems = elements.slice(0, 100).map((el) => ({
          id: el.id,
          rect: el.rect,
        }));
        await this.sendToTab(tab.id, { type: 'SHOW_SOM_LABELS', elements: somItems });
        await sleep(SOM_PAINT_DELAY_MS, signal);
      }

      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: 'png',
      });
      const parsed = parseDataUrl(dataUrl);
      if (!parsed) {
        return { error: 'Screenshot returned unexpected data format.' };
      }
      return {
        image: { data: parsed.data, mimeType: parsed.mimeType },
        dataUrl,
      };
    } catch (err) {
      if (isAbortError(err)) throw err;
      return {
        error: `Failed to capture screenshot: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      if (showMarks && typeof tab.id === 'number') {
        await this.sendToTab(tab.id, { type: 'HIDE_SOM_LABELS' });
      }
    }
  }

  private async tryCdpAction(
    tabId: number,
    action: ActionRequest,
    targetEl: InteractiveElementInfo | undefined,
    useCdp: boolean
  ): Promise<ActionResult | null> {
    if (!useCdp) return null;

    const getCoords = (): { x: number; y: number } | null => {
      if (targetEl && targetEl.rect.width > 0 && targetEl.rect.height > 0) {
        return {
          x: targetEl.rect.x + targetEl.rect.width / 2,
          y: targetEl.rect.y + targetEl.rect.height / 2,
        };
      }
      if (typeof action.x === 'number' && typeof action.y === 'number') {
        return { x: action.x, y: action.y };
      }
      return null;
    };

    if (action.tool === 'click' || action.tool === 'double_click') {
      const coords = getCoords();
      if (!coords) return null;
      const ok = await this.cdp.clickAt(
        tabId,
        coords.x,
        coords.y,
        action.tool === 'double_click'
      );
      return ok
        ? {
            ok: true,
            message: `Clicked at (${Math.round(coords.x)}, ${Math.round(coords.y)}) via CDP.`,
          }
        : null;
    }

    if (action.tool === 'type' && typeof action.text === 'string') {
      const coords = getCoords();
      if (!coords) return null;
      if (action.clearFirst !== false) {
        await this.sendToTab(tabId, {
          type: 'EXECUTE_ACTION',
          action: { tool: 'clear', id: action.id, selector: action.selector },
        });
      }
      const clicked = await this.cdp.clickAt(tabId, coords.x, coords.y, false);
      if (!clicked) return null;
      const typed = await this.cdp.typeText(tabId, action.text, Boolean(action.pressEnter));
      return typed
        ? {
            ok: true,
            message: `Typed text via CDP${action.pressEnter ? ' and pressed Enter' : ''}.`,
          }
        : null;
    }

    if (action.tool === 'press_key' && action.key) {
      const ok = await this.cdp.pressKey(tabId, action.key);
      return ok ? { ok: true, message: `Pressed "${action.key}" via CDP.` } : null;
    }

    if (action.tool === 'scroll') {
      if ((action.selector || action.id !== undefined) && !targetEl) {
        return null;
      }
      const snapshot = this.snapshotCache.get(tabId);
      const vp = snapshot?.viewport;
      const x = targetEl
        ? targetEl.rect.x + targetEl.rect.width / 2
        : vp
          ? vp.width / 2
          : 400;
      const y = targetEl
        ? targetEl.rect.y + targetEl.rect.height / 2
        : vp
          ? vp.height / 2
          : 300;
      const dist =
        typeof action.amount === 'number' && action.amount > 0
          ? action.amount
          : Math.round((vp?.height ?? 600) * 0.75);
      const dir = action.direction ?? 'down';
      const dx = dir === 'right' ? dist : dir === 'left' ? -dist : 0;
      const dy = dir === 'down' ? dist : dir === 'up' ? -dist : 0;
      const ok = await this.cdp.scrollAt(tabId, x, y, dx, dy);
      return ok ? { ok: true, message: `Scrolled ${dir} by ${dist}px via CDP.` } : null;
    }

    return null;
  }

  async execute(
    tool: BridgeToolName,
    rawArgs: Record<string, unknown>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionOutcome> {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const { settings, signal } = ctx;

    // ── Bridge status & tab inspection tools (no target tab required) ──
    if (tool === 'status') {
      const active = await this.resolveTab();
      const info = ctx.getConnectionInfo();
      const activeInfo = active ? this.toActiveTabInfo(active) : undefined;
      return {
        ok: true,
        summary: summarizeBridgeTool(tool, args),
        result: {
          connected: info.connected,
          endpoint: info.endpoint,
          extensionVersion: info.extensionVersion,
          activeTab: activeInfo ?? null,
          useCdp: settings.useCdp,
          confirmSensitiveActions: settings.confirmSensitiveActions,
        },
        resultText: activeInfo
          ? `Connected (${info.endpoint}) — active tab #${activeInfo.id}: ${activeInfo.url}`
          : `Connected (${info.endpoint})`,
        tabId: activeInfo?.id,
        url: activeInfo?.url,
        maskedArgs: args,
      };
    }

    if (tool === 'list_downloads') {
      if (!chrome.downloads?.search) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: 'Chrome downloads API is unavailable.',
          maskedArgs: args,
        };
      }
      const limit =
        typeof args.limit === 'number' && Number.isFinite(args.limit)
          ? Math.min(50, Math.max(1, Math.round(args.limit)))
          : 20;
      const validState =
        args.state === 'in_progress' ||
        args.state === 'interrupted' ||
        args.state === 'complete'
          ? args.state
          : undefined;
      try {
        const items = await chrome.downloads.search({
          limit,
          orderBy: ['-startTime'],
          ...(validState ? { state: validState } : {}),
        });
        const list = items.map((item) => ({
          id: item.id,
          url: item.finalUrl || item.url,
          filename: item.filename,
          mime: item.mime,
          state: item.state,
          bytesReceived: item.bytesReceived,
          totalBytes: item.totalBytes,
          startTime: item.startTime,
          endTime: item.endTime,
          error: item.error,
        }));
        return {
          ok: true,
          summary: summarizeBridgeTool(tool, args),
          result: list,
          resultText: `Found ${list.length} download(s).`,
          maskedArgs: args,
        };
      } catch (err) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: `Failed to list downloads: ${err instanceof Error ? err.message : String(err)}`,
          maskedArgs: args,
        };
      }
    }

    if (tool === 'download') {
      if (!chrome.downloads?.download) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: 'Chrome downloads API is unavailable.',
          maskedArgs: args,
        };
      }
      const rawUrl = typeof args.url === 'string' && args.url.trim() ? args.url : undefined;
      if (!rawUrl) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: 'Missing required "url" parameter.',
          maskedArgs: args,
        };
      }
      const downloadUrl = normalizeUrlInput(rawUrl);
      const filename =
        typeof args.filename === 'string' && args.filename.trim()
          ? args.filename.trim()
          : undefined;

      const dlDecision = evaluateActionSafety(
        { tool: 'download', url: downloadUrl },
        {
          currentUrl: '',
          elementName: filename,
          settings,
        }
      );

      if (!dlDecision.allowed) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: dlDecision.reason ?? 'Download blocked by safety rules.',
          risk: dlDecision.risk,
          denied: true,
          url: downloadUrl,
          maskedArgs: args,
        };
      }

      if (dlDecision.requiresConfirmation && args.confirmed !== true) {
        const reason = dlDecision.reason ?? 'Downloading this file requires confirmation.';
        return {
          ok: false,
          needsConfirmation: true,
          summary: summarizeBridgeTool(tool, args),
          error: JSON.stringify({
            requiresConfirmation: true,
            risk: dlDecision.risk,
            reason,
            tool: 'download',
            target: filename || downloadUrl,
            instruction:
              'Ask the user in chat to approve this download. If approved, retry browser_download with confirmed: true.',
          }),
          result: { requiresConfirmation: true, risk: dlDecision.risk, reason },
          risk: dlDecision.risk,
          url: downloadUrl,
          maskedArgs: args,
        };
      }

      try {
        const downloadId = await chrome.downloads.download({
          url: downloadUrl,
          ...(filename ? { filename } : {}),
          saveAs: false,
          conflictAction: 'uniquify',
        });

        const shouldWait = args.wait !== false;
        if (!shouldWait) {
          return {
            ok: true,
            summary: summarizeBridgeTool(tool, args),
            result: { id: downloadId, url: downloadUrl, filename: filename ?? '', state: 'in_progress' },
            resultText: `Started download #${downloadId}: ${downloadUrl}`,
            risk: dlDecision.risk,
            url: downloadUrl,
            maskedArgs: args,
          };
        }

        const item = await this.waitForDownload(downloadId, 15000, signal);
        const info = item
          ? {
              id: item.id,
              url: item.finalUrl || item.url || downloadUrl,
              filename: item.filename,
              mime: item.mime,
              state: item.state,
              bytesReceived: item.bytesReceived,
              totalBytes: item.totalBytes,
              error: item.error,
            }
          : { id: downloadId, url: downloadUrl, state: 'in_progress' };

        const failed = info.state === 'interrupted';
        return {
          ok: !failed,
          summary: summarizeBridgeTool(tool, args),
          result: info,
          resultText: failed
            ? undefined
            : info.state === 'complete'
              ? `Downloaded ${info.filename || downloadUrl} (${info.bytesReceived ?? 0} bytes)`
              : `Download #${downloadId} still in progress.`,
          error: failed ? `Download interrupted: ${info.error || 'unknown error'}` : undefined,
          risk: dlDecision.risk,
          url: downloadUrl,
          maskedArgs: args,
        };
      } catch (err) {
        if (isAbortError(err)) throw err;
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: `Download failed: ${err instanceof Error ? err.message : String(err)}`,
          risk: dlDecision.risk,
          url: downloadUrl,
          maskedArgs: args,
        };
      }
    }

    if (tool === 'list_tabs') {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const windowIds = new Set<number>();
      for (const t of tabs) {
        if (typeof t.windowId === 'number') windowIds.add(t.windowId);
      }
      await Promise.all(
        Array.from(windowIds).map((wid) => this.refreshAgentGroupsForWindow(wid))
      );

      const list = tabs.map((t) => {
        const groupId = typeof t.groupId === 'number' && t.groupId >= 0 ? t.groupId : null;
        return {
          id: t.id,
          title: t.title ?? '',
          url: t.url ?? '',
          active: Boolean(t.active),
          windowId: t.windowId,
          groupId,
          managedByAgent: this.isAgentTab(t.id, t.groupId),
        };
      });
      return {
        ok: true,
        summary: summarizeBridgeTool(tool, args),
        result: list,
        resultText: `Found ${list.length} open tab(s).`,
        maskedArgs: args,
      };
    }

    if (tool === 'active_tab') {
      const tab = await this.resolveTab();
      if (!tab || typeof tab.id !== 'number') {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: 'No active browser tab found.',
          maskedArgs: args,
        };
      }
      const info = this.toActiveTabInfo(tab);
      return {
        ok: true,
        summary: summarizeBridgeTool(tool, args),
        result: { ...info, windowId: tab.windowId },
        resultText: `#${info?.id} ${info?.title || '(untitled)'} — ${info?.url}`,
        tabId: info?.id,
        url: info?.url,
        maskedArgs: args,
      };
    }

    if (tool === 'new_tab') {
      const rawUrl = typeof args.url === 'string' && args.url.trim() ? args.url : undefined;
      const normalizedUrl = rawUrl ? normalizeUrlInput(rawUrl) : undefined;
      if (normalizedUrl) {
        const decision = evaluateDomainAccess(normalizedUrl, settings);
        if (!decision.allowed) {
          return {
            ok: false,
            summary: summarizeBridgeTool(tool, args),
            error: decision.reason ?? 'Blocked by safety rules.',
            risk: decision.risk,
            denied: true,
            url: normalizedUrl,
            maskedArgs: args,
          };
        }
      }
      const active = args.active !== false;
      const created = await chrome.tabs.create({
        url: normalizedUrl ?? 'about:blank',
        active,
      });
      if (typeof created.id !== 'number') {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: 'Chrome failed to create a new tab.',
          maskedArgs: args,
        };
      }
      this.agentTabIds.add(created.id);
      const groupId = await this.addTabToAgentGroup(created);
      if (normalizedUrl) {
        await this.waitForTabComplete(created.id, TAB_LOAD_TIMEOUT_MS, signal);
        await sleep(180, signal);
      }
      const updated = await chrome.tabs.get(created.id).catch(() => created);
      const info = this.toActiveTabInfo(updated);
      if (active) {
        ctx.onActiveTabChanged(info);
      }
      return {
        ok: true,
        summary: summarizeBridgeTool(tool, args),
        result: {
          ...info,
          active,
          windowId: updated.windowId,
          groupId: groupId ?? null,
          managedByAgent: true,
        },
        resultText: `Opened tab #${created.id}: ${info?.url ?? ''}`,
        tabId: created.id,
        url: info?.url,
        maskedArgs: args,
      };
    }

    if (tool === 'switch_tab') {
      const tabId =
        typeof args.tabId === 'number'
          ? args.tabId
          : typeof args.id === 'number'
            ? args.id
            : undefined;
      if (tabId === undefined) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: 'Missing required numeric "tabId".',
          maskedArgs: args,
        };
      }
      try {
        const switched = await chrome.tabs.update(tabId, { active: true });
        if (typeof switched?.windowId === 'number') {
          await chrome.windows.update(switched.windowId, { focused: true }).catch(() => {});
        }
        const info = switched ? this.toActiveTabInfo(switched) : { id: tabId, url: '', title: '' };
        ctx.onActiveTabChanged(info);
        return {
          ok: true,
          summary: summarizeBridgeTool(tool, args),
          result: info,
          resultText: `Switched to tab #${tabId}: ${info?.url ?? ''}`,
          tabId,
          url: info?.url,
          maskedArgs: args,
        };
      } catch (err) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: `Failed to switch to tab #${tabId}: ${err instanceof Error ? err.message : String(err)}`,
          maskedArgs: args,
        };
      }
    }

    if (tool === 'close_tab') {
      const explicitId =
        typeof args.tabId === 'number'
          ? args.tabId
          : typeof args.id === 'number'
            ? args.id
            : undefined;
      const targetTab = await this.resolveTab(explicitId);
      const tabId = explicitId ?? targetTab?.id;
      if (typeof tabId !== 'number') {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: 'No tab ID found to close.',
          maskedArgs: args,
        };
      }
      try {
        await chrome.tabs.remove(tabId);
        this.snapshotCache.delete(tabId);
        if (this.activeOverlayTabId === tabId) {
          this.activeOverlayTabId = null;
        }
        await sleep(120, signal);
        const nextActive = await this.resolveTab();
        ctx.onActiveTabChanged(nextActive ? this.toActiveTabInfo(nextActive) : undefined);
        return {
          ok: true,
          summary: summarizeBridgeTool(tool, args),
          result: { closedTabId: tabId, activeTab: nextActive ? this.toActiveTabInfo(nextActive) : null },
          resultText: `Closed tab #${tabId}.`,
          tabId,
          maskedArgs: args,
        };
      } catch (err) {
        return {
          ok: false,
          summary: summarizeBridgeTool(tool, args),
          error: `Failed to close tab #${tabId}: ${err instanceof Error ? err.message : String(err)}`,
          maskedArgs: args,
        };
      }
    }

    // ── Resolve target tab for page-scoped tools ──
    const explicitTabId = typeof args.tabId === 'number' ? args.tabId : undefined;
    const tab = await this.resolveTab(explicitTabId);
    if (!tab || typeof tab.id !== 'number') {
      return {
        ok: false,
        summary: summarizeBridgeTool(tool, args),
        error:
          explicitTabId !== undefined
            ? `Tab #${explicitTabId} was not found.`
            : 'No active browser tab found.',
        maskedArgs: args,
      };
    }

    const tabId = tab.id;
    const currentUrl = tab.url ?? '';
    const cachedSnapshot = this.snapshotCache.get(tabId);
    const targetElementId = typeof args.id === 'number' ? args.id : undefined;
    const targetSelector =
      typeof args.selector === 'string' && args.selector.trim().length > 0
        ? args.selector.trim()
        : undefined;

    let cachedTargetEl: InteractiveElementInfo | undefined;
    if (targetElementId !== undefined) {
      cachedTargetEl = cachedSnapshot?.elements.find((el) => el.id === targetElementId);
    } else if (targetSelector) {
      cachedTargetEl = cachedSnapshot?.elements.find((el) => el.selector === targetSelector);
    }

    let inspectedTarget: TargetInspectInfo | undefined;
    const needsDomTargetInspect =
      !isRestrictedUrl(currentUrl) &&
      (targetElementId !== undefined || targetSelector !== undefined) &&
      (tool === 'click' ||
        tool === 'double_click' ||
        tool === 'type' ||
        tool === 'press_key') &&
      (!cachedTargetEl || tool === 'type');

    if (needsDomTargetInspect) {
      const injected = await this.ensureContentScript(tabId);
      if (injected) {
        const res = await this.sendToTab<TargetInspectInfo | null>(tabId, {
          type: 'INSPECT_TARGET',
          id: targetElementId,
          selector: targetSelector,
        });
        if (res && typeof res === 'object') {
          inspectedTarget = res;
        }
      }
    }

    const safetyTarget: TargetInspectInfo | InteractiveElementInfo | undefined =
      inspectedTarget ?? cachedTargetEl;
    const targetEl = cachedTargetEl;
    const targetLabel = elementDisplayLabel(safetyTarget);

    const isSensitiveTypeTarget =
      tool === 'type' &&
      isSensitiveInputField({
        elementLabel: safetyTarget?.text,
        elementType: safetyTarget?.type,
        elementAutocomplete: inspectedTarget?.autocomplete,
        elementName: safetyTarget?.name,
        elementPlaceholder: safetyTarget?.placeholder,
      }).sensitive;

    const maskedArgs: Record<string, unknown> =
      isSensitiveTypeTarget && typeof args.text === 'string'
        ? { ...args, text: '••••••' }
        : { ...args };

    const summary = summarizeBridgeTool(tool, maskedArgs, safetyTarget, isSensitiveTypeTarget);

    // ── Safety evaluation ──
    const rawUrlArg = typeof args.url === 'string' ? args.url : undefined;
    const decision = evaluateActionSafety(
      {
        tool,
        id: targetElementId,
        url: rawUrlArg ? normalizeUrlInput(rawUrlArg) : undefined,
        key: typeof args.key === 'string' ? args.key : undefined,
        text: typeof args.text === 'string' ? args.text : undefined,
      },
      {
        currentUrl,
        elementLabel: targetLabel,
        elementType: safetyTarget?.type,
        elementAutocomplete: inspectedTarget?.autocomplete,
        elementHref: safetyTarget?.href,
        elementName: safetyTarget?.name,
        elementPlaceholder: safetyTarget?.placeholder,
        settings,
      }
    );

    if (!decision.allowed) {
      return {
        ok: false,
        summary,
        error: decision.reason ?? 'Blocked by safety policy.',
        risk: decision.risk,
        denied: true,
        tabId,
        url: currentUrl,
        maskedArgs,
      };
    }

    // Agent-handled confirmation: never block waiting on an in-browser popup.
    if (decision.requiresConfirmation && args.confirmed !== true) {
      const reason = decision.reason ?? 'This action may have sensitive side effects.';
      const target = targetLabel || targetSelector || targetElementId || rawUrlArg || currentUrl;
      return {
        ok: false,
        needsConfirmation: true,
        summary,
        error: JSON.stringify({
          requiresConfirmation: true,
          risk: decision.risk,
          reason,
          tool,
          target,
          instruction:
            'Ask the user in chat to approve this action. If approved, retry the same tool with confirmed: true.',
        }),
        result: {
          requiresConfirmation: true,
          risk: decision.risk,
          reason,
        },
        risk: decision.risk,
        tabId,
        url: currentUrl,
        maskedArgs,
      };
    }

    // ── Navigation tools ──
    if (tool === 'navigate') {
      if (!rawUrlArg) {
        return {
          ok: false,
          summary,
          error: 'Missing required "url" parameter.',
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }
      const nextUrl = normalizeUrlInput(rawUrlArg);
      const navWait = this.startNavigationWait(tabId, currentUrl, TAB_LOAD_TIMEOUT_MS, signal);
      try {
        await chrome.tabs.update(tabId, { url: nextUrl });
        await navWait.promise;
      } catch (err) {
        navWait.cancel();
        throw err;
      }
      await sleep(200, signal);
      const updated = await chrome.tabs.get(tabId).catch(() => tab);
      this.snapshotCache.delete(tabId);
      const info = this.toActiveTabInfo(updated);
      if (updated.active) ctx.onActiveTabChanged(info);
      return {
        ok: true,
        summary,
        result: { tabId, url: updated.url ?? nextUrl, title: updated.title ?? '' },
        resultText: `Navigated to ${updated.url ?? nextUrl}`,
        risk: decision.risk,
        tabId,
        url: updated.url ?? nextUrl,
        maskedArgs,
      };
    }

    if (tool === 'go_back' || tool === 'go_forward') {
      const direction = tool === 'go_back' ? 'back' : 'forward';
      const outcome = await this.navigateHistory(tabId, direction, currentUrl, signal);
      if (!outcome.ok) {
        return {
          ok: false,
          summary,
          error: outcome.error ?? `Failed to ${tool.replace('_', ' ')}.`,
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }
      const updated = await chrome.tabs.get(tabId).catch(() => tab);
      this.snapshotCache.delete(tabId);
      const info = this.toActiveTabInfo(updated);
      if (updated.active) ctx.onActiveTabChanged(info);
      const finalUrl = updated.url ?? outcome.url ?? currentUrl;
      return {
        ok: true,
        summary,
        result: { tabId, url: finalUrl, title: updated.title ?? '' },
        resultText: `${summary}: ${finalUrl}`,
        risk: decision.risk,
        tabId,
        url: finalUrl,
        maskedArgs,
      };
    }

    if (tool === 'reload') {
      const navWait = this.startNavigationWait(tabId, currentUrl, TAB_LOAD_TIMEOUT_MS, signal);
      try {
        await chrome.tabs.reload(tabId);
        await navWait.promise;
        await sleep(180, signal);
        const updated = await chrome.tabs.get(tabId).catch(() => tab);
        this.snapshotCache.delete(tabId);
        const info = this.toActiveTabInfo(updated);
        if (updated.active) ctx.onActiveTabChanged(info);
        return {
          ok: true,
          summary,
          result: { tabId, url: updated.url ?? currentUrl, title: updated.title ?? '' },
          resultText: `${summary}: ${updated.url ?? currentUrl}`,
          risk: decision.risk,
          tabId,
          url: updated.url ?? currentUrl,
          maskedArgs,
        };
      } catch (err) {
        navWait.cancel();
        if (isAbortError(err)) throw err;
        return {
          ok: false,
          summary,
          error: `Failed to reload: ${err instanceof Error ? err.message : String(err)}`,
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }
    }

    // ── Wait tool ──
    if (tool === 'wait') {
      const waitMs = Math.min(30000, Math.max(50, typeof args.ms === 'number' ? args.ms : 1000));
      const selector = typeof args.selector === 'string' && args.selector.trim() ? args.selector.trim() : undefined;
      if (selector && !isRestrictedUrl(currentUrl)) {
        const injected = await this.ensureContentScript(tabId);
        if (injected) {
          await this.setOverlayActive(tabId, true, `Waiting for ${selector}`);
          const res = await this.sendToTab<ActionResult>(tabId, {
            type: 'EXECUTE_ACTION',
            action: { tool: 'wait', selector, ms: waitMs },
          });
          if (res) {
            return {
              ok: res.ok,
              summary,
              result: res,
              resultText: res.message,
              error: res.ok ? undefined : res.message,
              risk: decision.risk,
              tabId,
              url: currentUrl,
              maskedArgs,
            };
          }
        }
      }
      await sleep(waitMs, signal);
      return {
        ok: true,
        summary,
        result: { waitedMs: waitMs },
        resultText: `Waited ${waitMs}ms.`,
        risk: decision.risk,
        tabId,
        url: currentUrl,
        maskedArgs,
      };
    }

    // ── Screenshot tool ──
    if (tool === 'screenshot') {
      const showMarks =
        typeof args.showMarks === 'boolean' ? args.showMarks : settings.defaultIncludeMarks;
      let elements = cachedSnapshot?.elements;
      if (showMarks && !isRestrictedUrl(currentUrl)) {
        const injected = await this.ensureContentScript(tabId);
        if (injected) {
          await this.setOverlayActive(tabId, true, 'Capturing screenshot');
          const fresh = await this.sendToTab<PageSnapshot>(tabId, {
            type: 'OBSERVE_PAGE',
            maxElements: 120,
            maxTextChars: 1000,
          });
          if (fresh && typeof fresh.url === 'string') {
            this.snapshotCache.set(tabId, fresh);
            elements = fresh.elements;
          }
        }
      }

      const shot = await this.captureTabScreenshot(tab, showMarks, elements, signal);
      if (shot.error || !shot.image) {
        return {
          ok: false,
          summary,
          error: shot.error ?? 'Failed to capture screenshot.',
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }
      return {
        ok: true,
        summary,
        result: { tabId, url: currentUrl, title: tab.title ?? '', showMarks },
        resultText: `Captured screenshot of ${currentUrl}`,
        image: shot.image,
        screenshotDataUrl: shot.dataUrl,
        risk: decision.risk,
        tabId,
        url: currentUrl,
        maskedArgs,
      };
    }

    // ── Observe tool ──
    if (tool === 'observe') {
      if (isRestrictedUrl(currentUrl)) {
        return {
          ok: false,
          summary,
          error: `Cannot observe restricted browser page (${currentUrl || 'unknown'}). Navigate to an http:// or https:// page first.`,
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }

      const injected = await this.ensureContentScript(tabId);
      if (!injected) {
        return {
          ok: false,
          summary,
          error: `Could not inject content script on ${currentUrl}. Try reloading the tab.`,
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }

      await this.setOverlayActive(tabId, true, 'Observing page');

      const maxElements =
        typeof args.maxElements === 'number' ? Math.min(300, Math.max(10, args.maxElements)) : 120;
      const maxTextChars =
        typeof args.maxTextChars === 'number'
          ? Math.min(20000, Math.max(500, args.maxTextChars))
          : 6000;

      const snapshot = await this.sendToTab<PageSnapshot>(tabId, {
        type: 'OBSERVE_PAGE',
        maxElements,
        maxTextChars,
      });

      if (!snapshot || typeof snapshot.url !== 'string') {
        return {
          ok: false,
          summary,
          error: `Page observation returned no data for ${currentUrl}.`,
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }

      this.snapshotCache.set(tabId, snapshot);

      const includeScreenshot = Boolean(args.includeScreenshot);
      const showMarks =
        typeof args.showMarks === 'boolean' ? args.showMarks : settings.defaultIncludeMarks;

      let image: { data: string; mimeType: string } | undefined;
      let screenshotDataUrl: string | undefined;
      let screenshotError: string | undefined;

      if (includeScreenshot) {
        const shot = await this.captureTabScreenshot(tab, showMarks, snapshot.elements, signal);
        image = shot.image;
        screenshotDataUrl = shot.dataUrl;
        screenshotError = shot.error;
      }

      return {
        ok: true,
        summary,
        result: {
          ...snapshot,
          ...(screenshotError ? { screenshotError } : {}),
        },
        resultText: `Observed ${snapshot.elements.length} interactive element(s) on ${snapshot.url}.`,
        image,
        screenshotDataUrl,
        risk: decision.risk,
        tabId,
        url: snapshot.url,
        maskedArgs,
      };
    }

    // ── File upload tool (via CDP DOM.setFileInputFiles) ──
    if (tool === 'upload_file') {
      const files = Array.isArray(args.files)
        ? args.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        : [];
      if (files.length === 0) {
        return {
          ok: false,
          summary,
          error: 'Missing required non-empty "files" array of local file paths.',
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }
      if (isRestrictedUrl(currentUrl)) {
        return {
          ok: false,
          summary,
          error: `Cannot upload files on restricted browser page (${currentUrl || 'unknown'}).`,
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      }

      const resolvedSelector =
        targetSelector ?? targetEl?.selector ?? 'input[type="file"]';
      const wasAttached = this.cdp.isAttached(tabId);
      await this.setOverlayActive(tabId, true, summary);

      try {
        const uploaded = await this.cdp.setFileInputFiles(tabId, resolvedSelector, files);
        if (!uploaded.ok) {
          return {
            ok: false,
            summary,
            error: uploaded.error ?? 'Failed to set file input files.',
            risk: decision.risk,
            tabId,
            url: currentUrl,
            maskedArgs,
          };
        }
        return {
          ok: true,
          summary,
          result: {
            tabId,
            url: currentUrl,
            selector: resolvedSelector,
            fileCount: uploaded.fileCount ?? files.length,
          },
          resultText: `Uploaded ${uploaded.fileCount ?? files.length} file(s) to ${resolvedSelector}.`,
          risk: decision.risk,
          tabId,
          url: currentUrl,
          maskedArgs,
        };
      } finally {
        if (!wasAttached && !settings.useCdp) {
          await this.cdp.detach(tabId);
        }
      }
    }

    // ── DOM interaction tools ──
    if (isRestrictedUrl(currentUrl)) {
      return {
        ok: false,
        summary,
        error: `Cannot run "${tool}" on restricted browser page (${currentUrl || 'unknown'}).`,
        risk: decision.risk,
        tabId,
        url: currentUrl,
        maskedArgs,
      };
    }

    const injected = await this.ensureContentScript(tabId);
    if (!injected) {
      return {
        ok: false,
        summary,
        error: `Content script is unavailable on ${currentUrl}. Try reloading the page.`,
        risk: decision.risk,
        tabId,
        url: currentUrl,
        maskedArgs,
      };
    }

    await this.setOverlayActive(tabId, true, summary);

    const action: ActionRequest = {
      tool: tool as AgentToolName,
      id: targetElementId,
      x: typeof args.x === 'number' ? args.x : undefined,
      y: typeof args.y === 'number' ? args.y : undefined,
      text: typeof args.text === 'string' ? args.text : undefined,
      key: typeof args.key === 'string' ? args.key : undefined,
      direction:
        args.direction === 'up' ||
        args.direction === 'down' ||
        args.direction === 'left' ||
        args.direction === 'right'
          ? args.direction
          : undefined,
      amount: typeof args.amount === 'number' ? args.amount : undefined,
      value: typeof args.value === 'string' ? args.value : undefined,
      pressEnter: typeof args.pressEnter === 'boolean' ? args.pressEnter : undefined,
      clearFirst: typeof args.clearFirst === 'boolean' ? args.clearFirst : undefined,
      selector: typeof args.selector === 'string' ? args.selector : undefined,
    };

    const shouldMoveCursor =
      tool === 'click' ||
      tool === 'double_click' ||
      tool === 'hover' ||
      tool === 'type' ||
      tool === 'clear' ||
      tool === 'select';

    if (shouldMoveCursor) {
      const flashRect =
        targetEl && targetEl.rect.width > 0 && targetEl.rect.height > 0
          ? targetEl.rect
          : undefined;
      const flashX = flashRect
        ? flashRect.x + flashRect.width / 2
        : action.x;
      const flashY = flashRect
        ? flashRect.y + flashRect.height / 2
        : action.y;

      if (flashRect || (typeof flashX === 'number' && typeof flashY === 'number')) {
        await this.sendToTab(tabId, {
          type: 'FLASH_TARGET',
          rect: flashRect,
          x: flashX,
          y: flashY,
        });
        await sleep(160, signal);
      }
    }

    let res = await this.tryCdpAction(tabId, action, targetEl, settings.useCdp);
    if (!res) {
      res = await this.sendToTab<ActionResult>(tabId, {
        type: 'EXECUTE_ACTION',
        action,
      });
    }

    if (!res) {
      return {
        ok: false,
        summary,
        error: `No response from content script while running "${tool}".`,
        risk: decision.risk,
        tabId,
        url: currentUrl,
        maskedArgs,
      };
    }

    if (
      res.ok &&
      (tool === 'click' ||
        tool === 'double_click' ||
        tool === 'select' ||
        (tool === 'type' && action.pressEnter) ||
        (tool === 'press_key' && action.key?.toLowerCase() === 'enter'))
    ) {
      await sleep(220, signal);
      await this.waitForTabComplete(tabId, 4000, signal);
      const updated = await chrome.tabs.get(tabId).catch(() => null);
      if (updated) {
        if ((updated.url ?? '') !== currentUrl) {
          this.snapshotCache.delete(tabId);
        }
        if (updated.active) {
          ctx.onActiveTabChanged(this.toActiveTabInfo(updated));
        }
      }
    }

    if (tool === 'extract_text' && res.ok && typeof res.value === 'string') {
      const extracted = res.value.trim();
      return {
        ok: true,
        summary,
        result: {
          message: res.message,
          text: extracted,
          url: res.url ?? currentUrl,
          title: res.title ?? tab.title ?? '',
        },
        resultText: extracted
          ? `${res.message}\n\n${extracted.slice(0, 6000)}`
          : res.message,
        risk: decision.risk,
        tabId,
        url: res.url ?? currentUrl,
        maskedArgs,
      };
    }

    return {
      ok: res.ok,
      summary,
      result: res.ok ? res : undefined,
      resultText: res.ok ? res.message : undefined,
      error: res.ok ? undefined : res.message,
      risk: decision.risk,
      tabId,
      url: res.url ?? currentUrl,
      maskedArgs,
    };
  }
}
