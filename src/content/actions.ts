import type { ActionRequest, ActionResult } from '../shared/types';
import {
  extractReadableText,
  OVERLAY_HOST_ID,
  resolveElement,
} from './domSnapshot';

const KEY_ALIASES: Record<string, { key: string; code: string; keyCode: number }> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  return: { key: 'Enter', code: 'Enter', keyCode: 13 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  space: { key: ' ', code: 'Space', keyCode: 32 },
  ' ': { key: ' ', code: 'Space', keyCode: 32 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  del: { key: 'Delete', code: 'Delete', keyCode: 46 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextFrame(ms = 32): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    setTimeout(finish, ms);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(finish));
    }
  });
}

type WindowWithCtors = Window &
  Partial<
    Pick<
      typeof globalThis,
      | 'HTMLInputElement'
      | 'HTMLTextAreaElement'
      | 'HTMLSelectElement'
      | 'InputEvent'
      | 'Event'
      | 'PointerEvent'
      | 'MouseEvent'
      | 'KeyboardEvent'
    >
  >;

function getOwnerWindow(el: Element): WindowWithCtors {
  return (el.ownerDocument?.defaultView ?? window) as WindowWithCtors;
}

function getOwnerDocument(el: Element): Document {
  return el.ownerDocument ?? document;
}

function isPasswordInput(el: Element): boolean {
  if (el.tagName.toUpperCase() !== 'INPUT') {
    return false;
  }
  const input = el as HTMLInputElement;
  const type = (input.getAttribute('type') || input.type || '').toLowerCase();
  if (type === 'password') {
    return true;
  }
  const ac = (input.getAttribute('autocomplete') || '').toLowerCase();
  return ac.includes('current-password') || ac.includes('new-password');
}

function isDisabled(el: Element): boolean {
  if ('disabled' in el && Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)) {
    return true;
  }
  return (el.getAttribute('aria-disabled') || '').toLowerCase() === 'true';
}

function elementFromPointDeep(x: number, y: number): Element | null {
  let doc: Document = document;
  let localX = x;
  let localY = y;
  let target: Element | null = null;
  let depth = 0;

  while (depth < 8) {
    let found: Element | null = null;
    try {
      found = doc.elementFromPoint(localX, localY);
    } catch {
      break;
    }
    if (!found || found.id === OVERLAY_HOST_ID) {
      break;
    }

    target = found;

    if (found.shadowRoot) {
      try {
        const inner = found.shadowRoot.elementFromPoint(localX, localY);
        if (inner && inner !== found) {
          target = inner;
          found = inner;
        }
      } catch {
        // Ignore shadow query errors
      }
    }

    if (found.tagName.toUpperCase() === 'IFRAME') {
      try {
        const iframe = found as HTMLIFrameElement;
        const iframeDoc = iframe.contentDocument;
        if (iframeDoc) {
          const rect = iframe.getBoundingClientRect();
          localX -= rect.left;
          localY -= rect.top;
          doc = iframeDoc;
          depth += 1;
          continue;
        }
      } catch {
        // Cross-origin iframe — stop at the iframe element
      }
    }

    break;
  }

  return target;
}

function resolveTarget(action: ActionRequest): Element | null {
  const byIdOrSelector = resolveElement(action.id, action.selector);
  if (byIdOrSelector) {
    return byIdOrSelector;
  }
  if (typeof action.x === 'number' && typeof action.y === 'number') {
    return elementFromPointDeep(action.x, action.y);
  }
  return null;
}

function getDeepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  let depth = 0;
  while (active && depth < 10) {
    if (active.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
      depth += 1;
      continue;
    }
    if (active.tagName.toUpperCase() === 'IFRAME') {
      try {
        const iframeActive = (active as HTMLIFrameElement).contentDocument?.activeElement;
        if (iframeActive) {
          active = iframeActive;
          depth += 1;
          continue;
        }
      } catch {
        break;
      }
    }
    break;
  }
  return active;
}

