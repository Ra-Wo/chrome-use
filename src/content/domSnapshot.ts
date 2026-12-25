import type {
  InteractiveElementInfo,
  PageSnapshot,
  TargetInspectInfo,
} from '../shared/types';

export const OVERLAY_HOST_ID = '__chrome_use_overlay_host';

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'checkbox',
  'radio',
  'combobox',
  'menuitem',
  'tab',
  'option',
  'switch',
  'searchbox',
]);

const SKIP_TEXT_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'IFRAME',
  'HEAD',
  'OBJECT',
  'EMBED',
  'META',
  'LINK',
]);

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HGROUP',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TR',
  'UL',
  'BR',
]);

const PASSWORD_MASK = '••••••';

interface CandidateElement {
  element: Element;
  rect: { x: number; y: number; width: number; height: number };
  tier: number;
  offsetX: number;
  offsetY: number;
  doc: Document;
}

const elementRegistry = new Map<number, WeakRef<Element>>();

function escapeCssIdent(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/([^\w-])/g, '\\$1');
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncateText(text: string, maxLen: number): string {
  const cleaned = collapseWhitespace(text);
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

function isPasswordField(el: Element): boolean {
  if (el instanceof HTMLInputElement || el.tagName.toUpperCase() === 'INPUT') {
    const input = el as HTMLInputElement;
    const inputType = (input.getAttribute('type') || input.type || '').toLowerCase();
    if (inputType === 'password') {
      return true;
    }
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase();
    if (autocomplete.includes('current-password') || autocomplete.includes('new-password')) {
      return true;
    }
  }
  return false;
}

function getOwnerWindow(el: Element): Window | null {
  return el.ownerDocument?.defaultView ?? window;
}

function isAriaHidden(el: Element): boolean {
  return (el.getAttribute('aria-hidden') || '').toLowerCase() === 'true';
}

function isComputedHidden(el: Element, win: Window): boolean {
  let style: CSSStyleDeclaration;
  try {
    style = win.getComputedStyle(el);
  } catch {
    return false;
  }
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
    return true;
  }
  const opacity = Number.parseFloat(style.opacity);
  if (!Number.isNaN(opacity) && opacity <= 0.01) {
    return true;
  }
  return false;
}

function isInteractiveElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();

  if (tag === 'A' && el.hasAttribute('href')) {
    return true;
  }
  if (tag === 'BUTTON' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'SUMMARY') {
    return true;
  }
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') || '').toLowerCase();
    return type !== 'hidden';
  }

  const role = (el.getAttribute('role') || '').trim().toLowerCase();
  if (role && INTERACTIVE_ROLES.has(role)) {
    return true;
  }

  const contentEditable = el.getAttribute('contenteditable');
  if (contentEditable !== null) {
    const normalized = contentEditable.trim().toLowerCase();
    if (normalized === '' || normalized === 'true' || normalized === 'plaintext-only') {
      const parentEditable = el.parentElement?.getAttribute('contenteditable');
      const isNestedEditable =
        parentEditable !== null &&
        parentEditable !== undefined &&
        ['', 'true', 'plaintext-only'].includes(parentEditable.trim().toLowerCase());
      if (!isNestedEditable) {
        return true;
      }
    }
  }

  if (el.hasAttribute('onclick')) {
    return true;
  }

  const tabindexAttr = el.getAttribute('tabindex');
  if (tabindexAttr !== null) {
    const parsed = Number.parseInt(tabindexAttr.trim(), 10);
    if (!Number.isNaN(parsed) && parsed !== -1) {
      return true;
    }
  }

  return false;
}

function isDisabled(el: Element): boolean {
  if ('disabled' in el && Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)) {
    return true;
  }
  if ((el.getAttribute('aria-disabled') || '').toLowerCase() === 'true') {
    return true;
  }
  return false;
}

function isChecked(el: Element): boolean | undefined {
  if (el.tagName.toUpperCase() === 'INPUT') {
    const input = el as HTMLInputElement;
    const type = (input.type || '').toLowerCase();
    if (type === 'checkbox' || type === 'radio') {
      return Boolean(input.checked);
    }
  }
  const ariaChecked = el.getAttribute('aria-checked');
  if (ariaChecked === 'true') return true;
  if (ariaChecked === 'false') return false;
  return undefined;
}

