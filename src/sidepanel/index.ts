import { DEFAULT_BRIDGE_HOST, DEFAULT_SETTINGS } from '../shared/constants';
import {
  SIDEPANEL_PORT_NAME,
  type BgToSidePanelMessage,
  type SidePanelToBgMessage,
} from '../shared/protocol';
import type {
  ActionLogEntry,
  BridgeConnectionStatus,
  BridgeStateSnapshot,
  ExtensionSettings,
} from '../shared/types';
import {
  ToastManager,
  buildMcpConfigSnippet,
  createConfirmationBar,
  createEmptyState,
  createErrorStrip,
  createEyeIcon,
  createLogRow,
  extractHostname,
  formatSourceLabel,
  resolveMcpServerPath,
  type McpConfigTab,
  type PanelViewState,
} from './components';

function getEl<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing required element #${id}`);
  return node as T;
}

const STATUS_LABELS: Record<BridgeConnectionStatus, string> = {
  connected: 'Connected',
  connecting: 'Connecting',
  disconnected: 'Offline',
  error: 'Error',
};

class SidePanelApp {
  private port: chrome.runtime.Port | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;

  private state: BridgeStateSnapshot = {
    connectionStatus: 'disconnected',
    endpoint: `ws://${DEFAULT_BRIDGE_HOST}:${DEFAULT_SETTINGS.port}`,
    logs: [],
  };
  private settings: ExtensionSettings = { ...DEFAULT_SETTINGS };
  private tokenRevealed = false;
  private selectedTheme: ExtensionSettings['theme'] = DEFAULT_SETTINGS.theme;
  private activeMcpTab: McpConfigTab = 'antigravity';
  private dismissedErrorText: string | null = null;

  private readonly viewState: PanelViewState = {
    expandedLogs: new Set(),
    expandedConfirmIds: new Set(),
  };

  private readonly themeMedia = window.matchMedia('(prefers-color-scheme: light)');

  // Header & control strip
  private readonly connStatus = getEl<HTMLDivElement>('conn-status');
  private readonly connStatusLabel = getEl<HTMLSpanElement>('conn-status-label');
  private readonly btnSettings = getEl<HTMLButtonElement>('btn-settings');

  private readonly endpointText = getEl<HTMLSpanElement>('endpoint-text');
  private readonly tabSep = getEl<HTMLSpanElement>('tab-sep');
  private readonly activeTabLabel = getEl<HTMLSpanElement>('active-tab-label');
  private readonly btnStop = getEl<HTMLButtonElement>('btn-stop');
  private readonly btnConnect = getEl<HTMLButtonElement>('btn-connect');

  // Feed, error, confirmation & toasts
  private readonly errorSlot = getEl<HTMLDivElement>('error-slot');
  private readonly feedScroll = getEl<HTMLElement>('feed-scroll');
  private readonly emptyState = getEl<HTMLDivElement>('empty-state');
  private readonly activitySection = getEl<HTMLElement>('activity-section');
  private readonly activityHeading = getEl<HTMLSpanElement>('activity-heading');
  private readonly btnClearLogs = getEl<HTMLButtonElement>('btn-clear-logs');
  private readonly activityList = getEl<HTMLDivElement>('activity-list');
  private readonly confirmSlot = getEl<HTMLDivElement>('confirm-slot');
  private readonly toasts = new ToastManager(getEl<HTMLDivElement>('toast-container'));

  // Bottom utility bar
  private readonly qtCdp = getEl<HTMLButtonElement>('qt-cdp');
  private readonly qtMarks = getEl<HTMLButtonElement>('qt-marks');
  private readonly qtConfirm = getEl<HTMLButtonElement>('qt-confirm');
  private readonly logCountText = getEl<HTMLSpanElement>('log-count-text');

