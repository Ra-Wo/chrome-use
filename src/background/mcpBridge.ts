import {
  DEFAULT_BRIDGE_HOST,
  DEFAULT_SETTINGS,
  EXTENSION_VERSION,
} from '../shared/constants';
import type {
  BgToSidePanelMessage,
  ExtToServerMessage,
  ServerToExtMessage,
} from '../shared/protocol';
import type {
  ActionLogEntry,
  ActiveTabInfo,
  BridgeConnectionStatus,
  BridgeStateSnapshot,
  BridgeToolName,
  ConfirmationRequest,
  ExtensionSettings,
} from '../shared/types';
import {
  clearLogs as clearStoredLogs,
  loadLogs,
  loadServerPath,
  loadSettings,
  saveLogs,
  saveServerPath,
  saveSettings,
} from './storage';
import { summarizeBridgeTool, ToolExecutor } from './toolExecutor';

const MAX_MEMORY_LOGS = 100;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15000;

interface ActiveCommandHandle {
  id: string;
  seq: number;
  abortController: AbortController;
  entry: ActionLogEntry;
  startedAt: number;
}

interface McpBridgeDeps {
  emit: (message: BgToSidePanelMessage) => void;
  ensureContentScript: (tabId: number) => Promise<boolean>;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

export class McpBridgeController {
  private readonly emit: (message: BgToSidePanelMessage) => void;
  private readonly executor: ToolExecutor;

  private settings: ExtensionSettings = { ...DEFAULT_SETTINGS };
  private logs: ActionLogEntry[] = [];
  private activeTab?: ActiveTabInfo;
  private connectionStatus: BridgeConnectionStatus = 'disconnected';
  private lastError?: string;
  private connectedAt?: number;
  private serverPath?: string;
  private pendingConfirmation?: ConfirmationRequest;
  private confirmationResolver: ((approved: boolean) => void) | null = null;

  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private manuallyDisconnected = false;
  private authFailed = false;
  private initialized = false;

  private commandSeq = 0;
  private activeCommand: ActiveCommandHandle | null = null;

  constructor(deps: McpBridgeDeps) {
    this.emit = deps.emit;
    this.executor = new ToolExecutor(deps.ensureContentScript);
  }

  private get endpoint(): string {
    return `ws://${DEFAULT_BRIDGE_HOST}:${this.settings.port}`;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.settings = await loadSettings();
    this.logs = await loadLogs();
    this.serverPath = await loadServerPath();
    await this.refreshActiveTab();
    this.initialized = true;

    if (this.settings.autoConnect) {
      this.connect();
    }
  }

  async refreshActiveTab(): Promise<ActiveTabInfo | undefined> {
    try {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const tab = tabs[0];
      if (tab && typeof tab.id === 'number') {
        this.activeTab = {
          id: tab.id,
          url: tab.url ?? '',
          title: tab.title ?? '',
        };
      } else {
        this.activeTab = undefined;
      }
    } catch {
      this.activeTab = undefined;
    }
    return this.activeTab;
  }

  setActiveTab(tab: ActiveTabInfo | undefined): void {
    this.activeTab = tab;
    this.emit({ type: 'ACTIVE_TAB_CHANGED', tab });
    if (this.connectionStatus === 'connected') {
      this.send({ type: 'event', event: 'tab_changed', data: tab ?? null });
    }
  }

  handleTabRemoved(tabId: number): void {
    this.executor.handleTabRemoved(tabId);
  }

  handleGroupRemoved(groupId: number): void {
    this.executor.handleGroupRemoved(groupId);
  }

  getSettings(): ExtensionSettings {
    return this.settings;
  }

  getState(): BridgeStateSnapshot {
    return {
      connectionStatus: this.connectionStatus,
      endpoint: this.endpoint,
      lastError: this.lastError,
      activeTab: this.activeTab,
      activeCommandId: this.activeCommand?.id,
      logs: this.logs,
      pendingConfirmation: this.pendingConfirmation,
      connectedAt: this.connectedAt,
      serverPath: this.serverPath,
    };
  }