function computeRole(el: Element): string {
  const explicitRole = (el.getAttribute('role') || '').trim().toLowerCase();
  if (explicitRole) {
    return explicitRole;
  }

  const tag = el.tagName.toUpperCase();
  switch (tag) {
    case 'A':
      return el.hasAttribute('href') ? 'link' : 'generic';
    case 'BUTTON':
    case 'SUMMARY':
      return 'button';
    case 'SELECT':
      return 'combobox';
    case 'TEXTAREA':
      return 'textbox';
    case 'INPUT': {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') {
        return 'button';
      }
      if (type === 'search') return 'searchbox';
      if (type === 'range') return 'slider';
      return 'textbox';
    }
    default: {
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ['', 'true', 'plaintext-only'].includes(ce.trim().toLowerCase())) {
        return 'textbox';
      }
      return tag.toLowerCase();
    }
  }
}

function getLabelText(el: Element, doc: Document): string {
  const root = el.getRootNode();
  const rootQuery = root instanceof ShadowRoot || root instanceof Document ? root : doc;

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && collapseWhitespace(ariaLabel)) {
    return truncateText(ariaLabel, 120);
  }

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const parts: string[] = [];
    for (const refId of labelledBy.split(/\s+/)) {
      if (!refId) continue;
      const labelEl =
        rootQuery.getElementById?.(refId) ?? doc.getElementById(refId);
      if (labelEl?.textContent) {
        parts.push(labelEl.textContent);
      }
    }
    const joined = truncateText(parts.join(' '), 120);
    if (joined) {
      return joined;
    }
  }

  const id = el.getAttribute('id');
  if (id) {
    try {
      const labelEl = rootQuery.querySelector(`label[for="${escapeCssIdent(id)}"]`);
      if (labelEl?.textContent) {
        const text = truncateText(labelEl.textContent, 120);
        if (text) return text;
      }
    } catch {
      // Ignore invalid selector edge cases
    }
  }

  if ('labels' in el) {
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length > 0) {
      const combined = Array.from(labels)
        .map((l) => l.textContent || '')
        .join(' ');
      const text = truncateText(combined, 120);
      if (text) return text;
    }
  }

  const wrappingLabel = el.closest('label');
  if (wrappingLabel && wrappingLabel !== el) {
    const text = truncateText(wrappingLabel.textContent || '', 120);
    if (text) return text;
  }

  const alt = el.getAttribute('alt');
  if (alt && collapseWhitespace(alt)) {
    return truncateText(alt, 120);
  }

  const title = el.getAttribute('title');
  if (title && collapseWhitespace(title)) {
    return truncateText(title, 120);
  }

  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement;
    const type = (input.type || 'text').toLowerCase();
    if ((type === 'button' || type === 'submit' || type === 'reset') && input.value) {
      return truncateText(input.value, 120);
    }
    if (input.placeholder) {
      return truncateText(input.placeholder, 120);
    }
    return '';
  }

  if (tag === 'TEXTAREA') {
    const textarea = el as HTMLTextAreaElement;
    return textarea.placeholder ? truncateText(textarea.placeholder, 120) : '';
  }

  if (tag === 'SELECT') {
    const select = el as HTMLSelectElement;
    const selected = select.selectedOptions?.[0];
    if (selected?.textContent) {
      return truncateText(selected.textContent, 80);
    }
    return '';
  }

  const rawText = (el as HTMLElement).innerText ?? el.textContent ?? '';
  const text = truncateText(rawText, 120);
  if (text) {
    return text;
  }

  const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt');
  if (imgAlt && collapseWhitespace(imgAlt)) {
    return truncateText(imgAlt, 120);
  }

  const childAria = el.querySelector('[aria-label]')?.getAttribute('aria-label');
  if (childAria && collapseWhitespace(childAria)) {
    return truncateText(childAria, 120);
  }

  return '';
}

function getSafeValue(el: Element): string | undefined {
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement;
    const type = (input.type || 'text').toLowerCase();
    if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') {
      return undefined;
    }
    if (isPasswordField(input)) {
      return input.value.length > 0 ? PASSWORD_MASK : '';
    }
    if (type === 'checkbox' || type === 'radio') {
      return input.value && input.value !== 'on' ? truncateText(input.value, 60) : undefined;
    }
    return input.value ? truncateText(input.value, 100) : undefined;
  }

  if (tag === 'TEXTAREA') {
    const textarea = el as HTMLTextAreaElement;
    return textarea.value ? truncateText(textarea.value, 100) : undefined;
  }

  if (tag === 'SELECT') {
    const select = el as HTMLSelectElement;
    return select.value ? truncateText(select.value, 80) : undefined;
  }

  const ce = el.getAttribute('contenteditable');
  if (ce !== null && ['', 'true', 'plaintext-only'].includes(ce.trim().toLowerCase())) {
    const text = truncateText(el.textContent || '', 100);
    return text || undefined;
  }

  return undefined;
}

