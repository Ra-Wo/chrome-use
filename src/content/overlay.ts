import type { ContentToBgMessage } from '../shared/protocol';
import type { InteractiveElementInfo } from '../shared/types';
import { OVERLAY_HOST_ID } from './domSnapshot';

interface OverlayElements {
  host: HTMLDivElement;
  root: ShadowRoot;
  borderFrame: HTMLDivElement;
  pill: HTMLDivElement;
  statusText: HTMLSpanElement;
  somLayer: HTMLDivElement;
  flashLayer: HTMLDivElement;
  cursor: HTMLDivElement;
  cursorSvg: SVGSVGElement;
}

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 2147483647;
  display: block;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}

* {
  box-sizing: border-box;
}

.cu-border {
  position: fixed;
  inset: 0;
  pointer-events: none;
  border: 1.5px solid rgba(255, 255, 255, 0.22);
  box-shadow:
    inset 0 0 0 1px rgba(0, 0, 0, 0.18),
    0 0 0 1px rgba(0, 0, 0, 0.12);
  opacity: 0;
  transition: opacity 160ms ease;
}

.cu-border.active {
  opacity: 1;
}

.cu-pill {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%) translateY(8px);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px 6px 11px;
  border-radius: 9999px;
  background: rgba(15, 15, 17, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #ededef;
  font-size: 12px;
  line-height: 1;
  font-weight: 500;
  letter-spacing: -0.01em;
  pointer-events: none;
  opacity: 0;
  transition: opacity 160ms ease, transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
  max-width: min(90vw, 440px);
}

.cu-pill.active {
  opacity: 1;
  pointer-events: auto;
  transform: translateX(-50%) translateY(0);
}

.cu-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: #22c55e;
  flex-shrink: 0;
}

.cu-status {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #ededef;
}

.cu-stop-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #ededef;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  padding: 4px 9px;
  border-radius: 9999px;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 120ms ease, border-color 120ms ease;
}

.cu-stop-btn:hover {
  background: rgba(239, 68, 68, 0.24);
  border-color: rgba(239, 68, 68, 0.65);
  color: #ffffff;
}

.cu-som-layer,
.cu-flash-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
}

.cu-som-box {
  position: fixed;
  border: 1px dashed rgba(17, 17, 19, 0.65);
  outline: 1px solid rgba(255, 255, 255, 0.45);
  background: rgba(17, 17, 19, 0.04);
  border-radius: 2px;
  pointer-events: none;
}

.cu-som-tag {
  position: fixed;
  min-width: 17px;
  height: 16px;
  padding: 0 4px;
  border-radius: 3px;
  background: #111113;
  color: #fafafa;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  border: 1px solid rgba(255, 255, 255, 0.85);
  pointer-events: none;
}

.cu-flash-box {
  position: fixed;
  border: 1.5px solid rgba(250, 250, 250, 0.92);
  outline: 1.5px solid rgba(17, 17, 19, 0.72);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  pointer-events: none;
  animation: cu-flash-rect 440ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes cu-flash-rect {
  0% {
    opacity: 0.95;
    transform: scale(0.98);
  }
  100% {
    opacity: 0;
    transform: scale(1.03);
  }
}

.cu-flash-ripple {
  position: fixed;
  width: 28px;
  height: 28px;
  margin-left: -14px;
  margin-top: -14px;
  border-radius: 9999px;
  border: 1.5px solid rgba(250, 250, 250, 0.92);
  outline: 1px solid rgba(17, 17, 19, 0.65);
  background: rgba(17, 17, 19, 0.14);
  pointer-events: none;
  animation: cu-ripple 440ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes cu-ripple {
  0% {
    opacity: 0.95;
    transform: scale(0.35);
  }
  100% {
    opacity: 0;
    transform: scale(1.55);
  }
}

.cu-cursor {
  position: fixed;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  pointer-events: none;
  opacity: 0;
  transform: translate3d(0, 0, 0);
  transition: transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
  will-change: transform, opacity;
  z-index: 2;
}

.cu-cursor.active {
  opacity: 1;
}

.cu-cursor-svg {
  position: absolute;
  left: -4.5px;
  top: -3.8px;
  width: 24px;
  height: 24px;
  display: block;
  transform-origin: 4.5px 3.8px;
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.45));
}