  private setConnectionStatus(
    status: BridgeConnectionStatus,
    error?: string
  ): void {
    this.connectionStatus = status;
    this.lastError = error;
    if (status === 'connected') {
      this.connectedAt = Date.now();
    } else if (status === 'disconnected' || status === 'error') {
      this.connectedAt = undefined;
    }
    this.emit({
      type: 'CONNECTION_CHANGED',
      status,
      endpoint: this.endpoint,
      error,
      connectedAt: this.connectedAt,
      serverPath: this.serverPath,
    });
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    if (this.manuallyDisconnected || this.authFailed || !this.settings.autoConnect) {
      return;
    }
    const delay = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempt)
    );
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 10);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manuallyDisconnected && !this.authFailed && this.settings.autoConnect) {
        this.connect();
      }
    }, delay);
  }

  private send(message: ExtToServerMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      // Socket closed mid-send; close handler will clean up.
    }
  }

  ensureConnected(): void {
    if (!this.initialized) return;
    if (!this.settings.autoConnect || this.manuallyDisconnected || this.authFailed) {
      return;
    }
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.connect();
  }

  connect(): void {
    this.clearReconnectTimer();
    this.manuallyDisconnected = false;
    this.authFailed = false;

    if (this.socket) {
      try {
        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.onclose = null;
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }

    const url = this.endpoint;
    this.setConnectionStatus('connecting');

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setConnectionStatus('error', `Failed to open ${url}: ${msg}`);
      this.scheduleReconnect();
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      const hello: ExtToServerMessage = {
        type: 'hello',
        extensionVersion: EXTENSION_VERSION,
        token: this.settings.authToken || undefined,
        capabilities: ['cdp', 'vision', 'som', 'tabs', 'dom'],
      };
      this.send(hello);
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws) return;
      let parsed: ServerToExtMessage;
      try {
        parsed = JSON.parse(String(event.data)) as ServerToExtMessage;
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        return;
      }
      this.handleServerMessage(parsed);
    };

    ws.onerror = () => {
      if (this.socket !== ws) return;
      if (!this.authFailed) {
        this.lastError = `Cannot reach MCP server at ${url}.`;
      }
    };

    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.stopCurrent('Connection closed.');
      void this.executor.cleanup();

      if (this.authFailed) {
        // Preserve auth error message and do not auto-reconnect until user fixes token or clicks Connect
        return;
      }

      if (this.manuallyDisconnected) {
        this.setConnectionStatus('disconnected');
        return;
      }

      const reason =
        event.code === 4001
          ? 'Authentication failed.'
          : this.lastError || `Disconnected from ${url} (code ${event.code}).`;
      this.setConnectionStatus('disconnected', reason);
      this.scheduleReconnect();
    };
  }

  disconnect(byUser = true): void {
    this.clearReconnectTimer();
    if (byUser) {
      this.manuallyDisconnected = true;
    }
    this.reconnectAttempt = 0;

    if (this.socket && this.socket.readyState === WebSocket.OPEN && byUser) {
      this.send({ type: 'event', event: 'disconnected_by_user' });
    }

    const oldSocket = this.socket;
    this.socket = null;
    if (oldSocket) {
      try {
        oldSocket.onopen = null;
        oldSocket.onmessage = null;
        oldSocket.onerror = null;
        oldSocket.onclose = null;
        oldSocket.close();
      } catch {
        // ignore
      }
    }

    this.stopCurrent(byUser ? 'Disconnected by user.' : 'Disconnected.');
    void this.executor.cleanup();
    this.setConnectionStatus('disconnected');
  }

  async updateSettings(next: ExtensionSettings): Promise<ExtensionSettings> {
    const prevPort = this.settings.port;
    const prevToken = this.settings.authToken;
    const prevAuto = this.settings.autoConnect;

    await saveSettings(next);
    this.settings = await loadSettings();
    this.emit({ type: 'SETTINGS_SYNC', settings: this.settings });

    const endpointChanged =
      this.settings.port !== prevPort || this.settings.authToken !== prevToken;
    if (endpointChanged) {
      this.authFailed = false;
      this.reconnectAttempt = 0;
      if (
        this.connectionStatus === 'connected' ||
        this.connectionStatus === 'connecting' ||
        (this.settings.autoConnect && !this.manuallyDisconnected)
      ) {
        this.connect();
      } else {
        this.setConnectionStatus(this.connectionStatus, undefined);
      }
    } else if (this.settings.autoConnect && !prevAuto && !this.socket) {
      this.authFailed = false;
      this.manuallyDisconnected = false;
      this.connect();
    }

    return this.settings;
  }

  async patchSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    return this.updateSettings({ ...this.settings, ...patch });
  }

  private addLog(entry: ActionLogEntry): void {
    this.logs.push(entry);
    if (this.logs.length > MAX_MEMORY_LOGS) {
      this.logs = this.logs.slice(-MAX_MEMORY_LOGS);
    }
    this.emit({ type: 'LOG_ADDED', entry: { ...entry } });
  }

  private updateLog(entry: ActionLogEntry): void {
    const idx = this.logs.findIndex((item) => item.id === entry.id);
    if (idx >= 0) {
      this.logs[idx] = entry;
    }
    this.emit({ type: 'LOG_UPDATED', entry: { ...entry } });
  }

  async clearLogs(): Promise<void> {
    this.logs = [];
    await clearStoredLogs();
    this.emit({ type: 'LOGS_CLEARED' });
  }

  respondConfirmation(requestId: string, approved: boolean): void {
    if (!this.pendingConfirmation || this.pendingConfirmation.requestId !== requestId) {
      return;
    }
    this.pendingConfirmation = undefined;
    this.emit({ type: 'CONFIRM_CLEARED' });
    const resolver = this.confirmationResolver;
    this.confirmationResolver = null;
    if (resolver) {
      resolver(approved);
    }
  }

  private requestConfirmation(
    request: ConfirmationRequest,
    signal: AbortSignal
  ): Promise<boolean> {
    this.pendingConfirmation = request;
    this.emit({ type: 'CONFIRM_REQUIRED', request });

    return new Promise<boolean>((resolve) => {
      const done = (approved: boolean): void => {
        signal.removeEventListener('abort', onAbort);
        resolve(approved);
      };
      const onAbort = (): void => {
        if (this.confirmationResolver === done) {
          this.confirmationResolver = null;
          this.pendingConfirmation = undefined;
          this.emit({ type: 'CONFIRM_CLEARED' });
        }
        resolve(false);
      };
      this.confirmationResolver = done;
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  stopCurrent(reason = 'Cancelled by user.'): void {
    if (this.confirmationResolver) {
      const resolver = this.confirmationResolver;
      this.confirmationResolver = null;
      this.pendingConfirmation = undefined;
      this.emit({ type: 'CONFIRM_CLEARED' });
      resolver(false);
    }

    const active = this.activeCommand;
    if (!active) return;

    this.activeCommand = null;
    active.abortController.abort();
    active.entry.status = 'cancelled';
    active.entry.error = reason;
    active.entry.durationMs = Date.now() - active.startedAt;
    this.updateLog(active.entry);
    this.send({
      type: 'tool_result',
      id: active.id,
      ok: false,
      error: reason,
    });
    void this.executor.cleanup();
    void saveLogs(this.logs).catch(() => {});
  }

  private handleServerMessage(msg: ServerToExtMessage): void {
    switch (msg.type) {
      case 'auth_ok': {
        this.reconnectAttempt = 0;
        this.authFailed = false;
        if (typeof msg.serverPath === 'string' && msg.serverPath.trim().length > 0) {
          this.serverPath = msg.serverPath.trim();
          void saveServerPath(this.serverPath).catch(() => {});
        }
        this.setConnectionStatus('connected');
        if (this.activeTab) {
          this.send({ type: 'event', event: 'tab_changed', data: this.activeTab });
        }
        break;
      }

      case 'auth_error': {
        this.authFailed = true;
        this.clearReconnectTimer();
        const message = msg.message || 'Authentication rejected by MCP server.';
        this.setConnectionStatus('error', message);
        this.emit({ type: 'TOAST', level: 'error', text: message });
        break;
      }

      case 'ping': {
        this.send({ type: 'pong', id: msg.id });
        break;
      }

      case 'cancel': {
        if (!msg.id || this.activeCommand?.id === msg.id) {
          this.stopCurrent('Cancelled by MCP client.');
        }
        break;
      }

      case 'tool_call': {
        void this.handleToolCall(msg.id, msg.tool, msg.args);
        break;
      }
    }
  }

  private async handleToolCall(
    id: string,
    tool: BridgeToolName,
    args: Record<string, unknown>
  ): Promise<void> {
    // Abort any dangling prior call if client overlapped requests
    if (this.activeCommand) {
      this.stopCurrent('Superseded by newer command.');
    }

    const seq = ++this.commandSeq;
    const abortController = new AbortController();
    const startedAt = Date.now();
    const safeInitialArgs: Record<string, unknown> =
      tool === 'type' && typeof args?.text === 'string'
        ? { ...args, text: '••••••' }
        : args && typeof args === 'object'
          ? { ...args }
          : {};

    const entry: ActionLogEntry = {
      id,
      tool,
      args: safeInitialArgs,
      summary: summarizeBridgeTool(tool, safeInitialArgs),
      status: 'running',
      timestamp: startedAt,
    };

    const handle: ActiveCommandHandle = {
      id,
      seq,
      abortController,
      entry,
      startedAt,
    };
    this.activeCommand = handle;
    this.addLog(entry);

    const isCurrent = (): boolean => this.activeCommand?.seq === seq;

    try {
      const outcome = await this.executor.execute(tool, args, {
        commandId: id,
        settings: this.settings,
        signal: abortController.signal,
        onActiveTabChanged: (tab) => {
          this.setActiveTab(tab);
        },
        getConnectionInfo: () => ({
          connected: this.connectionStatus === 'connected',
          endpoint: this.endpoint,
          extensionVersion: EXTENSION_VERSION,
        }),
      });

      if (!isCurrent()) {
        return;
      }

      entry.args = outcome.maskedArgs;
      entry.summary = outcome.summary;
      entry.risk = outcome.risk;
      entry.tabId = outcome.tabId;
      entry.url = outcome.url;
      entry.durationMs = Date.now() - startedAt;
      entry.screenshotDataUrl = outcome.screenshotDataUrl;

      if (outcome.cancelled) {
        entry.status = 'cancelled';
        entry.error = outcome.error ?? 'Cancelled.';
      } else if (outcome.needsConfirmation) {
        entry.status = 'needs_confirmation';
        entry.error = outcome.error ?? 'Confirmation required from user in chat.';
      } else if (outcome.denied) {
        entry.status = 'denied';
        entry.error = outcome.error ?? 'Denied by safety rules.';
      } else if (outcome.ok) {
        entry.status = 'ok';
        entry.result = outcome.resultText;
      } else {
        entry.status = 'error';
        entry.error = outcome.error ?? 'Action failed.';
      }

      this.updateLog(entry);
      this.activeCommand = null;
      this.executor.scheduleOverlayHide();

      this.send({
        type: 'tool_result',
        id,
        ok: outcome.ok,
        result: outcome.result,
        error: outcome.error,
        image: outcome.image,
      });
    } catch (err) {
      if (!isCurrent()) {
        return;
      }
      this.activeCommand = null;
      entry.durationMs = Date.now() - startedAt;
      if (isAbortError(err)) {
        entry.status = 'cancelled';
        entry.error = 'Cancelled.';
        this.updateLog(entry);
        this.send({ type: 'tool_result', id, ok: false, error: 'Cancelled.' });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        entry.status = 'error';
        entry.error = message;
        this.updateLog(entry);
        this.send({ type: 'tool_result', id, ok: false, error: message });
      }
      this.executor.scheduleOverlayHide();
    } finally {
      if (this.activeCommand === null) {
        void saveLogs(this.logs).catch(() => {});
      }
    }
  }
}
