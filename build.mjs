import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(root, 'dist');
const distIconsDir = join(distDir, 'icons');
const mcpServerPath = resolve(distDir, 'mcp-server.js').replace(/\\/g, '/');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distIconsDir, { recursive: true });

const extensionOptions = {
  bundle: true,
  platform: 'browser',
  target: 'chrome120',
  sourcemap: false,
  minify: false,
  logLevel: 'info',
};

await Promise.all([
  build({
    ...extensionOptions,
    entryPoints: [resolve(root, 'src/background/index.ts')],
    outfile: join(distDir, 'background.js'),
    format: 'esm',
  }),
  build({
    ...extensionOptions,
    entryPoints: [resolve(root, 'src/content/index.ts')],
    outfile: join(distDir, 'content.js'),
    format: 'iife',
  }),
  build({
    ...extensionOptions,
    entryPoints: [resolve(root, 'src/sidepanel/index.ts')],
    outfile: join(distDir, 'sidepanel.js'),
    format: 'esm',
    define: {
      __BUILD_MCP_SERVER_PATH__: JSON.stringify(mcpServerPath),
    },
  }),
  build({
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    packages: 'external',
    sourcemap: false,
    minify: false,
    logLevel: 'info',
    banner: {
      js: '#!/usr/bin/env node',
    },
    entryPoints: [resolve(root, 'src/mcp-server/index.ts')],
    outfile: join(distDir, 'mcp-server.js'),
  }),
]);

cpSync(resolve(root, 'manifest.json'), join(distDir, 'manifest.json'));
cpSync(resolve(root, 'src/sidepanel/index.html'), join(distDir, 'sidepanel.html'));
cpSync(resolve(root, 'src/sidepanel/styles.css'), join(distDir, 'styles.css'));

const iconsSrcDir = resolve(root, 'public/icons');
if (existsSync(iconsSrcDir)) {
  for (const file of readdirSync(iconsSrcDir)) {
    if (file.endsWith('.png')) {
      cpSync(join(iconsSrcDir, file), join(distIconsDir, file));
    }
  }
}

console.log('Build complete -> dist/');
