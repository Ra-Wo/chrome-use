import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function loadTsModule(relPath) {
  const result = await build({
    entryPoints: [path.join(rootDir, relPath)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    packages: 'external',
    write: false,
  });
  const wsUrl = import.meta.resolve('ws');
  const code = result.outputFiles[0].text.replace(
    /from\s+["']ws["']/g,
    `from ${JSON.stringify(wsUrl)}`
  );
  const encoded = Buffer.from(code, 'utf8').toString('base64');
  return import(`data:text/javascript;base64,${encoded}`);
}

const { ChromeBridgeServer, timingSafeTokenEqual, WS_CLOSE_AUTH_FAILED } =
  await loadTsModule('src/mcp-server/bridgeServer.ts');

const servers = [];
const sockets = [];

async function startServer(options = {}) {
  const server = new ChromeBridgeServer({
    host: '127.0.0.1',
    port: 0,
    heartbeatIntervalMs: 0,
    ...options,
  });
  await server.start();
  servers.push(server);
  return server;
}

function openClient(url, headers = {}) {
  const ws = new WebSocket(url, { headers });
  sockets.push(ws);
  return ws;
}

function waitForEvent(emitter, event) {
  return new Promise((resolve) => emitter.once(event, (...args) => resolve(args)));
}

function waitForJsonMessage(ws) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => {
      ws.off('error', onError);
      resolve(JSON.parse(data.toString('utf8')));
    };
    const onError = (err) => {
      ws.off('message', onMessage);
      reject(err);
    };
    ws.once('message', onMessage);
    ws.once('error', onError);
  });
}

function waitForUpgradeError(ws) {
  return new Promise((resolve) => {
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      resolve(res.statusCode);
    });
    ws.once('error', () => resolve(null));
  });
}

afterEach(async () => {
  while (sockets.length > 0) {
    const ws = sockets.pop();
    try {
      ws.terminate();
    } catch {
      // ignore
    }
  }
  while (servers.length > 0) {
    const s = servers.pop();
    await s.stop();
  }
});

describe('timingSafeTokenEqual', () => {
  it('compares matching and non-matching tokens safely across different lengths', () => {
    assert.equal(timingSafeTokenEqual('secret-abc', 'secret-abc'), true);
    assert.equal(timingSafeTokenEqual('secret-abc', 'secret-xyz'), false);
    assert.equal(timingSafeTokenEqual('short', 'much-longer-token'), false);
    assert.equal(timingSafeTokenEqual('a', ''), false);
  });
});

describe('ChromeBridgeServer origin & auth validation', () => {
  it('rejects disallowed web Origin headers with HTTP 403', async () => {
    const server = await startServer();
    const ws = openClient(server.getEndpoint(), { origin: 'https://evil.example' });
    const status = await waitForUpgradeError(ws);
    assert.equal(status, 403);
    assert.equal(server.isConnected(), false);
  });

  it('rejects missing Origin when no authToken is configured', async () => {
    const server = await startServer();
    const ws = openClient(server.getEndpoint());
    const status = await waitForUpgradeError(ws);
    assert.equal(status, 403);
    assert.equal(server.isConnected(), false);
  });

  it('accepts chrome-extension:// Origin without authToken and completes hello/auth_ok', async () => {
    const server = await startServer();
    const ws = openClient(server.getEndpoint(), { origin: 'chrome-extension://abcdef123456' });
    await waitForEvent(ws, 'open');

    const replyPromise = waitForJsonMessage(ws);
    ws.send(
      JSON.stringify({
        type: 'hello',
        extensionVersion: '0.2.0',
        capabilities: ['dom', 'vision'],
      })
    );
    const reply = await replyPromise;
    assert.deepEqual(reply, { type: 'auth_ok' });
    assert.equal(server.isConnected(), true);
    const info = server.getConnectionInfo();
    assert.equal(info.extensionVersion, '0.2.0');
    assert.equal(info.origin, 'chrome-extension://abcdef123456');
  });

  it('allows missing Origin when authToken is configured, rejects bad token with auth_error + 4001', async () => {
    const server = await startServer({ authToken: 'super-secret-token' });

    // Mismatched token
    const badWs = openClient(server.getEndpoint());
    await waitForEvent(badWs, 'open');
    const errMsgPromise = waitForJsonMessage(badWs);
    const closePromise = waitForEvent(badWs, 'close');
    badWs.send(
      JSON.stringify({
        type: 'hello',
        extensionVersion: '0.2.0',
        token: 'wrong-token',
        capabilities: [],
      })
    );
    const errMsg = await errMsgPromise;
    const [closeCode] = await closePromise;
    assert.equal(errMsg.type, 'auth_error');
    assert.equal(closeCode, WS_CLOSE_AUTH_FAILED);
    assert.equal(server.isConnected(), false);

    // Matching token
    const goodWs = openClient(server.getEndpoint());
    await waitForEvent(goodWs, 'open');
    const okMsgPromise = waitForJsonMessage(goodWs);
    goodWs.send(
      JSON.stringify({
        type: 'hello',
        extensionVersion: '0.2.0',
        token: 'super-secret-token',
        capabilities: ['cdp'],
      })
    );
    const okMsg = await okMsgPromise;
    assert.deepEqual(okMsg, { type: 'auth_ok' });
    assert.equal(server.isConnected(), true);
  });

  it('includes serverPath in auth_ok when configured and omits it when unset', async () => {
    const withPath = await startServer({
      serverPath: '  C:/Users/demo/chrome-use/dist/mcp-server.js  ',
    });
    const ws1 = openClient(withPath.getEndpoint(), { origin: 'chrome-extension://abcdef123456' });
    await waitForEvent(ws1, 'open');
    const p1 = waitForJsonMessage(ws1);
    ws1.send(JSON.stringify({ type: 'hello', extensionVersion: '0.2.0', capabilities: [] }));
    const reply1 = await p1;
    assert.deepEqual(reply1, {
      type: 'auth_ok',
      serverPath: 'C:/Users/demo/chrome-use/dist/mcp-server.js',
    });

    const withoutPath = await startServer();
    const ws2 = openClient(withoutPath.getEndpoint(), { origin: 'chrome-extension://abcdef123456' });
    await waitForEvent(ws2, 'open');
    const p2 = waitForJsonMessage(ws2);
    ws2.send(JSON.stringify({ type: 'hello', extensionVersion: '0.2.0', capabilities: [] }));
    const reply2 = await p2;
    assert.deepEqual(reply2, { type: 'auth_ok' });
    assert.equal('serverPath' in reply2, false);
  });
});