function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const label =
    el.getAttribute('aria-label') ||
    el.getAttribute('placeholder') ||
    el.getAttribute('title') ||
    (isPasswordInput(el) ? '' : (el.textContent || '').replace(/\s+/g, ' ').trim());
  const trimmed = label.length > 48 ? `${label.slice(0, 47)}…` : label;
  return trimmed ? `<${tag}> "${trimmed}"` : `<${tag}>`;
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const win = getOwnerWindow(el);
  let proto: object | undefined;
  if (el.tagName.toUpperCase() === 'INPUT') {
    proto = win.HTMLInputElement?.prototype ?? HTMLInputElement.prototype;
  } else if (el.tagName.toUpperCase() === 'TEXTAREA') {
    proto = win.HTMLTextAreaElement?.prototype ?? HTMLTextAreaElement.prototype;
  } else if (el.tagName.toUpperCase() === 'SELECT') {
    proto = win.HTMLSelectElement?.prototype ?? HTMLSelectElement.prototype;
  }

  const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined;
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
}

function dispatchInputEvents(
  el: Element,
  inputType: string,
  data: string | null,
  includeChange = true,
): void {
  const win = getOwnerWindow(el);
  const InputEventCtor = win.InputEvent ?? InputEvent;
  const EventCtor = win.Event ?? Event;
  try {
    el.dispatchEvent(
      new InputEventCtor('input', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType,
        data,
      }),
    );
  } catch {
    el.dispatchEvent(new EventCtor('input', { bubbles: true, cancelable: true, composed: true }));
  }
  if (includeChange) {
    el.dispatchEvent(new EventCtor('change', { bubbles: true, cancelable: false }));
  }
}

function createPointerOrMouse(
  win: WindowWithCtors,
  type: string,
  clientX: number,
  clientY: number,
  bubbles: boolean,
  cancelable: boolean,
  detail: number,
  buttons: number,
  isPointer: boolean,
): Event {
  const init: MouseEventInit = {
    bubbles,
    cancelable,
    composed: true,
    view: win,
    clientX,
    clientY,
    screenX: clientX,
    screenY: clientY,
    button: 0,
    buttons,
    detail,
  };
  if (isPointer && typeof win.PointerEvent === 'function') {
    return new win.PointerEvent(type, {
      ...init,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    });
  }
  const MouseEventCtor = win.MouseEvent ?? MouseEvent;
  return new MouseEventCtor(type, init);
}

function dispatchHoverEvents(el: Element, clientX: number, clientY: number): void {
  const win = getOwnerWindow(el);
  el.dispatchEvent(createPointerOrMouse(win, 'pointerover', clientX, clientY, true, true, 0, 0, true));
  el.dispatchEvent(createPointerOrMouse(win, 'mouseover', clientX, clientY, true, true, 0, 0, false));
  el.dispatchEvent(createPointerOrMouse(win, 'pointerenter', clientX, clientY, false, false, 0, 0, true));
  el.dispatchEvent(createPointerOrMouse(win, 'mouseenter', clientX, clientY, false, false, 0, 0, false));
  el.dispatchEvent(createPointerOrMouse(win, 'pointermove', clientX, clientY, true, true, 0, 0, true));
  el.dispatchEvent(createPointerOrMouse(win, 'mousemove', clientX, clientY, true, true, 0, 0, false));
}

function dispatchSingleClick(el: Element, clientX: number, clientY: number, detail = 1): void {
  const win = getOwnerWindow(el);
  el.dispatchEvent(createPointerOrMouse(win, 'pointerdown', clientX, clientY, true, true, detail, 1, true));
  el.dispatchEvent(createPointerOrMouse(win, 'mousedown', clientX, clientY, true, true, detail, 1, false));
  if (el instanceof HTMLElement || typeof (el as HTMLElement).focus === 'function') {
    try {
      (el as HTMLElement).focus({ preventScroll: true });
    } catch {
      // Ignore focus errors
    }
  }
  el.dispatchEvent(createPointerOrMouse(win, 'pointerup', clientX, clientY, true, true, detail, 0, true));
  el.dispatchEvent(createPointerOrMouse(win, 'mouseup', clientX, clientY, true, true, detail, 0, false));
  el.dispatchEvent(createPointerOrMouse(win, 'click', clientX, clientY, true, true, detail, 0, false));
}