function isUniqueSelector(root: Document | ShadowRoot, selector: string, target: Element): boolean {
  try {
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === target;
  } catch {
    return false;
  }
}

function buildCompactSelector(el: Element): string {
  const root = el.getRootNode();
  const queryRoot: Document | ShadowRoot =
    root instanceof ShadowRoot || root instanceof Document ? root : el.ownerDocument;
  const tag = el.tagName.toLowerCase();

  const id = el.getAttribute('id');
  if (id) {
    const selector = `#${escapeCssIdent(id)}`;
    if (isUniqueSelector(queryRoot, selector, el)) {
      return selector;
    }
  }

  for (const attr of ['data-testid', 'data-test', 'data-cy']) {
    const val = el.getAttribute(attr);
    if (val) {
      const selector = `[${attr}="${val.replace(/"/g, '\\"')}"]`;
      if (isUniqueSelector(queryRoot, selector, el)) {
        return selector;
      }
    }
  }

  const nameAttr = el.getAttribute('name');
  if (nameAttr) {
    const selector = `${tag}[name="${nameAttr.replace(/"/g, '\\"')}"]`;
    if (isUniqueSelector(queryRoot, selector, el)) {
      return selector;
    }
  }

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.length <= 60) {
    const selector = `${tag}[aria-label="${ariaLabel.replace(/"/g, '\\"')}"]`;
    if (isUniqueSelector(queryRoot, selector, el)) {
      return selector;
    }
  }

  const segments: string[] = [];
  let current: Element | null = el;
  let depth = 0;

  while (current && current.nodeType === Node.ELEMENT_NODE && depth < 5) {
    const currentTag = current.tagName.toLowerCase();
    const currentId = current.getAttribute('id');
    if (currentId) {
      const idSel = `#${escapeCssIdent(currentId)}`;
      if (isUniqueSelector(queryRoot, idSel, current)) {
        segments.unshift(idSel);
        break;
      }
    }

    let index = 1;
    let sibling = current.previousElementSibling;
    let sameTagCount = 1;
    while (sibling) {
      if (sibling.tagName.toLowerCase() === currentTag) {
        index += 1;
        sameTagCount += 1;
      }
      sibling = sibling.previousElementSibling;
    }
    sibling = current.nextElementSibling;
    while (sibling) {
      if (sibling.tagName.toLowerCase() === currentTag) {
        sameTagCount += 1;
      }
      sibling = sibling.nextElementSibling;
    }

    const segment = sameTagCount > 1 ? `${currentTag}:nth-of-type(${index})` : currentTag;
    segments.unshift(segment);

    const candidate = segments.join(' > ');
    if (isUniqueSelector(queryRoot, candidate, el)) {
      return candidate;
    }

    current = current.parentElement;
    depth += 1;
  }

  return segments.join(' > ') || tag;
}

function computeViewportTier(
  rect: { x: number; y: number; width: number; height: number },
  vw: number,
  vh: number,
): number {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;

  const intersectsViewport = right > 0 && bottom > 0 && rect.x < vw && rect.y < vh;
  if (intersectsViewport) {
    return 0;
  }

  const nearViewport =
    right > -vw * 0.5 && bottom > -vh && rect.x < vw * 1.5 && rect.y < vh * 2;
  if (nearViewport) {
    return 1;
  }

  return 2;
}

