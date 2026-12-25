import { DEFAULT_BRIDGE_PORT } from '../shared/constants';
import type {
  ActionLogEntry,
  BridgeConnectionStatus,
  BridgeToolName,
  ConfirmationRequest,
} from '../shared/types';

declare const __BUILD_MCP_SERVER_PATH__: string | undefined;

const PLACEHOLDER_MCP_SERVER_PATH = '/path/to/chrome-use/dist/mcp-server.js';

export type McpServerPathSource = 'detected' | 'build' | 'placeholder';

export interface ResolvedMcpServerPath {
  path: string;
  source: McpServerPathSource;
}

export function resolveMcpServerPath(runtimePath?: string): ResolvedMcpServerPath {
  const live = typeof runtimePath === 'string' ? runtimePath.trim() : '';
  if (live) {
    return { path: live, source: 'detected' };
  }
  const built =
    typeof __BUILD_MCP_SERVER_PATH__ === 'string' ? __BUILD_MCP_SERVER_PATH__.trim() : '';
  if (built) {
    return { path: built, source: 'build' };
  }
  return { path: PLACEHOLDER_MCP_SERVER_PATH, source: 'placeholder' };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export type McpConfigTab = 'antigravity' | 'claude' | 'cli';

export interface PanelViewState {
  expandedLogs: Set<string>;
  expandedConfirmIds: Set<string>;
}

const COMPACT_VERBS: Partial<Record<BridgeToolName, string>> = {
  active_tab: 'tab',
  list_tabs: 'tabs',
  new_tab: 'newtab',
  switch_tab: 'switch',
  close_tab: 'close',
  navigate: 'nav',
  go_back: 'back',
  go_forward: 'fwd',
  reload: 'reload',
  observe: 'observe',
  screenshot: 'shot',
  click: 'click',
  double_click: 'dblclk',
  hover: 'hover',
  type: 'type',
  clear: 'clear',
  select: 'select',
  scroll: 'scroll',
  press_key: 'key',
  extract_text: 'extract',
  wait: 'wait',
  upload_file: 'upload',
  download: 'dl',
  list_downloads: 'dls',
  status: 'status',
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

function createIcon(
  paths: Array<{ tag: 'path' | 'circle' | 'rect' | 'line'; attrs: Record<string, string | number> }>,
  size = 12,
  strokeWidth = 1.9,
  extraClass?: string
): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': strokeWidth,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });
  if (extraClass) svg.setAttribute('class', extraClass);
  for (const p of paths) {
    svg.appendChild(svgEl(p.tag, p.attrs));
  }
  return svg;
}

export function createEyeIcon(revealed: boolean, size = 14): SVGSVGElement {
  if (revealed) {
    return createIcon(
      [
        { tag: 'path', attrs: { d: 'M3 3l18 18' } },
        { tag: 'path', attrs: { d: 'M10.6 10.6a2.8 2.8 0 0 0 3.8 3.8' } },
        { tag: 'path', attrs: { d: 'M6.6 6.7C4.2 8.2 2.5 12 2.5 12s3.5 6.5 9.5 6.5a9.4 9.4 0 0 0 4.3-1' } },
        { tag: 'path', attrs: { d: 'M9.9 5.7A9.4 9.4 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.8 16.8 0 0 1-2.8 3.8' } },
      ],
      size,
      1.75
    );
  }
  return createIcon(
    [
      { tag: 'path', attrs: { d: 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z' } },
      { tag: 'circle', attrs: { cx: 12, cy: 12, r: 2.8 } },
    ],
    size,
    1.75
  );
}

function createChevronIcon(size = 11, rotated = false): SVGSVGElement {
  return createIcon(
    [{ tag: 'path', attrs: { d: 'M9 6l6 6-6 6' } }],
    size,
    2,
    rotated ? 'chevron-inline is-rotated' : 'chevron-inline'
  );
}

function createStatusGlyph(status: ActionLogEntry['status']): SVGSVGElement {
  switch (status) {
    case 'running':
      return createIcon([{ tag: 'path', attrs: { d: 'M12 3a9 9 0 0 1 9 9' } }], 12, 2.5, 'spin');
    case 'ok':
      return createIcon([{ tag: 'path', attrs: { d: 'M5 12.5l4.5 4.5L19 7.5' } }], 12, 2.4);
    case 'error':
      return createIcon([{ tag: 'path', attrs: { d: 'M17 7L7 17M7 7l10 10' } }], 12, 2.4);
    case 'waiting_confirmation':
    case 'needs_confirmation':
      return createIcon(
        [
          { tag: 'path', attrs: { d: 'M12 4l8 15H4L12 4Z' } },
          { tag: 'path', attrs: { d: 'M12 10v3.5' } },
        ],
        12,
        2.1
      );
    case 'denied':
      return createIcon(
        [
          { tag: 'circle', attrs: { cx: 12, cy: 12, r: 8.5 } },
          { tag: 'path', attrs: { d: 'M6 6l12 12' } },
        ],
        12,
        2.1
      );
    case 'cancelled':
    default:
      return createIcon([{ tag: 'rect', attrs: { x: 6, y: 6, width: 12, height: 12, rx: 1.5 } }], 10, 2.2);
  }
}

export function extractHostname(url?: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'chrome:' || parsed.protocol === 'edge:' || parsed.protocol === 'about:') {
      return `${parsed.protocol.replace(':', '')}//${parsed.hostname || parsed.pathname.replace(/^\//, '')}`;
    }
    if (parsed.hostname) return parsed.hostname.replace(/^www\./, '');
    return url.slice(0, 24);
  } catch {
    return url.slice(0, 24);
  }
}

export function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatCompactVerb(tool: BridgeToolName): string {
  return COMPACT_VERBS[tool] ?? tool;
}

export function formatSourceLabel(source: McpServerPathSource): string {
  if (source === 'detected') return 'Detected';
  if (source === 'build') return 'Build path';
  return 'Placeholder';
}

export function buildMcpConfigSnippet(
  tab: McpConfigTab,
  port: number,
  authToken: string,
  serverPath?: string
): string {
  const resolvedPath = resolveMcpServerPath(serverPath).path;
  const env: Record<string, string> = {};
  if (port !== DEFAULT_BRIDGE_PORT) {
    env.CHROME_USE_PORT = String(port);
  }
  const trimmedToken = authToken.trim();
  if (trimmedToken) {
    env.CHROME_USE_TOKEN = trimmedToken;
  }

  if (tab === 'cli') {
    const envPrefix: string[] = [];
    if (env.CHROME_USE_PORT) envPrefix.push(`CHROME_USE_PORT=${env.CHROME_USE_PORT}`);
    if (env.CHROME_USE_TOKEN) envPrefix.push(`CHROME_USE_TOKEN="${env.CHROME_USE_TOKEN}"`);
    const prefix = envPrefix.length > 0 ? `${envPrefix.join(' ')} ` : '';
    const quotedPath = resolvedPath.includes(' ') ? `"${resolvedPath}"` : resolvedPath;
    return `${prefix}node ${quotedPath}`;
  }

  const serverEntry: Record<string, unknown> = {
    command: 'node',
    args: [resolvedPath],
  };
  if (Object.keys(env).length > 0) {
    serverEntry.env = env;
  }

  const payload = {
    mcpServers: {
      'chrome-use': serverEntry,
    },
  };

  if (tab === 'claude') {
    return `// claude_desktop_config.json\n${JSON.stringify(payload, null, 2)}`;
  }

  return JSON.stringify(payload, null, 2);
}

export function createEmptyState(
  status: BridgeConnectionStatus,
  endpoint: string,
  port: number,
  authToken: string,
  serverPath: string | undefined,
  onCopy: (text: string) => void,
  onOpenSettings: () => void
): HTMLElement {
  const wrap = el('div', 'empty-state');

  let heading = 'Waiting for agent';
  let desc = `No MCP client connected to ${endpoint}. Add this server to your client config to control Chrome.`;

  if (status === 'connected') {
    heading = 'Bridge connected';
    desc = `Listening on ${endpoint}. Tool calls from your MCP client will appear here.`;
  } else if (status === 'connecting') {
    heading = 'Connecting…';
    desc = `Trying ${endpoint}. Start your MCP client or server process.`;
  } else if (status === 'error') {
    heading = 'Connection failed';
    desc = `Could not reach ${endpoint}. Verify the server is running and port/token match.`;
  }

  wrap.appendChild(el('h1', 'empty-heading', heading));
  wrap.appendChild(el('p', 'empty-desc', desc));

  // Inline live MCP config block right in the empty state
  const resolved = resolveMcpServerPath(serverPath);
  const snippet = buildMcpConfigSnippet('antigravity', port, authToken, resolved.path);

  const frame = el('div', 'code-frame');
  const bar = el('div', 'code-frame-bar');
  const barLeft = el('div', 'code-frame-bar-left');
  barLeft.appendChild(el('span', 'code-frame-label mono', 'mcp.json'));
  const sourceBadge = el(
    'span',
    `source-label ${resolved.source === 'detected' ? 'is-detected' : resolved.source === 'build' ? 'is-build' : ''}`,
    formatSourceLabel(resolved.source)
  );
  barLeft.appendChild(sourceBadge);

  const copyBtn = el('button', 'code-copy-btn', 'Copy');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => {
    onCopy(snippet);
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => {
      copyBtn.textContent = 'Copy';
    }, 1200);
  });

  bar.appendChild(barLeft);
  bar.appendChild(copyBtn);

  const pre = el('pre', 'code-frame-body mono', snippet);
  frame.appendChild(bar);
  frame.appendChild(pre);
  wrap.appendChild(frame);

  const footerRow = el('div', 'empty-footer-row');
  footerRow.appendChild(
    el(
      'span',
      undefined,
      resolved.source === 'placeholder'
        ? 'Set your local path before launching.'
        : 'Ready for Antigravity, Cursor, or Claude.'
    )
  );
  const moreBtn = el('button', 'link-btn', 'Configure →');
  moreBtn.type = 'button';
  moreBtn.addEventListener('click', onOpenSettings);
  footerRow.appendChild(moreBtn);
  wrap.appendChild(footerRow);

  return wrap;
}