function parseKeySpec(rawKey: string): {
  key: string;
  code: string;
  keyCode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
} {
  const parts = rawKey.split('+').map((p) => p.trim()).filter(Boolean);
  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;
  let metaKey = false;
  let mainPart = rawKey;

  if (parts.length > 1) {
    mainPart = parts.pop()!;
    for (const mod of parts) {
      const m = mod.toLowerCase();
      if (m === 'ctrl' || m === 'control') ctrlKey = true;
      else if (m === 'shift') shiftKey = true;
      else if (m === 'alt' || m === 'option') altKey = true;
      else if (m === 'meta' || m === 'cmd' || m === 'command' || m === 'win') metaKey = true;
    }
  }

  const normalized = mainPart.toLowerCase();
  const alias = KEY_ALIASES[normalized];
  if (alias) {
    return { ...alias, ctrlKey, shiftKey, altKey, metaKey };
  }

  if (mainPart.length === 1) {
    const upper = mainPart.toUpperCase();
    const isLetter = upper >= 'A' && upper <= 'Z';
    const isDigit = mainPart >= '0' && mainPart <= '9';
    return {
      key: mainPart,
      code: isLetter ? `Key${upper}` : isDigit ? `Digit${mainPart}` : mainPart,
      keyCode: upper.charCodeAt(0),
      ctrlKey,
      shiftKey,
      altKey,
      metaKey,
    };
  }

  return { key: mainPart, code: mainPart, keyCode: 0, ctrlKey, shiftKey, altKey, metaKey };
}

function dispatchKeyPress(el: Element, rawKey: string): boolean {
  const win = getOwnerWindow(el);
  const spec = parseKeySpec(rawKey);
  const init: KeyboardEventInit = {
    key: spec.key,
    code: spec.code,
    keyCode: spec.keyCode,
    which: spec.keyCode,
    bubbles: true,
    cancelable: true,
    composed: true,
    ctrlKey: spec.ctrlKey,
    shiftKey: spec.shiftKey,
    altKey: spec.altKey,
    metaKey: spec.metaKey,
  };

  const KeyboardEventCtor = win.KeyboardEvent ?? KeyboardEvent;
  const downEvent = new KeyboardEventCtor('keydown', init);
  const notCancelled = el.dispatchEvent(downEvent);

  if (spec.key === 'Enter' || spec.key === ' ' || spec.key.length === 1) {
    el.dispatchEvent(new KeyboardEventCtor('keypress', init));
  }

  el.dispatchEvent(new KeyboardEventCtor('keyup', init));
  return notCancelled;
}

function trySubmitForm(el: Element): void {
  const form = (el as HTMLInputElement).form ?? el.closest('form');
  if (!form) return;
  try {
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.submit();
    }
  } catch {
    // Ignore blocked/invalid form submit errors
  }
}