describe('ChromeBridgeServer callTool lifecycle', () => {
  it('returns friendly error when extension is not connected', async () => {
    const server = await startServer();
    const res = await server.callTool('list_tabs');
    assert.equal(res.ok, false);
    assert.match(res.error, /not connected/i);
    assert.ok(res.error.includes(server.getEndpoint()));
  });

  it('round-trips tool_call -> tool_result including base64 image payload', async () => {
    const server = await startServer();
    const ws = openClient(server.getEndpoint(), { origin: 'chrome-extension://abcdef' });
    await waitForEvent(ws, 'open');
    const authPromise = waitForJsonMessage(ws);
    ws.send(JSON.stringify({ type: 'hello', extensionVersion: '0.2.0', capabilities: ['vision'] }));
    await authPromise;

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'tool_call') {
        assert.equal(msg.tool, 'screenshot');
        assert.deepEqual(msg.args, { showMarks: true });
        ws.send(
          JSON.stringify({
            type: 'tool_result',
            id: msg.id,
            ok: true,
            result: { tabId: 7, url: 'https://example.com' },
            image: { data: 'iVBORw0KGgo=', mimeType: 'image/png' },
          })
        );
      }
    });

    const res = await server.callTool('screenshot', { showMarks: true }, 5000);
    assert.equal(res.ok, true);
    assert.deepEqual(res.result, { tabId: 7, url: 'https://example.com' });
    assert.deepEqual(res.image, { data: 'iVBORw0KGgo=', mimeType: 'image/png' });
  });

  it('rejects pending tool_call on timeout and sends cancel message', async () => {
    const server = await startServer();
    const ws = openClient(server.getEndpoint(), { origin: 'chrome-extension://abcdef' });
    await waitForEvent(ws, 'open');
    const authPromise = waitForJsonMessage(ws);
    ws.send(JSON.stringify({ type: 'hello', extensionVersion: '0.2.0', capabilities: [] }));
    await authPromise;

    const received = [];
    ws.on('message', (raw) => received.push(JSON.parse(raw.toString('utf8'))));

    await assert.rejects(() => server.callTool('wait', { ms: 5000 }, 120), /Timed out/i);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(received[0].type, 'tool_call');
    assert.equal(received[1].type, 'cancel');
    assert.equal(received[1].id, received[0].id);
  });

  it('rejects pending tool_call when extension disconnects mid-flight', async () => {
    const server = await startServer();
    const ws = openClient(server.getEndpoint(), { origin: 'chrome-extension://abcdef' });
    await waitForEvent(ws, 'open');
    const authPromise = waitForJsonMessage(ws);
    ws.send(JSON.stringify({ type: 'hello', extensionVersion: '0.2.0', capabilities: [] }));
    await authPromise;

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'tool_call') {
        ws.terminate();
      }
    });

    await assert.rejects(() => server.callTool('observe', {}, 5000), /disconnected/i);
    assert.equal(server.isConnected(), false);
  });
});