.cu-cursor-svg.pressing {
  animation: cu-cursor-press 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes cu-cursor-press {
  0% { transform: scale(1); }
  35% { transform: scale(0.84); }
  100% { transform: scale(1); }
}
`;

const FAVICON_DATA_ATTR = 'data-chrome-use-favicon';
const CURSOR_FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<style>path{stroke:#1f1f24}@media (prefers-color-scheme:dark){path{stroke:#e2e0e8}}</style>' +
  '<path d="M4.5 3.8 L10.1 19.6 L12.8 12.8 L19.6 10.1 Z" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>';
const CURSOR_FAVICON_URL = `data:image/svg+xml,${encodeURIComponent(CURSOR_FAVICON_SVG)}`;

interface SavedFaviconLink {
  element: HTMLLinkElement;
  parent: Node;
  nextSibling: Node | null;
}

let overlayRef: OverlayElements | null = null;
let lastCursorPos: { x: number; y: number } | null = null;
let faviconActive = false;
let savedFavicons: SavedFaviconLink[] = [];
let injectedFavicon: HTMLLinkElement | null = null;

function setAgentFavicon(active: boolean): void {
  try {
    const head = document.head;
    if (!head) {
      return;
    }

    if (active) {
      if (faviconActive) {
        if (!injectedFavicon || !injectedFavicon.isConnected) {
          const link = document.createElement('link');
          link.rel = 'icon';
          link.type = 'image/svg+xml';
          link.setAttribute(FAVICON_DATA_ATTR, 'true');
          link.href = CURSOR_FAVICON_URL;
          head.appendChild(link);
          injectedFavicon = link;
        }
        return;
      }

      const existing = Array.from(
        document.querySelectorAll<HTMLLinkElement>('link[rel*="icon"]'),
      ).filter((el) => el.getAttribute(FAVICON_DATA_ATTR) !== 'true');

      savedFavicons = [];
      for (const el of existing) {
        const parent = el.parentNode;
        if (parent) {
          savedFavicons.push({ element: el, parent, nextSibling: el.nextSibling });
          parent.removeChild(el);
        }
      }

      for (const stale of Array.from(
        document.querySelectorAll<HTMLLinkElement>(`link[${FAVICON_DATA_ATTR}="true"]`),
      )) {
        stale.remove();
      }

      const link = document.createElement('link');
      link.rel = 'icon';
      link.type = 'image/svg+xml';
      link.setAttribute(FAVICON_DATA_ATTR, 'true');
      link.href = CURSOR_FAVICON_URL;
      head.appendChild(link);

      injectedFavicon = link;
      faviconActive = true;
      return;
    }

    for (const stale of Array.from(
      document.querySelectorAll<HTMLLinkElement>(`link[${FAVICON_DATA_ATTR}="true"]`),
    )) {
      stale.remove();
    }
    injectedFavicon = null;

    if (savedFavicons.length > 0) {
      for (let i = savedFavicons.length - 1; i >= 0; i -= 1) {
        const { element, parent, nextSibling } = savedFavicons[i];
        try {
          if (parent.isConnected) {
            if (nextSibling && nextSibling.parentNode === parent) {
              parent.insertBefore(element, nextSibling);
            } else {
              parent.appendChild(element);
            }
          } else {
            head.appendChild(element);
          }
        } catch {
          // Ignore individual link restore errors
        }
      }
      savedFavicons = [];
    }

    faviconActive = false;
  } catch {
    // Ignore CSP or DOM restrictions on favicon mutation
  }
}

function sendStopRequest(): void {
  const msg: ContentToBgMessage = { type: 'USER_STOP_REQUESTED' };
  try {
    const maybePromise = chrome.runtime.sendMessage(msg);
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      (maybePromise as Promise<unknown>).catch(() => {
        // Ignore disconnected background worker
      });
    }
  } catch {
    // Extension context invalidated
  }
}

function ensureOverlay(): OverlayElements | null {
  if (overlayRef && overlayRef.host.isConnected) {
    return overlayRef;
  }

  const mountTarget = document.documentElement ?? document.body;
  if (!mountTarget) {
    return null;
  }

  const existing = document.getElementById(OVERLAY_HOST_ID);
  if (existing) {
    existing.remove();
  }

  const host = document.createElement('div');
  host.id = OVERLAY_HOST_ID;
  host.style.cssText =
    'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;display:block;margin:0;padding:0;border:0;background:transparent;';

  const root = host.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = OVERLAY_STYLES;
  root.appendChild(style);

  const borderFrame = document.createElement('div');
  borderFrame.className = 'cu-border';
  root.appendChild(borderFrame);

  const somLayer = document.createElement('div');
  somLayer.className = 'cu-som-layer';
  root.appendChild(somLayer);

  const flashLayer = document.createElement('div');
  flashLayer.className = 'cu-flash-layer';
  root.appendChild(flashLayer);

  const cursor = document.createElement('div');
  cursor.className = 'cu-cursor';
  cursor.setAttribute('aria-hidden', 'true');

  const svgNs = 'http://www.w3.org/2000/svg';
  const cursorSvg = document.createElementNS(svgNs, 'svg');
  cursorSvg.setAttribute('class', 'cu-cursor-svg');
  cursorSvg.setAttribute('viewBox', '0 0 24 24');
  cursorSvg.setAttribute('width', '24');
  cursorSvg.setAttribute('height', '24');
  cursorSvg.setAttribute('fill', 'none');

  const cursorPath = document.createElementNS(svgNs, 'path');
  cursorPath.setAttribute('d', 'M4.5 3.8 L10.1 19.6 L12.8 12.8 L19.6 10.1 Z');
  cursorPath.setAttribute('fill', '#111113');
  cursorPath.setAttribute('stroke', '#fafafa');
  cursorPath.setAttribute('stroke-width', '1.8');
  cursorPath.setAttribute('stroke-linecap', 'round');
  cursorPath.setAttribute('stroke-linejoin', 'round');
  cursorSvg.appendChild(cursorPath);
  cursor.appendChild(cursorSvg);
  root.appendChild(cursor);

  const pill = document.createElement('div');
  pill.className = 'cu-pill';

  const dot = document.createElement('span');
  dot.className = 'cu-dot';
  pill.appendChild(dot);

  const statusText = document.createElement('span');
  statusText.className = 'cu-status';
  statusText.textContent = 'Chrome Use is working…';
  pill.appendChild(statusText);

  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'cu-stop-btn';
  stopBtn.textContent = 'Stop';
  stopBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    sendStopRequest();
  });
  pill.appendChild(stopBtn);

  root.appendChild(pill);
  mountTarget.appendChild(host);

  overlayRef = {
    host,
    root,
    borderFrame,
    pill,
    statusText,
    somLayer,
    flashLayer,
    cursor,
    cursorSvg,
  };
  return overlayRef;
}

function spawnRipple(ov: OverlayElements, x: number, y: number): void {
  const ripple = document.createElement('div');
  ripple.className = 'cu-flash-ripple';
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;
  ov.flashLayer.appendChild(ripple);
  setTimeout(() => ripple.remove(), 460);
}

export function moveCursorTo(x: number, y: number, ripple = false): void {
  const ov = ensureOverlay();
  if (!ov) {
    return;
  }

  const targetX = Math.round(x);
  const targetY = Math.round(y);

  if (!lastCursorPos) {
    ov.cursor.style.transition = 'none';
    ov.cursor.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`;
    void ov.cursor.offsetWidth;
    ov.cursor.style.transition = '';
  } else {
    ov.cursor.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`;
  }

  lastCursorPos = { x: targetX, y: targetY };
  ov.cursor.classList.add('active');

  if (ripple) {
    ov.cursorSvg.classList.remove('pressing');
    void ov.cursorSvg.getBoundingClientRect();
    ov.cursorSvg.classList.add('pressing');
    spawnRipple(ov, targetX, targetY);
  }
}

export function setAgentActive(active: boolean, statusText?: string): void {
  setAgentFavicon(active);

  if (!active && !overlayRef) {
    return;
  }
  const ov = ensureOverlay();
  if (!ov) {
    return;
  }
  if (statusText) {
    ov.statusText.textContent = statusText;
  } else if (active) {
    ov.statusText.textContent = 'Chrome Use is working…';
  }
  ov.borderFrame.classList.toggle('active', active);
  ov.pill.classList.toggle('active', active);
  if (!active) {
    hideSomLabels();
    ov.cursor.classList.remove('active');
    lastCursorPos = null;
  }
}

export function showSomLabels(elements: Array<Pick<InteractiveElementInfo, 'id' | 'rect'>>): void {
  const ov = ensureOverlay();
  if (!ov) {
    return;
  }

  ov.somLayer.replaceChildren();

  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  const vh = window.innerHeight || document.documentElement.clientHeight || 720;
  const fragment = document.createDocumentFragment();

  for (const item of elements) {
    const { x, y, width, height } = item.rect;
    if (width <= 0 || height <= 0) continue;
    if (x + width < 0 || y + height < 0 || x > vw || y > vh) continue;

    const box = document.createElement('div');
    box.className = 'cu-som-box';
    box.style.left = `${Math.max(0, x)}px`;
    box.style.top = `${Math.max(0, y)}px`;
    box.style.width = `${Math.min(width, vw - Math.max(0, x))}px`;
    box.style.height = `${Math.min(height, vh - Math.max(0, y))}px`;
    fragment.appendChild(box);

    const tag = document.createElement('div');
    tag.className = 'cu-som-tag';
    tag.textContent = String(item.id);
    const tagLeft = Math.min(Math.max(0, x - 2), Math.max(0, vw - 26));
    const tagTop = Math.min(Math.max(0, y - 10), Math.max(0, vh - 18));
    tag.style.left = `${tagLeft}px`;
    tag.style.top = `${tagTop}px`;
    fragment.appendChild(tag);
  }

  ov.somLayer.appendChild(fragment);
}

export function hideSomLabels(): void {
  if (!overlayRef) {
    return;
  }
  overlayRef.somLayer.replaceChildren();
}

export function flashTarget(
  rect?: { x: number; y: number; width: number; height: number },
  x?: number,
  y?: number,
): void {
  const ov = ensureOverlay();
  if (!ov) {
    return;
  }

  if (rect && rect.width > 0 && rect.height > 0) {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    moveCursorTo(cx, cy, true);

    const box = document.createElement('div');
    box.className = 'cu-flash-box';
    box.style.left = `${Math.max(0, rect.x - 2)}px`;
    box.style.top = `${Math.max(0, rect.y - 2)}px`;
    box.style.width = `${rect.width + 4}px`;
    box.style.height = `${rect.height + 4}px`;
    ov.flashLayer.appendChild(box);
    setTimeout(() => box.remove(), 460);
    return;
  }

  if (typeof x === 'number' && typeof y === 'number') {
    moveCursorTo(x, y, true);
  }
}
