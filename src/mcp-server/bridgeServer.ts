import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT } from '../shared/constants';
import type { ExtToServerMessage, ServerToExtMessage } from '../shared/protocol';
import type { BridgeToolName } from '../shared/types';

const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;
const DEFAULT_TOOL_TIMEOUT_MS = 60_000;
const HELLO_TIMEOUT_MS = 5_000;

export const WS_CLOSE_NORMAL = 1000;
export const WS_CLOSE_AUTH_FAILED = 4001;
export const WS_CLOSE_PROTOCOL_ERROR = 4002;

export interface BridgeImagePayload {
  data: string;
  mimeType: string;
}

export interface BridgeCallResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  image?: BridgeImagePayload;
}

export interface BridgeConnectionInfo {
  connected: boolean;
  authenticated: boolean;
  host: string;
  port: number;
  endpoint: string;
  extensionVersion?: string;
  capabilities?: string[];
  connectedAt?: number;
  origin?: string;
}

export interface ChromeBridgeServerOptions {
  host?: string;
  port?: number;
  authToken?: string;
  serverPath?: string;
  heartbeatIntervalMs?: number;
  defaultTimeoutMs?: number;
  helloTimeoutMs?: number;
  onTabChanged?: (data: unknown) => void;
}

interface PendingCall {
  id: string;
  tool: BridgeToolName;
  resolve: (result: BridgeCallResult) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function timingSafeTokenEqual(expected: string, actual: string): boolean {
  const expectedDigest = sha256Digest(expected);
  const actualDigest = sha256Digest(actual);
  return timingSafeEqual(expectedDigest, actualDigest);
}

function isAllowedExtensionOrigin(origin: string): boolean {
  return origin.startsWith('chrome-extension://');
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export class ChromeBridgeServer {
  private readonly host: string;
  private configuredPort: number;
  private boundPort: number;
  private readonly authToken: string | undefined;
  private readonly serverPath: string | undefined;
  private readonly heartbeatIntervalMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly helloTimeoutMs: number;
  private readonly onTabChanged?: (data: unknown) => void;

  private wss: WebSocketServer | null = null;
  private activeSocket: WebSocket | null = null;
  private authenticated = false;
  private activeOrigin: string | undefined;
  private extensionVersion: string | undefined;
  private capabilities: string[] | undefined;
  private connectedAt: number | undefined;

  private readonly pendingSockets = new Set<WebSocket>();
  private readonly pendingCalls = new Map<string, PendingCall>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private startPromise: Promise<void> | null = null;
  private stopping = false;

  constructor(options: ChromeBridgeServerOptions = {}) {
    this.host = options.host ?? DEFAULT_BRIDGE_HOST;
    this.configuredPort = options.port ?? DEFAULT_BRIDGE_PORT;
    this.boundPort = this.configuredPort;
    const rawToken = options.authToken?.trim();
    this.authToken = rawToken ? rawToken : undefined;
    const rawServerPath = options.serverPath?.trim();
    this.serverPath = rawServerPath ? rawServerPath : undefined;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    this.helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
    this.onTabChanged = options.onTabChanged;
  }

  getPort(): number {
    return this.boundPort;
  }

  getEndpoint(): string {
    return `ws://${this.host}:${this.boundPort}`;
  }

  isConnected(): boolean {
    return (
      this.activeSocket !== null &&
      this.activeSocket.readyState === WebSocket.OPEN &&
      this.authenticated
    );
  }

  getConnectionInfo(): BridgeConnectionInfo {
    const connected = this.isConnected();
    return {
      connected,
      authenticated: connected,
      host: this.host,
      port: this.boundPort,
      endpoint: this.getEndpoint(),
      extensionVersion: connected ? this.extensionVersion : undefined,
      capabilities: connected ? this.capabilities : undefined,
      connectedAt: connected ? this.connectedAt : undefined,
      origin: connected ? this.activeOrigin : undefined,
    };
  }

  async start(): Promise<void> {
    if (this.wss) {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.stopping = false;
    this.startPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const wss = new WebSocketServer({
        host: this.host,
        port: this.configuredPort,
        maxPayload: MAX_PAYLOAD_BYTES,
        verifyClient: (info, callback) => {
          this.verifyUpgrade(info.req, callback);
        },
      });

      const onStartupError = (err: NodeJS.ErrnoException): void => {
        if (err.code === 'EADDRINUSE') {
          console.error(
            `[chrome-use] WebSocket bridge port ${this.configuredPort} on ${this.host} is already in use. Close the existing process or pass --port / CHROME_USE_PORT.`,
          );
        } else {
          console.error(
            `[chrome-use] WebSocket bridge failed to start: ${err.message}`,
          );
        }
        if (!settled) {
          settled = true;
          this.wss = null;
          this.startPromise = null;
          try {
            wss.close();
          } catch {
            // ignore close errors after failed startup
          }
          reject(err);
        }
      };

      wss.once('error', onStartupError);

      wss.once('listening', () => {
        settled = true;
        wss.removeListener('error', onStartupError);
        const addr = wss.address();
        if (addr && typeof addr === 'object') {
          this.boundPort = addr.port;
        }
        this.wss = wss;
        this.startPromise = null;

        wss.on('error', (err) => {
          console.error(`[chrome-use] WebSocket bridge error: ${err.message}`);
        });

        wss.on('connection', (socket, req) => {
          this.handleConnection(socket, req);
        });

        console.error(
          `[chrome-use] WebSocket bridge listening on ${this.getEndpoint()}${this.authToken ? ' (auth token required)' : ''}`,
        );
        resolve();
      });
    });

    return this.startPromise;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.stopHeartbeat();
    this.rejectAllPending(new Error('Chrome Use bridge server stopped.'));

    for (const socket of this.pendingSockets) {
      try {
        socket.close(WS_CLOSE_NORMAL, 'Server shutting down');
      } catch {
        socket.terminate();
      }
    }
    this.pendingSockets.clear();

    const active = this.activeSocket;
    this.clearActiveState();
    if (active) {
      try {
        active.close(WS_CLOSE_NORMAL, 'Server shutting down');
      } catch {
        active.terminate();
      }
    }

    const wss = this.wss;
    this.wss = null;
    this.startPromise = null;

    if (!wss) {
      return;
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  }

  async callTool(
    tool: BridgeToolName,
    args: Record<string, unknown> = {},
    timeoutMs: number = this.defaultTimeoutMs,
  ): Promise<BridgeCallResult> {
    const socket = this.activeSocket;
    if (!socket || socket.readyState !== WebSocket.OPEN || !this.authenticated) {
      return {
        ok: false,
        error: `Chrome Use extension is not connected. Open Chrome, click the Chrome Use icon, and ensure it is connected to ${this.getEndpoint()}.`,
      };
    }

    const id = randomUUID();
    const message: ServerToExtMessage = {
      type: 'tool_call',
      id,
      tool,
      args,
    };

    return new Promise<BridgeCallResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingCalls.get(id);
        if (!pending) return;
        this.pendingCalls.delete(id);
        if (socket.readyState === WebSocket.OPEN) {
          this.send(socket, { type: 'cancel', id });
        }
        pending.reject(
          new Error(
            `Timed out waiting for Chrome Use extension to complete "${tool}" after ${timeoutMs}ms.`,
          ),
        );
      }, timeoutMs);

      this.pendingCalls.set(id, { id, tool, resolve, reject, timer });

      try {
        this.send(socket, message);
      } catch (err) {
        clearTimeout(timer);
        this.pendingCalls.delete(id);
        reject(
          err instanceof Error
            ? err
            : new Error(`Failed to send "${tool}" to Chrome Use extension.`),
        );
      }
    });
  }

  cancelPending(id?: string): void {
    const socket = this.activeSocket;
    if (socket && socket.readyState === WebSocket.OPEN && this.authenticated) {
      this.send(socket, { type: 'cancel', id });
    }
    if (id) {
      const pending = this.pendingCalls.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingCalls.delete(id);
        pending.reject(new Error(`Tool call "${pending.tool}" was cancelled.`));
      }
      return;
    }
    this.rejectAllPending(new Error('All pending tool calls were cancelled.'));
  }

  private verifyUpgrade(
    req: IncomingMessage,
    callback: (result: boolean, code?: number, message?: string) => void,
  ): void {
    if (this.stopping) {
      callback(false, 503, 'Server shutting down');
      return;
    }

    const originHeader = req.headers.origin;
    const origin =
      typeof originHeader === 'string' && originHeader.length > 0
        ? originHeader
        : undefined;

    if (origin !== undefined) {
      if (!isAllowedExtensionOrigin(origin)) {
        console.error(
          `[chrome-use] Rejected WebSocket connection from disallowed Origin: ${origin}`,
        );
        callback(false, 403, 'Forbidden origin');
        return;
      }
      callback(true);
      return;
    }

    // Missing Origin is permitted only when an authToken is configured
    // (the client must still prove possession of the token in hello).
    if (!this.authToken) {
      console.error(
        '[chrome-use] Rejected WebSocket connection with missing Origin (no auth token configured).',
      );
      callback(false, 403, 'Missing Origin requires auth token');
      return;
    }

    callback(true);
  }

  private handleConnection(socket: WebSocket, req: IncomingMessage): void {
    const originHeader = req.headers.origin;
    const origin =
      typeof originHeader === 'string' && originHeader.length > 0
        ? originHeader
        : undefined;

    this.pendingSockets.add(socket);
    let socketAuthed = false;

    const helloTimer = setTimeout(() => {
      if (!socketAuthed && socket.readyState === WebSocket.OPEN) {
        this.send(socket, {
          type: 'auth_error',
          message: 'Timed out waiting for hello handshake.',
        });
        socket.close(WS_CLOSE_AUTH_FAILED, 'Hello timeout');
      }
    }, this.helloTimeoutMs);

    socket.on('error', (err) => {
      console.error(`[chrome-use] Extension socket error: ${err.message}`);
    });

    socket.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      const parsed = safeJsonParse(text);
      if (!parsed || typeof parsed !== 'object') {
        console.error('[chrome-use] Received invalid JSON from extension.');
        if (!socketAuthed) {
          clearTimeout(helloTimer);
          socket.close(WS_CLOSE_PROTOCOL_ERROR, 'Invalid JSON');
        }
        return;
      }

      const msg = parsed as Partial<ExtToServerMessage>;
      if (!socketAuthed) {
        this.handleHandshakeMessage(socket, msg, origin, () => {
          socketAuthed = true;
          clearTimeout(helloTimer);
        });
        return;
      }

      if (this.activeSocket !== socket) {
        return;
      }

      this.handleAuthenticatedMessage(socket, msg);
    });

    socket.on('close', (code, reason) => {
      clearTimeout(helloTimer);
      this.pendingSockets.delete(socket);
      if (this.activeSocket === socket) {
        const reasonText = reason.toString('utf8');
        console.error(
          `[chrome-use] Extension disconnected (code=${code}${reasonText ? `, reason=${reasonText}` : ''}).`,
        );
        this.stopHeartbeat();
        this.clearActiveState();
        this.rejectAllPending(
          new Error('Chrome Use extension disconnected while executing tool.'),
        );
      }
    });
  }

  private handleHandshakeMessage(
    socket: WebSocket,
    msg: Partial<ExtToServerMessage>,
    origin: string | undefined,
    onSuccess: () => void,
  ): void {
    if (msg.type !== 'hello') {
      this.send(socket, {
        type: 'auth_error',
        message: 'Expected hello handshake message first.',
      });
      socket.close(WS_CLOSE_AUTH_FAILED, 'Expected hello');
      return;
    }

    if (this.authToken) {
      const provided = typeof msg.token === 'string' ? msg.token : '';
      if (!provided || !timingSafeTokenEqual(this.authToken, provided)) {
        console.error(
          '[chrome-use] Rejected extension hello due to invalid auth token.',
        );
        this.send(socket, {
          type: 'auth_error',
          message: 'Invalid or missing auth token.',
        });
        socket.close(WS_CLOSE_AUTH_FAILED, 'Invalid auth token');
        return;
      }
    }

    onSuccess();
    this.pendingSockets.delete(socket);

    const previous = this.activeSocket;
    if (previous && previous !== socket) {
      console.error(
        '[chrome-use] Closing previous extension connection in favor of new authenticated connection.',
      );
      this.stopHeartbeat();
      this.clearActiveState();
      this.rejectAllPending(
        new Error(
          'Chrome Use extension connection was replaced by a newer session.',
        ),
      );
      try {
        previous.close(WS_CLOSE_NORMAL, 'Replaced by new connection');
      } catch {
        previous.terminate();
      }
    }

    this.activeSocket = socket;
    this.authenticated = true;
    this.activeOrigin = origin;
    this.extensionVersion =
      typeof msg.extensionVersion === 'string'
        ? msg.extensionVersion
        : undefined;
    this.capabilities = Array.isArray(msg.capabilities)
      ? msg.capabilities.filter((item): item is string => typeof item === 'string')
      : [];
    this.connectedAt = Date.now();

    this.send(
      socket,
      this.serverPath
        ? { type: 'auth_ok', serverPath: this.serverPath }
        : { type: 'auth_ok' },
    );
    this.startHeartbeat(socket);

    console.error(
      `[chrome-use] Extension connected${this.extensionVersion ? ` (v${this.extensionVersion})` : ''}.`,
    );
  }

  private handleAuthenticatedMessage(
    socket: WebSocket,
    msg: Partial<ExtToServerMessage>,
  ): void {
    switch (msg.type) {
      case 'pong':
        return;

      case 'tool_result': {
        if (typeof msg.id !== 'string') {
          console.error('[chrome-use] Received tool_result without valid id.');
          return;
        }
        const pending = this.pendingCalls.get(msg.id);
        if (!pending) {
          return;
        }
        clearTimeout(pending.timer);
        this.pendingCalls.delete(msg.id);

        const image =
          msg.image &&
          typeof msg.image === 'object' &&
          typeof msg.image.data === 'string' &&
          typeof msg.image.mimeType === 'string'
            ? { data: msg.image.data, mimeType: msg.image.mimeType }
            : undefined;

        pending.resolve({
          ok: Boolean(msg.ok),
          result: msg.result,
          error: typeof msg.error === 'string' ? msg.error : undefined,
          image,
        });
        return;
      }

      case 'event': {
        if (msg.event === 'disconnected_by_user') {
          console.error('[chrome-use] Extension disconnected by user.');
          this.rejectAllPending(
            new Error('Action cancelled: user disconnected Chrome Use.'),
          );
          try {
            socket.close(WS_CLOSE_NORMAL, 'Disconnected by user');
          } catch {
            socket.terminate();
          }
          return;
        }
        if (msg.event === 'tab_changed') {
          this.onTabChanged?.(msg.data);
          return;
        }
        return;
      }

      default:
        return;
    }
  }

  private startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat();
    if (this.heartbeatIntervalMs <= 0) {
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      if (this.activeSocket !== socket || socket.readyState !== WebSocket.OPEN) {
        this.stopHeartbeat();
        return;
      }
      try {
        this.send(socket, { type: 'ping', id: randomUUID() });
      } catch {
        this.stopHeartbeat();
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearActiveState(): void {
    this.activeSocket = null;
    this.authenticated = false;
    this.activeOrigin = undefined;
    this.extensionVersion = undefined;
    this.capabilities = undefined;
    this.connectedAt = undefined;
  }

  private rejectAllPending(err: Error): void {
    const entries = Array.from(this.pendingCalls.values());
    this.pendingCalls.clear();
    for (const pending of entries) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
  }

  private send(socket: WebSocket, message: ServerToExtMessage): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}