function createCopyableInspectorBlock(
  label: string,
  text: string,
  onCopy: (text: string) => void,
  isError = false
): HTMLElement {
  const block = el('div', 'inspector-block');
  const header = el('div', 'inspector-label-row');
  header.appendChild(el('span', 'inspector-label', label));

  const copyBtn = el('button', 'link-btn', 'Copy');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => {
    onCopy(text);
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => {
      copyBtn.textContent = 'Copy';
    }, 1200);
  });
  header.appendChild(copyBtn);

  const pre = el('pre', `inspector-code mono${isError ? ' is-error' : ''}`, text);
  block.appendChild(header);
  block.appendChild(pre);
  return block;
}

export function createLogRow(
  entry: ActionLogEntry,
  viewState: PanelViewState,
  onPreviewImage: (src: string, caption: string) => void,
  onCopy: (text: string) => void
): HTMLElement {
  const row = el('article', `log-row is-${entry.status}`);
  const isExpanded = viewState.expandedLogs.has(entry.id);
  if (isExpanded) row.classList.add('is-expanded');

  const trigger = el('button', 'log-row-trigger');
  trigger.type = 'button';
  trigger.setAttribute('aria-expanded', String(isExpanded));

  const glyph = el('span', `log-glyph status-${entry.status}`);
  glyph.appendChild(createStatusGlyph(entry.status));

  const verb = el('span', 'log-verb mono', formatCompactVerb(entry.tool));
  verb.title = entry.tool;

  const summary = el('span', 'log-summary', entry.summary || entry.tool);
  summary.title = entry.summary || entry.tool;

  const durText =
    entry.status === 'needs_confirmation'
      ? 'awaiting chat'
      : formatDuration(entry.durationMs);
  const dur = el(
    'span',
    entry.status === 'needs_confirmation' ? 'log-dur mono is-warn' : 'log-dur mono',
    durText || formatTime(entry.timestamp)
  );

  const chevron = el('span', 'log-chevron');
  chevron.appendChild(createChevronIcon(11));

  trigger.appendChild(glyph);
  trigger.appendChild(verb);
  trigger.appendChild(summary);
  trigger.appendChild(dur);
  trigger.appendChild(chevron);

  const inspector = el('div', 'log-inspector');
  if (!isExpanded) inspector.classList.add('hidden');

  if (entry.url) {
    inspector.appendChild(createCopyableInspectorBlock('Target', entry.url, onCopy));
  }

  if (entry.args && Object.keys(entry.args).length > 0) {
    let json = '';
    try {
      json = JSON.stringify(entry.args, null, 2);
    } catch {
      json = String(entry.args);
    }
    inspector.appendChild(createCopyableInspectorBlock('Args', json, onCopy));
  }

  if (entry.error) {
    inspector.appendChild(createCopyableInspectorBlock('Error', entry.error, onCopy, true));
  } else if (entry.result) {
    inspector.appendChild(createCopyableInspectorBlock('Result', entry.result, onCopy));
  }

  if (entry.screenshotDataUrl && entry.screenshotDataUrl.startsWith('data:image/')) {
    const block = el('div', 'inspector-block');
    block.appendChild(el('span', 'inspector-label', 'Capture'));
    const thumbBtn = el('button', 'inspector-thumb-btn');
    thumbBtn.type = 'button';
    thumbBtn.title = 'Expand screenshot';
    const img = document.createElement('img');
    img.className = 'inspector-thumb';
    img.src = entry.screenshotDataUrl;
    img.alt = `${entry.tool} capture`;
    thumbBtn.appendChild(img);
    thumbBtn.addEventListener('click', () => {
      onPreviewImage(entry.screenshotDataUrl!, `${entry.tool} · ${formatTime(entry.timestamp)}`);
    });
    block.appendChild(thumbBtn);
    inspector.appendChild(block);
  }

  if (inspector.childNodes.length === 0) {
    inspector.appendChild(el('span', 'setting-desc', 'No payload recorded.'));
  }

  trigger.addEventListener('click', () => {
    const next = !row.classList.contains('is-expanded');
    row.classList.toggle('is-expanded', next);
    inspector.classList.toggle('hidden', !next);
    trigger.setAttribute('aria-expanded', String(next));
    if (next) {
      viewState.expandedLogs.add(entry.id);
    } else {
      viewState.expandedLogs.delete(entry.id);
    }
  });

  row.appendChild(trigger);
  row.appendChild(inspector);
  return row;
}