function isContentEditableElement(el: Element): boolean {
  const attr = el.getAttribute('contenteditable');
  if (attr !== null && ['', 'true', 'plaintext-only'].includes(attr.trim().toLowerCase())) {
    return true;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

function setContentEditableText(el: Element, text: string, clearFirst: boolean): void {
  const doc = getOwnerDocument(el);
  const win = getOwnerWindow(el);

  if (el instanceof HTMLElement) {
    el.focus({ preventScroll: true });
  }

  let handled = false;
  try {
    const selection = win.getSelection();
    if (selection) {
      const range = doc.createRange();
      range.selectNodeContents(el);
      if (!clearFirst) {
        range.collapse(false);
      }
      selection.removeAllRanges();
      selection.addRange(range);
      if (clearFirst && text === '') {
        handled = doc.execCommand('delete', false);
      } else {
        handled = doc.execCommand('insertText', false, text);
      }
    }
  } catch {
    handled = false;
  }

  if (!handled) {
    el.textContent = clearFirst ? text : `${el.textContent ?? ''}${text}`;
    dispatchInputEvents(el, text ? 'insertText' : 'deleteContentBackward', text || null, true);
  }
}

function findNearestScrollable(el: Element | null): HTMLElement | null {
  let current = el;
  while (current && current !== document.body && current !== document.documentElement) {
    if (current instanceof HTMLElement) {
      const style = getOwnerWindow(current).getComputedStyle(current);
      const canScrollY =
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        current.scrollHeight > current.clientHeight + 4;
      const canScrollX =
        (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
        current.scrollWidth > current.clientWidth + 4;
      if (canScrollY || canScrollX) {
        return current;
      }
    }
    current = current.parentElement;
  }
  return null;
}

function findLargestScrollableContainer(): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestScore = 0;
  const candidates = document.querySelectorAll('main, [role="main"], section, div');
  for (let i = 0; i < candidates.length && i < 400; i += 1) {
    const el = candidates[i];
    if (!(el instanceof HTMLElement) || el.id === OVERLAY_HOST_ID) continue;
    if (el.scrollHeight <= el.clientHeight + 20) continue;
    const style = window.getComputedStyle(el);
    if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') continue;
    const rect = el.getBoundingClientRect();
    const score = rect.width * rect.height;
    if (score > bestScore && rect.height >= 150 && rect.width >= 150) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

async function handlePointerAction(
  action: ActionRequest,
  mode: 'click' | 'double_click' | 'hover',
): Promise<ActionResult> {
  const target = resolveTarget(action);
  if (!target) {
    return {
      ok: false,
      message: `Target element not found for ${mode} (id=${action.id ?? 'none'}, selector=${action.selector ?? 'none'}, x=${action.x ?? 'none'}, y=${action.y ?? 'none'}).`,
    };
  }

  if (mode !== 'hover' && isDisabled(target)) {
    return {
      ok: false,
      message: `Cannot ${mode} disabled element ${describeElement(target)}.`,
    };
  }

  try {
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
  } catch {
    target.scrollIntoView({ block: 'center', inline: 'center' });
  }
  await nextFrame(40);

  const rect = target.getBoundingClientRect();
  const useRawCoords =
    typeof action.x === 'number' &&
    typeof action.y === 'number' &&
    !action.id &&
    !action.selector &&
    target.ownerDocument === document;
  const clientX = useRawCoords ? action.x! : rect.left + rect.width / 2;
  const clientY = useRawCoords ? action.y! : rect.top + rect.height / 2;

  dispatchHoverEvents(target, clientX, clientY);

  if (mode === 'click') {
    dispatchSingleClick(target, clientX, clientY, 1);
    return {
      ok: true,
      message: `Clicked ${describeElement(target)}.`,
      url: window.location.href,
      title: document.title,
    };
  }

  if (mode === 'double_click') {
    dispatchSingleClick(target, clientX, clientY, 1);
    dispatchSingleClick(target, clientX, clientY, 2);
    const win = getOwnerWindow(target);
    target.dispatchEvent(createPointerOrMouse(win, 'dblclick', clientX, clientY, true, true, 2, 0, false));
    return {
      ok: true,
      message: `Double-clicked ${describeElement(target)}.`,
      url: window.location.href,
      title: document.title,
    };
  }

  return {
    ok: true,
    message: `Hovered over ${describeElement(target)}.`,
  };
}

async function handleType(action: ActionRequest): Promise<ActionResult> {
  const hasExplicitTarget =
    typeof action.id === 'number' ||
    Boolean(action.selector) ||
    (typeof action.x === 'number' && typeof action.y === 'number');
  const target = hasExplicitTarget ? resolveTarget(action) : getDeepActiveElement();

  if (!target) {
    return {
      ok: false,
      message: `Input element not found for type (id=${action.id ?? 'none'}, selector=${action.selector ?? 'none'}).`,
    };
  }

  if (isDisabled(target)) {
    return {
      ok: false,
      message: `Cannot type into disabled element ${describeElement(target)}.`,
    };
  }

  const text = action.text ?? '';
  const clearFirst = action.clearFirst !== false;
  const password = isPasswordInput(target);

  try {
    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
  } catch {
    target.scrollIntoView({ block: 'center', inline: 'center' });
  }
  await nextFrame(30);

  if (target instanceof HTMLElement || typeof (target as HTMLElement).focus === 'function') {
    try {
      (target as HTMLElement).focus({ preventScroll: true });
    } catch {
      // Ignore focus errors
    }
  }

  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const field = target as HTMLInputElement | HTMLTextAreaElement;
    if (clearFirst) {
      setNativeValue(field, '');
      dispatchInputEvents(field, 'deleteContentBackward', null, false);
    }
    const nextValue = clearFirst ? text : `${field.value}${text}`;
    setNativeValue(field, nextValue);
    dispatchInputEvents(field, 'insertText', text, true);
  } else if (isContentEditableElement(target)) {
    setContentEditableText(target, text, clearFirst);
  } else {
    return {
      ok: false,
      message: `Element ${describeElement(target)} is not editable (expected input, textarea, or contenteditable).`,
    };
  }

  if (action.pressEnter) {
    await nextFrame(20);
    const notCancelled = dispatchKeyPress(target, 'Enter');
    if (notCancelled && (tag === 'INPUT' || tag === 'TEXTAREA')) {
      trySubmitForm(target);
    }
  }

  const displayText = password ? '••••••' : text.length > 40 ? `${text.slice(0, 39)}…` : text;
  return {
    ok: true,
    message: `Typed "${displayText}" into ${describeElement(target)}${action.pressEnter ? ' and pressed Enter' : ''}.`,
    url: window.location.href,
    title: document.title,
  };
}

async function handleClear(action: ActionRequest): Promise<ActionResult> {
  const target = resolveTarget(action);
  if (!target) {
    return {
      ok: false,
      message: `Element not found for clear (id=${action.id ?? 'none'}, selector=${action.selector ?? 'none'}).`,
    };
  }

  if (isDisabled(target)) {
    return {
      ok: false,
      message: `Cannot clear disabled element ${describeElement(target)}.`,
    };
  }

  if (target instanceof HTMLElement || typeof (target as HTMLElement).focus === 'function') {
    try {
      (target as HTMLElement).focus({ preventScroll: true });
    } catch {
      // Ignore focus errors
    }
  }

  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const field = target as HTMLInputElement | HTMLTextAreaElement;
    setNativeValue(field, '');
    dispatchInputEvents(field, 'deleteContentBackward', null, true);
    return { ok: true, message: `Cleared ${describeElement(target)}.` };
  }

  if (isContentEditableElement(target)) {
    setContentEditableText(target, '', true);
    return { ok: true, message: `Cleared ${describeElement(target)}.` };
  }

  return {
    ok: false,
    message: `Element ${describeElement(target)} is not clearable.`,
  };
}

async function handleSelect(action: ActionRequest): Promise<ActionResult> {
  const target = resolveTarget(action);
  if (!target) {
    return {
      ok: false,
      message: `Select element not found (id=${action.id ?? 'none'}, selector=${action.selector ?? 'none'}).`,
    };
  }

  const desired = (action.value ?? action.text ?? '').trim();
  if (!desired) {
    return { ok: false, message: 'No option value or text provided for select action.' };
  }

  if (target.tagName.toUpperCase() !== 'SELECT') {
    return {
      ok: false,
      message: `Element ${describeElement(target)} is not a <select> element.`,
    };
  }

  if (isDisabled(target)) {
    return {
      ok: false,
      message: `Cannot select option in disabled ${describeElement(target)}.`,
    };
  }

  const select = target as HTMLSelectElement;
  const options = Array.from(select.options);
  const desiredLower = desired.toLowerCase();

  const match =
    options.find((opt) => opt.value === desired) ??
    options.find((opt) => opt.value.toLowerCase() === desiredLower) ??
    options.find((opt) => (opt.text || '').trim().toLowerCase() === desiredLower) ??
    options.find((opt) => (opt.text || '').trim().toLowerCase().includes(desiredLower));

  if (!match) {
    const available = options
      .slice(0, 10)
      .map((o) => `${o.text || o.value}`)
      .join(', ');
    return {
      ok: false,
      message: `Option "${desired}" not found in ${describeElement(target)}. Available: ${available || 'none'}.`,
    };
  }

  try {
    select.focus({ preventScroll: true });
  } catch {
    // Ignore focus errors
  }
  setNativeValue(select, match.value);
  match.selected = true;
  dispatchInputEvents(select, 'insertReplacementText', match.value, true);

  return {
    ok: true,
    message: `Selected "${(match.text || match.value).trim()}" in ${describeElement(target)}.`,
    value: match.value,
  };
}

async function handleScroll(action: ActionRequest): Promise<ActionResult> {
  const direction = action.direction ?? 'down';
  const defaultAmount =
    direction === 'left' || direction === 'right'
      ? Math.round((window.innerWidth || 1280) * 0.75)
      : Math.round((window.innerHeight || 720) * 0.75);
  const amount = typeof action.amount === 'number' && action.amount > 0 ? action.amount : defaultAmount;

  let dx = 0;
  let dy = 0;
  if (direction === 'down') dy = amount;
  else if (direction === 'up') dy = -amount;
  else if (direction === 'right') dx = amount;
  else if (direction === 'left') dx = -amount;

  const explicitTarget = resolveTarget(action);
  const container = explicitTarget
    ? findNearestScrollable(explicitTarget)
    : null;

  if (container) {
    const beforeTop = container.scrollTop;
    const beforeLeft = container.scrollLeft;
    container.scrollBy({ left: dx, top: dy, behavior: 'auto' });
    await nextFrame(40);
    return {
      ok: true,
      message: `Scrolled container ${direction} by ${amount}px (pos: ${Math.round(beforeLeft)},${Math.round(beforeTop)} -> ${Math.round(container.scrollLeft)},${Math.round(container.scrollTop)}).`,
    };
  }

  const beforeX = window.scrollX;
  const beforeY = window.scrollY;
  window.scrollBy({ left: dx, top: dy, behavior: 'auto' });
  await nextFrame(40);

  if (window.scrollX === beforeX && window.scrollY === beforeY) {
    const fallbackContainer = findLargestScrollableContainer();
    if (fallbackContainer) {
      const fBeforeTop = fallbackContainer.scrollTop;
      const fBeforeLeft = fallbackContainer.scrollLeft;
      fallbackContainer.scrollBy({ left: dx, top: dy, behavior: 'auto' });
      await nextFrame(40);
      return {
        ok: true,
        message: `Scrolled ${direction} by ${amount}px inside scrollable region (pos: ${Math.round(fBeforeLeft)},${Math.round(fBeforeTop)} -> ${Math.round(fallbackContainer.scrollLeft)},${Math.round(fallbackContainer.scrollTop)}).`,
      };
    }
  }

  return {
    ok: true,
    message: `Scrolled ${direction} by ${amount}px (scrollY: ${Math.round(beforeY)} -> ${Math.round(window.scrollY)}).`,
  };
}

async function handlePressKey(action: ActionRequest): Promise<ActionResult> {
  const key = action.key?.trim();
  if (!key) {
    return { ok: false, message: 'No key specified for press_key action.' };
  }

  const target =
    (typeof action.id === 'number' || action.selector ? resolveTarget(action) : null) ??
    getDeepActiveElement() ??
    document.body ??
    document.documentElement;

  const notCancelled = dispatchKeyPress(target, key);
  const spec = parseKeySpec(key);

  if (notCancelled && spec.key === 'Enter' && !spec.ctrlKey && !spec.metaKey && !spec.altKey) {
    const tag = target.tagName.toUpperCase();
    if (tag === 'INPUT') {
      trySubmitForm(target);
    } else if (tag === 'BUTTON' || tag === 'A') {
      (target as HTMLElement).click();
    }
  }

  return {
    ok: true,
    message: `Pressed key "${key}" on ${describeElement(target)}.`,
  };
}

async function handleExtractText(action: ActionRequest): Promise<ActionResult> {
  const hasTarget = typeof action.id === 'number' || Boolean(action.selector);
  if (hasTarget) {
    const target = resolveTarget(action);
    if (!target) {
      return {
        ok: false,
        message: `Element not found for extract_text (id=${action.id ?? 'none'}, selector=${action.selector ?? 'none'}).`,
      };
    }
    const text = extractReadableText(target, 12000);
    return {
      ok: true,
      message: `Extracted ${text.length} characters from ${describeElement(target)}.`,
      value: text,
      url: window.location.href,
      title: document.title,
    };
  }

  const text = extractReadableText(document, 12000);
  return {
    ok: true,
    message: `Extracted ${text.length} characters from page.`,
    value: text,
    url: window.location.href,
    title: document.title,
  };
}

async function handleWait(action: ActionRequest): Promise<ActionResult> {
  const maxMs = Math.min(Math.max(action.ms ?? (action.selector ? 5000 : 1000), 0), 30000);

  if (action.selector) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const el = resolveElement(undefined, action.selector);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return {
            ok: true,
            message: `Element "${action.selector}" appeared after ${Date.now() - start}ms.`,
          };
        }
      }
      await sleep(100);
    }
    return {
      ok: false,
      message: `Timed out after ${maxMs}ms waiting for selector "${action.selector}".`,
    };
  }

  await sleep(maxMs);
  return {
    ok: true,
    message: `Waited ${maxMs}ms.`,
  };
}

export async function executeAction(action: ActionRequest): Promise<ActionResult> {
  try {
    switch (action.tool) {
      case 'click':
        return await handlePointerAction(action, 'click');
      case 'double_click':
        return await handlePointerAction(action, 'double_click');
      case 'hover':
        return await handlePointerAction(action, 'hover');
      case 'type':
        return await handleType(action);
      case 'clear':
        return await handleClear(action);
      case 'select':
        return await handleSelect(action);
      case 'scroll':
        return await handleScroll(action);
      case 'press_key':
        return await handlePressKey(action);
      case 'extract_text':
        return await handleExtractText(action);
      case 'wait':
        return await handleWait(action);
      default:
        return {
          ok: false,
          message: `Action "${action.tool}" is not handled by the content script.`,
        };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `Action "${action.tool}" failed: ${message}`,
    };
  }
}
