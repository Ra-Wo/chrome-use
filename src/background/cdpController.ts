const CDP_PROTOCOL_VERSION = '1.3';

interface CdpDomNode {
  nodeId: number;
  nodeName?: string;
  attributes?: string[];
  children?: CdpDomNode[];
  shadowRoots?: CdpDomNode[];
  contentDocument?: CdpDomNode;
}

function getCdpAttr(node: CdpDomNode, name: string): string | undefined {
  const attrs = node.attributes;
  if (!Array.isArray(attrs)) return undefined;
  const target = name.toLowerCase();
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    if (attrs[i]?.toLowerCase() === target) {
      return attrs[i + 1];
    }
  }
  return undefined;
}

function isFileInputNode(node: CdpDomNode): boolean {
  return (
    node.nodeName?.toUpperCase() === 'INPUT' &&
    (getCdpAttr(node, 'type') ?? '').toLowerCase() === 'file'
  );
}

function findMatchingFileInputNode(root: CdpDomNode, selector: string): CdpDomNode | null {
  const trimmed = selector.trim();
  const idMatch = trimmed.match(/^#([a-zA-Z0-9_-]+)/);
  const nameMatch = trimmed.match(/\[name=["']?([^"'\]]+)["']?\]/i);
  const wantsSpecific = Boolean(idMatch || nameMatch);

  const stack: CdpDomNode[] = [root];
  let firstFileInput: CdpDomNode | null = null;

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (isFileInputNode(node)) {
      if (!firstFileInput) firstFileInput = node;
      if (idMatch && getCdpAttr(node, 'id') === idMatch[1]) {
        return node;
      }
      if (nameMatch && getCdpAttr(node, 'name') === nameMatch[1]) {
        return node;
      }
      if (!wantsSpecific) {
        return node;
      }
    }

    if (node.contentDocument) stack.push(node.contentDocument);
    if (Array.isArray(node.shadowRoots)) {
      for (const sr of node.shadowRoots) stack.push(sr);
    }
    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push(node.children[i]);
      }
    }
  }

  return wantsSpecific ? null : firstFileInput;
}

interface KeyDescriptor {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
  printable?: boolean;
}

const SPECIAL_KEYS: Record<string, KeyDescriptor> = {
  enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', printable: true },
  tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  end: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ', printable: true },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ', printable: true },
};

function resolveKeyDescriptor(rawKey: string): KeyDescriptor {
  const lower = rawKey.toLowerCase();
  if (SPECIAL_KEYS[lower]) {
    return SPECIAL_KEYS[lower];
  }
  if (rawKey.length === 1) {
    const upper = rawKey.toUpperCase();
    const charCode = upper.charCodeAt(0);
    const isLetter = /^[A-Z]$/.test(upper);
    const isDigit = /^[0-9]$/.test(rawKey);
    return {
      key: rawKey,
      code: isLetter ? `Key${upper}` : isDigit ? `Digit${rawKey}` : '',
      windowsVirtualKeyCode: isLetter || isDigit ? charCode : 0,
      text: rawKey,
      printable: true,
    };
  }
  return {
    key: rawKey,
    code: rawKey,
    windowsVirtualKeyCode: 0,
  };
}