export function createConfirmationBar(
  req: ConfirmationRequest,
  viewState: PanelViewState,
  onRespond: (requestId: string, approved: boolean) => void
): HTMLElement {
  const bar = el('section', `confirm-bar risk-${req.risk}`);
  bar.setAttribute('role', 'alertdialog');
  bar.setAttribute('aria-label', 'Approval required');

  const top = el('div', 'confirm-top');
  top.appendChild(el('span', 'confirm-title', 'Approval required'));
  top.appendChild(el('span', 'confirm-risk mono', `${req.risk} risk`));

  bar.appendChild(top);
  bar.appendChild(el('p', 'confirm-summary', req.summary || req.tool));
  bar.appendChild(el('p', 'confirm-reason', req.reason));

  if (req.details && Object.keys(req.details).length > 0) {
    const isExpanded = viewState.expandedConfirmIds.has(req.requestId);
    const toggle = el('button', 'confirm-details-btn');
    toggle.type = 'button';
    const chevron = createChevronIcon(10, isExpanded);
    toggle.appendChild(chevron);
    toggle.appendChild(el('span', undefined, 'Details'));

    let detailsJson = '';
    try {
      detailsJson = JSON.stringify(req.details, null, 2);
    } catch {
      detailsJson = String(req.details);
    }
    const pre = el('pre', 'inspector-code mono', detailsJson);
    if (!isExpanded) pre.classList.add('hidden');

    toggle.addEventListener('click', () => {
      const next = pre.classList.contains('hidden');
      pre.classList.toggle('hidden', !next);
      chevron.classList.toggle('is-rotated', next);
      if (next) {
        viewState.expandedConfirmIds.add(req.requestId);
      } else {
        viewState.expandedConfirmIds.delete(req.requestId);
      }
    });

    bar.appendChild(toggle);
    bar.appendChild(pre);
  }

  const actions = el('div', 'confirm-actions');
  const denyBtn = el('button', 'btn btn-secondary btn-sm', 'Deny');
  denyBtn.type = 'button';
  const allowBtn = el('button', 'btn btn-primary btn-sm', 'Allow once');
  allowBtn.type = 'button';

  denyBtn.addEventListener('click', () => {
    denyBtn.disabled = true;
    allowBtn.disabled = true;
    onRespond(req.requestId, false);
  });

  allowBtn.addEventListener('click', () => {
    denyBtn.disabled = true;
    allowBtn.disabled = true;
    onRespond(req.requestId, true);
  });

  actions.appendChild(denyBtn);
  actions.appendChild(allowBtn);
  bar.appendChild(actions);
  return bar;
}