  // Full-panel settings view
  private readonly settingsView = getEl<HTMLElement>('settings-view');
  private readonly btnSettingsBack = getEl<HTMLButtonElement>('btn-settings-back');
  private readonly settingsForm = getEl<HTMLFormElement>('settings-form');
  private readonly portInput = getEl<HTMLInputElement>('setting-port');
  private readonly tokenInput = getEl<HTMLInputElement>('setting-token');
  private readonly btnToggleToken = getEl<HTMLButtonElement>('btn-toggle-token');
  private readonly btnGenToken = getEl<HTMLButtonElement>('btn-gen-token');
  private readonly autoConnectCheckbox = getEl<HTMLInputElement>('setting-autoconnect');
  private readonly cdpCheckbox = getEl<HTMLInputElement>('setting-cdp');
  private readonly marksCheckbox = getEl<HTMLInputElement>('setting-marks');
  private readonly confirmCheckbox = getEl<HTMLInputElement>('setting-confirm');
  private readonly blockedDomainsInput = getEl<HTMLTextAreaElement>('setting-blocked-domains');
  private readonly allowedDomainsInput = getEl<HTMLTextAreaElement>('setting-allowed-domains');
  private readonly themePills = getEl<HTMLDivElement>('theme-pills');
  private readonly mcpTabs = getEl<HTMLDivElement>('mcp-tabs');
  private readonly mcpPathBadge = getEl<HTMLSpanElement>('mcp-path-badge');
  private readonly mcpCodeLabel = getEl<HTMLSpanElement>('mcp-code-label');
  private readonly mcpPathHelper = getEl<HTMLSpanElement>('mcp-path-helper');
  private readonly mcpConfigPreview = getEl<HTMLPreElement>('mcp-config-preview');
  private readonly btnCopyConfig = getEl<HTMLButtonElement>('btn-copy-config');
  private readonly btnResetSettings = getEl<HTMLButtonElement>('btn-reset-settings');

  // Lightbox
  private readonly lightbox = getEl<HTMLDivElement>('lightbox');
  private readonly lightboxImg = getEl<HTMLImageElement>('lightbox-img');
  private readonly lightboxCaption = getEl<HTMLSpanElement>('lightbox-caption');
  private readonly btnLightboxClose = getEl<HTMLButtonElement>('btn-lightbox-close');

  init(): void {
    this.bindEvents();
    this.applyTheme(this.settings.theme);
    this.renderAll();
    this.connectPort();
  }