function collectInteractiveElements(
  root: ParentNode,
  doc: Document,
  win: Window,
  offsetX: number,
  offsetY: number,
  vw: number,
  vh: number,
  results: CandidateElement[],
  visitedRoots: Set<Node>,
): void {
  if (visitedRoots.has(root as Node)) {
    return;
  }
  visitedRoots.add(root as Node);

  const stack: Element[] = [];
  const children = root.children;
  for (let i = children.length - 1; i >= 0; i -= 1) {
    stack.push(children[i]);
  }

  while (stack.length > 0) {
    const el = stack.pop()!;

    if (el.id === OVERLAY_HOST_ID) {
      continue;
    }

    const tag = el.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE' || tag === 'HEAD') {
      continue;
    }

    if (isAriaHidden(el) || el.hasAttribute('inert')) {
      continue;
    }

    if (isComputedHidden(el, win)) {
      continue;
    }

    if (isInteractiveElement(el)) {
      const domRect = el.getBoundingClientRect();
      if (domRect.width >= 2 && domRect.height >= 2) {
        const rect = {
          x: Math.round(domRect.left + offsetX),
          y: Math.round(domRect.top + offsetY),
          width: Math.round(domRect.width),
          height: Math.round(domRect.height),
        };
        const tier = computeViewportTier(rect, vw, vh);
        results.push({ element: el, rect, tier, offsetX, offsetY, doc });
      }
    }

    if (tag === 'SVG') {
      continue;
    }

    if (tag === 'IFRAME') {
      try {
        const iframe = el as HTMLIFrameElement;
        const iframeDoc = iframe.contentDocument;
        const iframeWin = iframe.contentWindow;
        if (iframeDoc && iframeWin && iframeDoc.documentElement) {
          const iframeRect = iframe.getBoundingClientRect();
          if (iframeRect.width >= 2 && iframeRect.height >= 2) {
            collectInteractiveElements(
              iframeDoc,
              iframeDoc,
              iframeWin,
              offsetX + iframeRect.left,
              offsetY + iframeRect.top,
              vw,
              vh,
              results,
              visitedRoots,
            );
          }
        }
      } catch {
        // Cross-origin iframe — safely ignore
      }
      continue;
    }

    const shadow = el.shadowRoot;
    if (shadow) {
      collectInteractiveElements(
        shadow,
        doc,
        win,
        offsetX,
        offsetY,
        vw,
        vh,
        results,
        visitedRoots,
      );
    }

    const elChildren = el.children;
    for (let i = elChildren.length - 1; i >= 0; i -= 1) {
      stack.push(elChildren[i]);
    }
  }
}

function formatOutlineLine(info: InteractiveElementInfo): string {
  const attrs: string[] = [];
  if (info.type) {
    attrs.push(`type="${info.type}"`);
  }
  if (info.role && info.role !== info.tag && info.role !== 'generic') {
    attrs.push(`role="${info.role}"`);
  }
  if (info.placeholder) {
    attrs.push(`placeholder="${truncateText(info.placeholder, 40)}"`);
  }
  if (info.value !== undefined && info.value !== '') {
    attrs.push(`value="${truncateText(info.value, 40)}"`);
  }
  if (info.href) {
    attrs.push(`href="${truncateText(info.href, 60)}"`);
  }
  if (info.checked !== undefined) {
    attrs.push(info.checked ? 'checked' : 'unchecked');
  }
  if (info.disabled) {
    attrs.push('disabled');
  }

  const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
  const label = info.text ? ` "${truncateText(info.text, 80)}"` : '';
  return `[${info.id}] <${info.tag}${attrStr}>${label}`;
}

function extractTextFromNode(
  node: Node,
  win: Window,
  chunks: string[],
  charCountRef: { value: number },
  maxChars: number,
): void {
  if (charCountRef.value >= maxChars) {
    return;
  }

  if (node.nodeType === Node.TEXT_NODE) {
    const raw = node.nodeValue || '';
    const cleaned = collapseWhitespace(raw);
    if (cleaned) {
      chunks.push(cleaned);
      charCountRef.value += cleaned.length + 1;
    }
    return;
  }

  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return;
  }

  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as Element;
    if (el.id === OVERLAY_HOST_ID) {
      return;
    }
    const tag = el.tagName.toUpperCase();
    if (SKIP_TEXT_TAGS.has(tag)) {
      return;
    }
    if (isAriaHidden(el) || el.hasAttribute('inert')) {
      return;
    }
    if (isComputedHidden(el, win)) {
      return;
    }
    if (tag === 'BR') {
      chunks.push('\n');
      return;
    }

    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock && chunks.length > 0 && chunks[chunks.length - 1] !== '\n') {
      chunks.push('\n');
    }

    if (el.shadowRoot) {
      for (const child of Array.from(el.shadowRoot.childNodes)) {
        extractTextFromNode(child, win, chunks, charCountRef, maxChars);
        if (charCountRef.value >= maxChars) return;
      }
    }

    for (const child of Array.from(el.childNodes)) {
      extractTextFromNode(child, win, chunks, charCountRef, maxChars);
      if (charCountRef.value >= maxChars) return;
    }

    if (isBlock && chunks.length > 0 && chunks[chunks.length - 1] !== '\n') {
      chunks.push('\n');
    }
    return;
  }

  for (const child of Array.from(node.childNodes)) {
    extractTextFromNode(child, win, chunks, charCountRef, maxChars);
    if (charCountRef.value >= maxChars) return;
  }
}