export function createErrorStrip(message: string, onDismiss?: () => void): HTMLElement {
  const strip = el('div', 'error-strip');
  strip.setAttribute('role', 'alert');
  strip.appendChild(el('span', 'error-strip-text', message));

  if (onDismiss) {
    const closeBtn = el('button', 'icon-btn');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Dismiss error');
    closeBtn.appendChild(createIcon([{ tag: 'path', attrs: { d: 'M18 6L6 18M6 6l12 12' } }], 12));
    closeBtn.addEventListener('click', onDismiss);
    strip.appendChild(closeBtn);
  }

  return strip;
}

export class ToastManager {
  private readonly container: HTMLElement;

  constructor(container: HTMLElement) {
    this.container = container;
  }

  show(level: 'info' | 'success' | 'error', text: string, durationMs = 2600): void {
    const toast = el('div', `toast toast-${level}`);
    toast.appendChild(el('span', 'toast-dot'));
    toast.appendChild(el('span', 'toast-text', text));
    this.container.appendChild(toast);

    while (this.container.children.length > 2) {
      this.container.firstElementChild?.remove();
    }

    const dismiss = () => {
      if (!toast.isConnected || toast.classList.contains('is-leaving')) return;
      toast.classList.add('is-leaving');
      window.setTimeout(() => toast.remove(), 160);
    };

    toast.addEventListener('click', dismiss);
    window.setTimeout(dismiss, durationMs);
  }
}