function isAttachableUrl(url: string | undefined): boolean {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

export class CdpController {
  private readonly attachedTabs = new Set<number>();
  private listenerRegistered = false;

  private ensureDetachListener(): void {
    if (this.listenerRegistered) return;
    if (typeof chrome === 'undefined' || !chrome.debugger?.onDetach) return;
    chrome.debugger.onDetach.addListener((source) => {
      if (typeof source.tabId === 'number') {
        this.attachedTabs.delete(source.tabId);
      }
    });
    this.listenerRegistered = true;
  }

  async attach(tabId: number): Promise<boolean> {
    this.ensureDetachListener();
    if (this.attachedTabs.has(tabId)) {
      return true;
    }

    try {
      const tab = await chrome.tabs.get(tabId);
      if (!isAttachableUrl(tab.url)) {
        return false;
      }
    } catch {
      return false;
    }

    try {
      await chrome.debugger.attach({ tabId }, CDP_PROTOCOL_VERSION);
      this.attachedTabs.add(tabId);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('Another debugger is already attached')) {
        return false;
      }
      return false;
    }
  }

  async detach(tabId: number): Promise<void> {
    if (!this.attachedTabs.has(tabId)) {
      return;
    }
    this.attachedTabs.delete(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Tab may already be closed or detached by the browser.
    }
  }

  async detachAll(): Promise<void> {
    const ids = Array.from(this.attachedTabs);
    await Promise.all(ids.map((id) => this.detach(id)));
  }

  isAttached(tabId: number): boolean {
    return this.attachedTabs.has(tabId);
  }

  async setFileInputFiles(
    tabId: number,
    selector: string,
    files: string[]
  ): Promise<{ ok: boolean; error?: string; fileCount?: number }> {
    const attached = await this.attach(tabId);
    if (!attached) {
      return {
        ok: false,
        error: 'Could not attach Chrome debugger to this tab (restricted page or DevTools is open).',
      };
    }

    try {
      await chrome.debugger.sendCommand({ tabId }, 'DOM.enable', {});
      const doc = (await chrome.debugger.sendCommand({ tabId }, 'DOM.getDocument', {
        depth: -1,
        pierce: true,
      })) as { root?: CdpDomNode } | undefined;

      const root = doc?.root;
      if (!root || typeof root.nodeId !== 'number') {
        return { ok: false, error: 'Could not retrieve document DOM tree via CDP.' };
      }

      let nodeId = 0;
      try {
        const queried = (await chrome.debugger.sendCommand({ tabId }, 'DOM.querySelector', {
          nodeId: root.nodeId,
          selector,
        })) as { nodeId?: number } | undefined;
        if (typeof queried?.nodeId === 'number' && queried.nodeId > 0) {
          nodeId = queried.nodeId;
        }
      } catch {
        // Invalid or shadow-DOM selector; fall back to pierced tree search below.
      }

      if (nodeId <= 0) {
        const matched = findMatchingFileInputNode(root, selector);
        if (matched) {
          nodeId = matched.nodeId;
        }
      }

      if (nodeId <= 0) {
        return {
          ok: false,
          error: `Could not find file input matching "${selector}".`,
        };
      }

      await chrome.debugger.sendCommand({ tabId }, 'DOM.setFileInputFiles', {
        nodeId,
        files,
      });

      return { ok: true, fileCount: files.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `CDP setFileInputFiles failed: ${msg}` };
    }
  }

  private async send(tabId: number, method: string, params: Record<string, unknown>): Promise<boolean> {
    const ok = await this.attach(tabId);
    if (!ok) return false;
    try {
      await chrome.debugger.sendCommand({ tabId }, method, params);
      return true;
    } catch {
      this.attachedTabs.delete(tabId);
      return false;
    }
  }

  async clickAt(tabId: number, x: number, y: number, doubleClick = false): Promise<boolean> {
    const targetX = Math.round(x);
    const targetY = Math.round(y);

    const moved = await this.send(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: targetX,
      y: targetY,
    });
    if (!moved) return false;

    const down1 = await this.send(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: targetX,
      y: targetY,
      button: 'left',
      clickCount: 1,
    });
    const up1 = await this.send(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: targetX,
      y: targetY,
      button: 'left',
      clickCount: 1,
    });
    if (!down1 || !up1) return false;

    if (doubleClick) {
      const down2 = await this.send(tabId, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: targetX,
        y: targetY,
        button: 'left',
        clickCount: 2,
      });
      const up2 = await this.send(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: targetX,
        y: targetY,
        button: 'left',
        clickCount: 2,
      });
      if (!down2 || !up2) return false;
    }

    return true;
  }

  async typeText(tabId: number, text: string, pressEnter = false): Promise<boolean> {
    const inserted = await this.send(tabId, 'Input.insertText', { text });
    if (!inserted) return false;
    if (pressEnter) {
      return this.pressKey(tabId, 'Enter');
    }
    return true;
  }

  async pressKey(tabId: number, key: string): Promise<boolean> {
    const desc = resolveKeyDescriptor(key);
    const downParams: Record<string, unknown> = {
      type: desc.printable ? 'keyDown' : 'rawKeyDown',
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.windowsVirtualKeyCode,
      nativeVirtualKeyCode: desc.windowsVirtualKeyCode,
    };
    if (desc.text) {
      downParams.text = desc.text;
      downParams.unmodifiedText = desc.text;
    }

    const downOk = await this.send(tabId, 'Input.dispatchKeyEvent', downParams);
    if (!downOk) return false;

    return this.send(tabId, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.windowsVirtualKeyCode,
      nativeVirtualKeyCode: desc.windowsVirtualKeyCode,
    });
  }

  async scrollAt(
    tabId: number,
    x: number,
    y: number,
    deltaX: number,
    deltaY: number
  ): Promise<boolean> {
    return this.send(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: Math.round(x),
      y: Math.round(y),
      deltaX: Math.round(deltaX),
      deltaY: Math.round(deltaY),
    });
  }
}
