import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

function readDist(relPath) {
  return fs.readFileSync(path.join(distDir, relPath), 'utf8');
}

function assertPngSignature(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 24, `${filePath} is unexpectedly small (${buf.length} bytes)`);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) {
    assert.equal(buf[i], sig[i], `${filePath} missing valid PNG signature at byte ${i}`);
  }
}

function stripCommentsAndStrings(code) {
  return code.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) => (match.startsWith('//') || match.startsWith('/*') ? ' ' : '""')
  );
}

describe('MV3 manifest & dist build artifacts (v0.2.0 MCP bridge)', () => {
  it('dist/manifest.json exists, is valid MV3 v0.2.0, and includes alarms permission', () => {
    const manifestPath = path.join(distDir, 'manifest.json');
    assert.ok(fs.existsSync(manifestPath), 'dist/manifest.json does not exist');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.equal(manifest.manifest_version, 3);
    assert.equal(typeof manifest.name, 'string');
    assert.ok(manifest.name.length > 0);
    assert.equal(manifest.version, '0.2.0');
    assert.ok(manifest.background?.service_worker, 'missing background.service_worker');
    assert.equal(manifest.background?.type, 'module');
    assert.ok(manifest.side_panel?.default_path, 'missing side_panel.default_path');
    assert.ok(Array.isArray(manifest.permissions));
    for (const perm of ['activeTab', 'tabs', 'scripting', 'sidePanel', 'storage', 'debugger', 'alarms']) {
      assert.ok(manifest.permissions.includes(perm), `missing permission: ${perm}`);
    }
  });

  it('all files referenced by dist/manifest.json exist', () => {
    const manifest = JSON.parse(readDist('manifest.json'));
    const referenced = new Set();

    if (manifest.background?.service_worker) referenced.add(manifest.background.service_worker);
    if (manifest.side_panel?.default_path) referenced.add(manifest.side_panel.default_path);
    if (manifest.icons) {
      for (const p of Object.values(manifest.icons)) referenced.add(p);
    }
    if (manifest.action?.default_icon) {
      if (typeof manifest.action.default_icon === 'string') {
        referenced.add(manifest.action.default_icon);
      } else {
        for (const p of Object.values(manifest.action.default_icon)) referenced.add(p);
      }
    }
    if (Array.isArray(manifest.content_scripts)) {
      for (const cs of manifest.content_scripts) {
        for (const js of cs.js ?? []) referenced.add(js);
        for (const css of cs.css ?? []) referenced.add(css);
      }
    }

    for (const rel of referenced) {
      const fullPath = path.join(distDir, rel);
      assert.ok(fs.existsSync(fullPath), `Missing referenced dist artifact: ${rel}`);
    }
  });

  it('all icon files (16/32/48/128) exist and are valid PNGs', () => {
    for (const size of [16, 32, 48, 128]) {
      const iconPath = path.join(distDir, 'icons', `icon${size}.png`);
      assert.ok(fs.existsSync(iconPath), `Missing icon: dist/icons/icon${size}.png`);
      assertPngSignature(iconPath);
    }
  });

  it('dist/content.js is bundled as an IIFE without top-level import/export', () => {
    const contentJs = readDist('content.js').trim();
    assert.ok(contentJs.length > 0, 'dist/content.js is empty');
    assert.match(
      contentJs,
      /^(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*|["']use strict["'];?\s*)*(\(\(\)|!function|\(function)/,
      'content.js should start with an IIFE'
    );
    assert.doesNotMatch(contentJs, /^\s*export\s+/m, 'content.js must not have top-level export statements');
    assert.doesNotMatch(contentJs, /^\s*import\s+/m, 'content.js must not have top-level import statements');
  });

  it('dist/background.js is valid ESM and does not reference window or document globals', () => {
    const bgJs = readDist('background.js').trim();
    assert.ok(bgJs.length > 0, 'dist/background.js is empty');
    assert.doesNotMatch(bgJs, /\(\(\)\s*=>\s*\{[\s\S]*\}\)\(\);\s*$/, 'background.js should be ESM, not wrapped as an IIFE');
    const codeOnly = stripCommentsAndStrings(bgJs);
    assert.doesNotMatch(codeOnly, /(?<![.\w$])window(?![\w$])/, 'background.js must not reference global window');
    assert.doesNotMatch(codeOnly, /(?<![.\w$])document(?![\w$])/, 'background.js must not reference global document');
  });

  it('dist/mcp-server.js exists, has node shebang, is ESM, and does not write to stdout via console.log', () => {
    const mcpPath = path.join(distDir, 'mcp-server.js');
    assert.ok(fs.existsSync(mcpPath), 'dist/mcp-server.js does not exist');
    const mcpJs = fs.readFileSync(mcpPath, 'utf8');
    assert.ok(mcpJs.length > 0, 'dist/mcp-server.js is empty');
    assert.match(mcpJs, /^#!\/usr\/bin\/env node\r?\n/, 'dist/mcp-server.js must start with #!/usr/bin/env node');
    assert.match(mcpJs, /^\s*import\s+/m, 'dist/mcp-server.js should be ESM with import statements');
    const codeOnly = stripCommentsAndStrings(mcpJs);
    assert.doesNotMatch(
      codeOnly,
      /\bconsole\.log\s*\(/,
      'dist/mcp-server.js must not call console.log (stdout is reserved for MCP JSON-RPC)'
    );
    assert.doesNotMatch(
      codeOnly,
      /\bprocess\.stdout\.write\s*\(/,
      'dist/mcp-server.js must not write directly to process.stdout'
    );
  });

  it('dist/sidepanel.html has no inline <script>, no inline event handlers, and links styles.css & sidepanel.js', () => {
    const html = readDist('sidepanel.html');
    assert.ok(fs.existsSync(path.join(distDir, 'styles.css')), 'dist/styles.css does not exist');
    assert.ok(fs.existsSync(path.join(distDir, 'sidepanel.js')), 'dist/sidepanel.js does not exist');

    assert.match(html, /href=["']\.\/styles\.css["']|href=["']styles\.css["']/, 'sidepanel.html must link styles.css');
    assert.match(
      html,
      /<script[^>]+type=["']module["'][^>]+src=["']\.\/sidepanel\.js["']|<script[^>]+src=["']\.\/sidepanel\.js["'][^>]+type=["']module["']|<script[^>]+type=["']module["'][^>]+src=["']sidepanel\.js["']/,
      'sidepanel.html must load sidepanel.js as module'
    );

    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptTags.length >= 1, 'Expected at least one <script> tag');
    for (const [, attrs, body] of scriptTags) {
      assert.match(attrs, /\bsrc\s*=/i, `Inline <script> without src is forbidden by MV3 CSP: <script ${attrs}>`);
      assert.equal(body.trim(), '', `External <script> must not have inline body: ${body.slice(0, 80)}`);
    }

    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'Inline event handler attributes (onclick= etc.) are forbidden by MV3 CSP');
    assert.doesNotMatch(html, /<style\b[^>]*>[\s\S]*?<\/style>/i, 'Inline <style> blocks should be avoided in favor of styles.css');
  });

  it('dist/sidepanel.js embeds the real forward-slash build path for dist/mcp-server.js', () => {
    const sidepanelJs = readDist('sidepanel.js');
    const expectedPath = path.resolve(distDir, 'mcp-server.js').replace(/\\/g, '/');
    assert.ok(
      sidepanelJs.includes(expectedPath),
      `Expected dist/sidepanel.js to embed "${expectedPath}"`
    );
  });
});