  private bindEvents(): void {
    this.btnSettings.addEventListener('click', () => this.openSettings());
    this.btnSettingsBack.addEventListener('click', () => this.closeSettings());

    this.btnConnect.addEventListener('click', () => {
      if (
        this.state.connectionStatus === 'connected' ||
        this.state.connectionStatus === 'connecting'
      ) {
        this.postMessage({ type: 'DISCONNECT_BRIDGE' });
      } else {
        this.dismissedErrorText = null;
        this.postMessage({ type: 'CONNECT_BRIDGE' });
      }
    });

    this.btnStop.addEventListener('click', () => {
      this.postMessage({ type: 'STOP_CURRENT' });
    });

    this.btnClearLogs.addEventListener('click', () => {
      this.viewState.expandedLogs.clear();
      this.postMessage({ type: 'CLEAR_LOGS' });
    });

    // Bottom utility bar quick toggles
    this.qtCdp.addEventListener('click', () => {
      this.patchSetting({ useCdp: !this.settings.useCdp });
    });
    this.qtMarks.addEventListener('click', () => {
      this.patchSetting({ defaultIncludeMarks: !this.settings.defaultIncludeMarks });
    });
    this.qtConfirm.addEventListener('click', () => {
      this.patchSetting({ confirmSensitiveActions: !this.settings.confirmSensitiveActions });
    });

    // Settings controls
    this.btnToggleToken.addEventListener('click', () => {
      this.tokenRevealed = !this.tokenRevealed;
      this.tokenInput.type = this.tokenRevealed ? 'text' : 'password';
      this.btnToggleToken.setAttribute(
        'aria-label',
        this.tokenRevealed ? 'Hide auth token' : 'Show auth token'
      );
      this.btnToggleToken.replaceChildren(createEyeIcon(this.tokenRevealed));
    });

    this.btnGenToken.addEventListener('click', () => {
      const bytes = new Uint8Array(18);
      crypto.getRandomValues(bytes);
      const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      this.tokenInput.value = token;
      this.tokenRevealed = true;
      this.tokenInput.type = 'text';
      this.btnToggleToken.replaceChildren(createEyeIcon(true));
      this.updateMcpConfigPreview();
      this.toasts.show('info', 'Generated token. Save to apply.');
    });

    this.portInput.addEventListener('input', () => this.updateMcpConfigPreview());
    this.tokenInput.addEventListener('input', () => this.updateMcpConfigPreview());

    this.themePills.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.themeValue as ExtensionSettings['theme'];
        this.selectedTheme = val;
        this.updateThemePills(val);
        this.applyTheme(val);
      });
    });

    this.themeMedia.addEventListener('change', () => {
      const active = this.settingsView.classList.contains('hidden')
        ? this.settings.theme
        : this.selectedTheme;
      if (active === 'system') this.applyTheme('system');
    });

    this.mcpTabs.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeMcpTab = btn.dataset.mcpTab as McpConfigTab;
        this.mcpTabs.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((other) => {
          const selected = other === btn;
          other.classList.toggle('is-selected', selected);
          other.setAttribute('aria-selected', String(selected));
        });
        this.updateMcpConfigPreview();
      });
    });

    this.btnCopyConfig.addEventListener('click', () => {
      this.copyText(this.getFormConfigSnippet(), 'Config copied');
      this.btnCopyConfig.textContent = 'Copied';
      window.setTimeout(() => {
        this.btnCopyConfig.textContent = 'Copy';
      }, 1200);
    });

    this.btnResetSettings.addEventListener('click', () => {
      this.populateSettingsForm({ ...DEFAULT_SETTINGS });
      this.applyTheme(DEFAULT_SETTINGS.theme);
      this.toasts.show('info', 'Defaults loaded. Save to apply.');
    });

    this.settingsForm.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveSettingsFromForm();
    });

    // Lightbox
    this.btnLightboxClose.addEventListener('click', () => this.closeLightbox());
    this.lightbox
      .querySelector('.lightbox-backdrop')
      ?.addEventListener('click', () => this.closeLightbox());

    // Escape closes top overlay
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!this.lightbox.classList.contains('hidden')) {
          this.closeLightbox();
        } else if (!this.settingsView.classList.contains('hidden')) {
          this.closeSettings();
        }
      }
    });
  }

  private connectPort(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    try {
      const port = chrome.runtime.connect({ name: SIDEPANEL_PORT_NAME });
      this.port = port;
      this.reconnectAttempt = 0;

      port.onMessage.addListener((raw: unknown) => {
        this.handleBgMessage(raw as BgToSidePanelMessage);
      });

      port.onDisconnect.addListener(() => {
        this.port = null;
        this.scheduleReconnect();
      });

      this.postMessage({ type: 'GET_STATE' });
      this.postMessage({ type: 'GET_SETTINGS' });
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    const delay = Math.min(4000, 300 * Math.pow(1.6, this.reconnectAttempt));
    this.reconnectAttempt++;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connectPort();
    }, delay);
  }

  private postMessage(msg: SidePanelToBgMessage): void {
    if (!this.port) this.connectPort();
    try {
      this.port?.postMessage(msg);
    } catch {
      this.port = null;
      this.scheduleReconnect();
    }
  }

  private handleBgMessage(msg: BgToSidePanelMessage): void {
    if (!msg || typeof msg !== 'object' || !('type' in msg)) return;

    switch (msg.type) {
      case 'STATE_SYNC': {
        this.state = msg.state;
        if (!msg.state.lastError) this.dismissedErrorText = null;
        this.renderAll(true);
        if (!this.settingsView.classList.contains('hidden')) {
          this.updateMcpConfigPreview();
        }
        return;
      }

      case 'SETTINGS_SYNC': {
        this.settings = { ...DEFAULT_SETTINGS, ...msg.settings };
        this.applyTheme(this.settings.theme);
        this.renderUtilityBar();
        if (!this.settingsView.classList.contains('hidden')) {
          this.populateSettingsForm(this.settings);
        } else if (this.state.logs.length === 0) {
          this.renderFeed(false);
        }
        return;
      }

      case 'CONNECTION_CHANGED': {
        this.state.connectionStatus = msg.status;
        this.state.endpoint = msg.endpoint;
        this.state.connectedAt = msg.connectedAt;
        if (msg.serverPath) {
          this.state.serverPath = msg.serverPath;
        }
        if (msg.error !== undefined) {
          this.state.lastError = msg.error;
          this.dismissedErrorText = null;
        } else if (msg.status !== 'error') {
          this.state.lastError = undefined;
          this.dismissedErrorText = null;
        }
        this.renderHeader();
        this.renderControlStrip();
        this.renderErrorStrip();
        this.renderFeed(false);
        if (!this.settingsView.classList.contains('hidden')) {
          this.updateMcpConfigPreview();
        }
        return;
      }

      case 'LOG_ADDED': {
        const wasNearBottom = this.isNearBottom();
        this.upsertLog(msg.entry);
        if (msg.entry.status === 'running') {
          this.state.activeCommandId = msg.entry.id;
        }
        this.renderControlStrip();
        this.renderFeed(wasNearBottom);
        this.renderUtilityBar();
        return;
      }

      case 'LOG_UPDATED': {
        const wasNearBottom = this.isNearBottom();
        this.upsertLog(msg.entry);
        if (msg.entry.status === 'running') {
          this.state.activeCommandId = msg.entry.id;
        } else if (this.state.activeCommandId === msg.entry.id) {
          this.state.activeCommandId = undefined;
        }
        this.renderControlStrip();
        this.renderFeed(wasNearBottom);
        this.renderUtilityBar();
        return;
      }

      case 'LOGS_CLEARED': {
        this.state.logs = [];
        this.viewState.expandedLogs.clear();
        this.renderFeed(false);
        this.renderUtilityBar();
        return;
      }

      case 'ACTIVE_TAB_CHANGED': {
        this.state.activeTab = msg.tab;
        this.renderControlStrip();
        return;
      }

      case 'CONFIRM_REQUIRED': {
        this.state.pendingConfirmation = msg.request;
        this.renderConfirmSlot();
        return;
      }

      case 'CONFIRM_CLEARED': {
        this.state.pendingConfirmation = undefined;
        this.renderConfirmSlot();
        return;
      }

      case 'TOAST': {
        this.toasts.show(msg.level, msg.text);
        return;
      }

      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
      }
    }
  }

  private upsertLog(entry: ActionLogEntry): void {
    const idx = this.state.logs.findIndex((item) => item.id === entry.id);
    if (idx >= 0) {
      this.state.logs[idx] = entry;
    } else {
      this.state.logs.push(entry);
    }
  }

  private patchSetting(patch: Partial<ExtensionSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.renderUtilityBar();
    this.postMessage({ type: 'UPDATE_SETTING', patch });
  }

  private renderAll(scrollToLatest = false): void {
    this.renderHeader();
    this.renderControlStrip();
    this.renderErrorStrip();
    this.renderFeed(scrollToLatest);
    this.renderConfirmSlot();
    this.renderUtilityBar();
  }

  private renderHeader(): void {
    const status = this.state.connectionStatus;
    this.connStatus.className = `conn-status status-${status}`;
    this.connStatusLabel.textContent = STATUS_LABELS[status];
    this.connStatus.title =
      status === 'error' && this.state.lastError
        ? this.state.lastError
        : `${STATUS_LABELS[status]} · ${this.state.endpoint}`;
  }

  private renderControlStrip(): void {
    const bareEndpoint = this.state.endpoint.replace(/^wss?:\/\//, '');
    this.endpointText.textContent = bareEndpoint;
    this.endpointText.title = this.state.endpoint;

    const host = this.state.activeTab?.url ? extractHostname(this.state.activeTab.url) : '';
    this.tabSep.classList.toggle('hidden', !host);
    this.activeTabLabel.classList.toggle('hidden', !host);
    this.activeTabLabel.textContent = host;
    this.activeTabLabel.title = this.state.activeTab
      ? `${this.state.activeTab.title || ''}\n${this.state.activeTab.url || ''}`.trim()
      : '';

    const status = this.state.connectionStatus;
    const isBusy =
      Boolean(this.state.activeCommandId) ||
      this.state.logs.some(
        (entry) => entry.status === 'running' || entry.status === 'waiting_confirmation'
      );

    this.btnStop.classList.toggle('hidden', !isBusy);

    if (status === 'connected') {
      this.btnConnect.textContent = 'Disconnect';
      this.btnConnect.className = 'btn btn-secondary btn-xs';
    } else if (status === 'connecting') {
      this.btnConnect.textContent = 'Cancel';
      this.btnConnect.className = 'btn btn-secondary btn-xs';
    } else {
      this.btnConnect.textContent = 'Connect';
      this.btnConnect.className = 'btn btn-primary btn-xs';
    }
  }

  private renderErrorStrip(): void {
    if (
      this.state.connectionStatus === 'error' &&
      this.state.lastError &&
      this.state.lastError !== this.dismissedErrorText
    ) {
      const errorText = this.state.lastError;
      this.errorSlot.replaceChildren(
        createErrorStrip(errorText, () => {
          this.dismissedErrorText = errorText;
          this.renderErrorStrip();
        })
      );
    } else {
      this.errorSlot.replaceChildren();
    }
  }

  private renderConfirmSlot(): void {
    if (this.state.pendingConfirmation) {
      this.confirmSlot.replaceChildren(
        createConfirmationBar(this.state.pendingConfirmation, this.viewState, (requestId, approved) => {
          this.state.pendingConfirmation = undefined;
          this.renderConfirmSlot();
          this.postMessage({ type: 'CONFIRM_RESPONSE', requestId, approved });
        })
      );
    } else {
      this.confirmSlot.replaceChildren();
    }
  }

  private renderFeed(autoScroll = false): void {
    const count = this.state.logs.length;
    const hasLogs = count > 0;
    this.emptyState.classList.toggle('hidden', hasLogs);
    this.activitySection.classList.toggle('hidden', !hasLogs);

    if (!hasLogs) {
      this.activityList.replaceChildren();
      this.emptyState.replaceChildren(
        createEmptyState(
          this.state.connectionStatus,
          this.state.endpoint,
          this.settings.port,
          this.settings.authToken,
          this.state.serverPath,
          (text) => this.copyText(text, 'Config copied'),
          () => this.openSettings()
        )
      );
      return;
    }

    this.activityHeading.textContent = `Activity · ${count}`;
    const frag = document.createDocumentFragment();
    for (const entry of this.state.logs) {
      frag.appendChild(
        createLogRow(
          entry,
          this.viewState,
          (src, caption) => this.openLightbox(src, caption),
          (text) => this.copyText(text, 'Copied')
        )
      );
    }
    this.activityList.replaceChildren(frag);

    if (autoScroll) {
      window.requestAnimationFrame(() => {
        this.feedScroll.scrollTop = this.feedScroll.scrollHeight;
      });
    }
  }

  private renderUtilityBar(): void {
    this.setQuickToggle(this.qtCdp, this.settings.useCdp);
    this.setQuickToggle(this.qtMarks, this.settings.defaultIncludeMarks);
    this.setQuickToggle(this.qtConfirm, this.settings.confirmSensitiveActions);

    this.logCountText.textContent = String(this.state.logs.length);
  }

  private setQuickToggle(btn: HTMLButtonElement, active: boolean): void {
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }

  private isNearBottom(): boolean {
    const distance =
      this.feedScroll.scrollHeight - this.feedScroll.scrollTop - this.feedScroll.clientHeight;
    return distance < 80;
  }

  private copyText(text: string, successLabel: string): void {
    navigator.clipboard?.writeText(text).then(
      () => this.toasts.show('success', successLabel, 1800),
      () => this.toasts.show('error', 'Clipboard unavailable', 2200)
    );
  }

  // Settings View
  private openSettings(): void {
    this.populateSettingsForm(this.settings);
    this.settingsView.classList.remove('hidden');
    this.btnSettings.setAttribute('aria-expanded', 'true');
  }

  private closeSettings(): void {
    this.settingsView.classList.add('hidden');
    this.btnSettings.setAttribute('aria-expanded', 'false');
    this.applyTheme(this.settings.theme);
  }

  private populateSettingsForm(settings: ExtensionSettings): void {
    this.portInput.value = String(settings.port);
    this.tokenInput.value = settings.authToken;
    this.tokenRevealed = false;
    this.tokenInput.type = 'password';
    this.btnToggleToken.replaceChildren(createEyeIcon(false));

    this.autoConnectCheckbox.checked = settings.autoConnect;
    this.cdpCheckbox.checked = settings.useCdp;
    this.marksCheckbox.checked = settings.defaultIncludeMarks;
    this.confirmCheckbox.checked = settings.confirmSensitiveActions;

    this.blockedDomainsInput.value = settings.blockedDomains.join('\n');
    this.allowedDomainsInput.value = settings.allowedDomains.join('\n');

    this.selectedTheme = settings.theme;
    this.updateThemePills(settings.theme);
    this.updateMcpConfigPreview();
  }

  private updateThemePills(active: ExtensionSettings['theme']): void {
    this.themePills.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
      const selected = btn.dataset.themeValue === active;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-checked', String(selected));
    });
  }

  private applyTheme(theme: ExtensionSettings['theme']): void {
    const resolved =
      theme === 'system' ? (this.themeMedia.matches ? 'light' : 'dark') : theme;
    document.documentElement.setAttribute('data-theme', resolved);
  }

  private getFormConfigSnippet(): string {
    const parsedPort = Number(this.portInput.value);
    const port =
      Number.isFinite(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535
        ? Math.round(parsedPort)
        : DEFAULT_SETTINGS.port;
    const resolved = resolveMcpServerPath(this.state.serverPath);
    return buildMcpConfigSnippet(this.activeMcpTab, port, this.tokenInput.value, resolved.path);
  }

  private updateMcpConfigPreview(): void {
    const resolved = resolveMcpServerPath(this.state.serverPath);
    this.mcpConfigPreview.textContent = this.getFormConfigSnippet();
    this.mcpCodeLabel.textContent =
      this.activeMcpTab === 'cli'
        ? 'shell'
        : this.activeMcpTab === 'claude'
          ? 'claude_desktop_config.json'
          : 'mcp.json';

    this.mcpPathBadge.classList.remove('is-detected', 'is-build');
    this.mcpPathBadge.textContent = formatSourceLabel(resolved.source);
    if (resolved.source === 'detected') {
      this.mcpPathBadge.classList.add('is-detected');
      this.mcpPathHelper.textContent = 'Path detected from connected MCP server.';
    } else if (resolved.source === 'build') {
      this.mcpPathBadge.classList.add('is-build');
      this.mcpPathHelper.textContent = 'Path detected from local build output.';
    } else {
      this.mcpPathHelper.textContent = 'Replace /path/to/chrome-use with your local repo folder.';
    }
  }

  private parseDomainList(text: string): string[] {
    return text
      .split(/\r?\n|,/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
  }

  private saveSettingsFromForm(): void {
    const parsedPort = Number(this.portInput.value);
    const port = Number.isFinite(parsedPort)
      ? Math.max(1024, Math.min(65535, Math.round(parsedPort)))
      : DEFAULT_SETTINGS.port;

    const nextSettings: ExtensionSettings = {
      port,
      authToken: this.tokenInput.value.trim(),
      autoConnect: this.autoConnectCheckbox.checked,
      useCdp: this.cdpCheckbox.checked,
      defaultIncludeMarks: this.marksCheckbox.checked,
      confirmSensitiveActions: this.confirmCheckbox.checked,
      blockedDomains: this.parseDomainList(this.blockedDomainsInput.value),
      allowedDomains: this.parseDomainList(this.allowedDomainsInput.value),
      theme: this.selectedTheme,
    };

    this.settings = nextSettings;
    this.state.endpoint = `ws://${DEFAULT_BRIDGE_HOST}:${port}`;
    this.applyTheme(nextSettings.theme);
    this.renderHeader();
    this.renderControlStrip();
    this.renderUtilityBar();
    if (this.state.logs.length === 0) {
      this.renderFeed(false);
    }
    this.postMessage({ type: 'SAVE_SETTINGS', settings: nextSettings });
    this.closeSettings();
    this.toasts.show('success', 'Settings saved', 1800);
  }

  // Lightbox
  private openLightbox(src: string, caption: string): void {
    this.lightboxImg.src = src;
    this.lightboxCaption.textContent = caption;
    this.lightbox.classList.remove('hidden');
  }

  private closeLightbox(): void {
    this.lightbox.classList.add('hidden');
    this.lightboxImg.removeAttribute('src');
  }
}

const app = new SidePanelApp();
app.init();