export function extractReadableText(root?: Element | Document, maxChars = 6000): string {
  const target: Element | null =
    root instanceof Element
      ? root
      : (root ?? document).querySelector('main, [role="main"], article') ??
        (root ?? document).body ??
        (root ?? document).documentElement;

  if (!target) {
    return '';
  }

  const win = getOwnerWindow(target) ?? window;
  const chunks: string[] = [];
  const counter = { value: 0 };
  extractTextFromNode(target, win, chunks, counter, maxChars + 200);

  const lines: string[] = [];
  let currentLine: string[] = [];
  for (const chunk of chunks) {
    if (chunk === '\n') {
      const joined = currentLine.join(' ').trim();
      if (joined) {
        lines.push(joined);
      }
      currentLine = [];
    } else {
      currentLine.push(chunk);
    }
  }
  const trailing = currentLine.join(' ').trim();
  if (trailing) {
    lines.push(trailing);
  }

  const fullText = lines.join('\n').trim();
  if (fullText.length <= maxChars) {
    return fullText;
  }
  return `${fullText.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function getElementById(id: number): Element | null {
  const ref = elementRegistry.get(id);
  if (!ref) {
    return null;
  }
  const el = ref.deref();
  if (!el || !el.isConnected) {
    elementRegistry.delete(id);
    return null;
  }
  return el;
}

function querySelectorDeep(
  root: Document | ShadowRoot,
  selector: string,
  visited: Set<Node>,
): Element | null {
  if (visited.has(root)) {
    return null;
  }
  visited.add(root);

  try {
    const direct = root.querySelector(selector);
    if (direct && direct.id !== OVERLAY_HOST_ID) {
      return direct;
    }
  } catch {
    return null;
  }

  const stack: Element[] = Array.from(root.children);
  while (stack.length > 0) {
    const el = stack.shift()!;
    if (el.id === OVERLAY_HOST_ID) {
      continue;
    }

    if (el.shadowRoot) {
      const foundInShadow = querySelectorDeep(el.shadowRoot, selector, visited);
      if (foundInShadow) {
        return foundInShadow;
      }
    }

    if (el.tagName.toUpperCase() === 'IFRAME') {
      try {
        const iframeDoc = (el as HTMLIFrameElement).contentDocument;
        if (iframeDoc) {
          const foundInIframe = querySelectorDeep(iframeDoc, selector, visited);
          if (foundInIframe) {
            return foundInIframe;
          }
        }
      } catch {
        // Cross-origin iframe
      }
    }

    for (const child of Array.from(el.children)) {
      stack.push(child);
    }
  }

  return null;
}

export function resolveElement(id?: number, selector?: string): Element | null {
  if (typeof id === 'number') {
    const byId = getElementById(id);
    if (byId) {
      return byId;
    }
  }

  if (selector && selector.trim()) {
    return querySelectorDeep(document, selector.trim(), new Set());
  }

  return null;
}

export function getElementViewportRect(el: Element): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const localRect = el.getBoundingClientRect();
  let offsetX = 0;
  let offsetY = 0;

  let currentWin: Window | null = getOwnerWindow(el);
  let safety = 0;
  while (currentWin && currentWin !== window && safety < 10) {
    try {
      const frameEl = currentWin.frameElement;
      if (!frameEl) break;
      const frameRect = frameEl.getBoundingClientRect();
      offsetX += frameRect.left;
      offsetY += frameRect.top;
      currentWin = currentWin.parent;
    } catch {
      break;
    }
    safety += 1;
  }

  return {
    x: Math.round(localRect.left + offsetX),
    y: Math.round(localRect.top + offsetY),
    width: Math.round(localRect.width),
    height: Math.round(localRect.height),
  };
}

export function inspectTarget(id?: number, selector?: string): TargetInspectInfo | null {
  const el = resolveElement(id, selector);
  if (!el) {
    return null;
  }

  const doc = el.ownerDocument ?? document;
  const tag = el.tagName.toLowerCase();
  const role = computeRole(el);
  const text = getLabelText(el, doc);
  const nameAttr = el.getAttribute('name') || undefined;
  const placeholderRaw = el.getAttribute('placeholder');
  const placeholderAttr = placeholderRaw ? truncateText(placeholderRaw, 80) : undefined;
  const typeAttr =
    tag === 'input'
      ? (el.getAttribute('type') || (el as HTMLInputElement).type || 'text').toLowerCase()
      : undefined;
  const autocompleteAttr = el.getAttribute('autocomplete') || undefined;
  const hrefRaw = tag === 'a' ? (el as HTMLAnchorElement).getAttribute('href') : null;
  const hrefAttr = hrefRaw ? truncateText(hrefRaw, 200) : undefined;

  return {
    tag,
    role,
    text,
    ...(nameAttr ? { name: nameAttr } : {}),
    ...(placeholderAttr ? { placeholder: placeholderAttr } : {}),
    ...(typeAttr ? { type: typeAttr } : {}),
    ...(autocompleteAttr ? { autocomplete: autocompleteAttr } : {}),
    ...(hrefAttr ? { href: hrefAttr } : {}),
    selector: buildCompactSelector(el),
  };
}

export function capturePageSnapshot(maxElements = 120, maxTextChars = 6000): PageSnapshot {
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  const vh = window.innerHeight || document.documentElement.clientHeight || 720;
  const scrollX = Math.round(window.scrollX || document.documentElement.scrollLeft || 0);
  const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
  const scrollHeight = Math.round(
    Math.max(
      document.documentElement?.scrollHeight || 0,
      document.body?.scrollHeight || 0,
      vh,
    ),
  );

  const candidates: CandidateElement[] = [];
  collectInteractiveElements(document, document, window, 0, 0, vw, vh, candidates, new Set());

  candidates.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (Math.abs(a.rect.y - b.rect.y) > 8) return a.rect.y - b.rect.y;
    return a.rect.x - b.rect.x;
  });

  const selected = candidates.slice(0, Math.max(0, maxElements));

  elementRegistry.clear();
  const elements: InteractiveElementInfo[] = [];
  const outlineLines: string[] = [];

  for (let i = 0; i < selected.length; i += 1) {
    const id = i + 1;
    const candidate = selected[i];
    const el = candidate.element;
    elementRegistry.set(id, new WeakRef(el));

    const tag = el.tagName.toLowerCase();
    const role = computeRole(el);
    const label = getLabelText(el, candidate.doc);
    const rawValue = getSafeValue(el);
    const typeAttr =
      tag === 'input'
        ? (el.getAttribute('type') || (el as HTMLInputElement).type || 'text').toLowerCase()
        : undefined;
    const placeholderAttr = el.getAttribute('placeholder') || undefined;
    const nameAttr = el.getAttribute('name') || undefined;
    const hrefAttr = tag === 'a' ? (el as HTMLAnchorElement).getAttribute('href') || undefined : undefined;
    const disabled = isDisabled(el) || undefined;
    const checked = isChecked(el);

    const info: InteractiveElementInfo = {
      id,
      tag,
      role,
      text: label,
      ...(nameAttr ? { name: nameAttr } : {}),
      ...(placeholderAttr ? { placeholder: truncateText(placeholderAttr, 80) } : {}),
      ...(rawValue !== undefined ? { value: rawValue } : {}),
      ...(hrefAttr ? { href: truncateText(hrefAttr, 200) } : {}),
      ...(typeAttr ? { type: typeAttr } : {}),
      ...(disabled ? { disabled: true } : {}),
      ...(checked !== undefined ? { checked } : {}),
      rect: candidate.rect,
      selector: buildCompactSelector(el),
    };

    elements.push(info);
    outlineLines.push(formatOutlineLine(info));
  }

  const pageText = extractReadableText(document, maxTextChars);

  return {
    url: window.location.href,
    title: document.title || '',
    viewport: {
      width: Math.round(vw),
      height: Math.round(vh),
      scrollX,
      scrollY,
      scrollHeight,
    },
    elements,
    outline: outlineLines.join('\n'),
    pageText,
    timestamp: Date.now(),
  };
}
