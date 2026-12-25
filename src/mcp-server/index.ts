import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT } from '../shared/constants';
import { ChromeBridgeServer } from './bridgeServer';
import { registerBrowserTools } from './tools';

const SERVER_NAME = 'chrome-use';
const SERVER_VERSION = '0.2.0';

interface CliConfig {
  port: number;
  authToken?: string;
}

function printUsage(): void {
  console.error(
    [
      'Usage: chrome-use-mcp [options]',
      '',
      'Options:',
      `  --port <port>     Local WebSocket bridge port on ${DEFAULT_BRIDGE_HOST} (default: ${DEFAULT_BRIDGE_PORT}, env: CHROME_USE_PORT)`,
      '  --token <token>   Optional shared auth token for extension connections (env: CHROME_USE_TOKEN)',
      '  -h, --help        Show this help message',
    ].join('\n'),
  );
}

function parsePort(raw: string, source: string): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1024 || num > 65535) {
    throw new Error(
      `Invalid port "${raw}" from ${source}. Expected an integer between 1024 and 65535.`,
    );
  }
  return num;
}

function parseArgs(argv: string[]): CliConfig {
  let port = process.env.CHROME_USE_PORT
    ? parsePort(process.env.CHROME_USE_PORT, 'CHROME_USE_PORT')
    : DEFAULT_BRIDGE_PORT;
  let authToken = process.env.CHROME_USE_TOKEN?.trim() || undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    }

    if (arg === '--port') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing value for --port.');
      }
      port = parsePort(next, '--port');
      i += 1;
      continue;
    }

    if (arg.startsWith('--port=')) {
      port = parsePort(arg.slice('--port='.length), '--port');
      continue;
    }

    if (arg === '--token') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing value for --token.');
      }
      authToken = next.trim() || undefined;
      i += 1;
      continue;
    }

    if (arg.startsWith('--token=')) {
      authToken = arg.slice('--token='.length).trim() || undefined;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return { port, authToken };
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  const serverPath = fileURLToPath(import.meta.url).replace(/\\/g, '/');

  const bridge = new ChromeBridgeServer({
    host: DEFAULT_BRIDGE_HOST,
    port: config.port,
    authToken: config.authToken,
    serverPath,
  });

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerBrowserTools(server, bridge);

  let shuttingDown = false;
  const shutdown = async (reason: string, exitCode = 0): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.error(`[chrome-use] Shutting down (${reason})...`);
    try {
      await Promise.allSettled([server.close(), bridge.stop()]);
    } finally {
      process.exit(exitCode);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });
  process.stdin.on('end', () => {
    void shutdown('stdin end', 0);
  });
  process.stdin.on('close', () => {
    void shutdown('stdin close', 0);
  });

  await bridge.start();
  console.error(`[chrome-use] MCP server path: ${serverPath}`);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[chrome-use] MCP server v${SERVER_VERSION} ready on stdio.`,
  );
}

main().catch((err) => {
  console.error(
    `[chrome-use] Fatal error: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
