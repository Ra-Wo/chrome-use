# Chrome Use

A lightweight **Model Context Protocol (MCP)** server + **Chrome Manifest V3** extension bridge that lets AI agents (**Antigravity**, **Claude Desktop**, **Cursor**, **ChatGPT / Codex**, and any stdio MCP client) control your real Chrome browser directly—with **no built-in LLM API keys** required in the extension.

## Architecture

```mermaid
flowchart LR
  Agent["MCP Client (Antigravity / Claude Desktop / Cursor / Codex)"] <-->|"stdio JSON-RPC"| Server["dist/mcp-server.js (ChromeBridgeServer)"]
  Server <-->|"WebSocket ws://127.0.0.1:8765"| BG["MV3 Service Worker (McpBridgeController)"]
  BG <-->|"chrome.runtime messages"| CS["Content Script (DOM Snapshot, Actions, SoM Overlay)"]
  BG <-->|"chrome.debugger (optional)"| CDP["Chrome DevTools Protocol"]
  BG <-->|"chrome.runtime Port"| UI["Side Panel (Status, Activity Feed, Confirmations, Settings)"]
```

## Setup & Build

> **Windows PowerShell note:** If PowerShell blocks `npm.ps1`, use `npm.cmd` and `npx.cmd`.

```bash
npm.cmd install
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

The build outputs:
- `dist/` — Unpacked Chrome Manifest V3 extension (`manifest.json`, `background.js`, `content.js`, `sidepanel.js`, `sidepanel.html`, `styles.css`, `icons/*.png`)
- `dist/mcp-server.js` — Executable Node.js MCP stdio server (`#!/usr/bin/env node`)

## Load Unpacked Extension in Chrome

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `dist/` directory.
4. Click the **Chrome Use** toolbar icon to open the Side Panel.
5. By default it auto-connects to `ws://127.0.0.1:8765` (configurable in Settings).

## Connect an MCP Client

Replace `<ABSOLUTE_PATH>` with the full path to this repository (e.g. `c:/Users/you/Desktop/chrome-use/dist/mcp-server.js`).
If you set a custom port or auth token in the extension Settings, pass `CHROME_USE_PORT` and/or `CHROME_USE_TOKEN` in `env`.

### Antigravity / Cursor

Add to your MCP config (`~/.gemini/antigravity/mcp_config.json`, `.cursor/mcp.json`, or global Cursor MCP settings):

```json
{
  "mcpServers": {
    "chrome-use": {
      "command": "node",
      "args": ["<ABSOLUTE_PATH>/dist/mcp-server.js"],
      "env": {
        "CHROME_USE_PORT": "8765"
      }
    }
  }
}
```

### Claude Desktop

Add to `claude_desktop_config.json`:

- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "chrome-use": {
      "command": "node",
      "args": ["<ABSOLUTE_PATH>/dist/mcp-server.js"],
      "env": {
        "CHROME_USE_PORT": "8765",
        "CHROME_USE_TOKEN": "optional-shared-secret"
      }
    }
  }
}
```

### ChatGPT / Codex CLI

In `~/.codex/config.toml`:

```toml
[mcp_servers.chrome-use]
command = "node"
args = ["<ABSOLUTE_PATH>/dist/mcp-server.js"]

[mcp_servers.chrome-use.env]
CHROME_USE_PORT = "8765"
```

### Run Standalone via CLI

```bash
npm.cmd run mcp
# or with options:
node dist/mcp-server.js --port 8765 --token my-secret
```

## Available MCP Tools

- **Session & Tabs:** `browser_status`, `browser_list_tabs`, `browser_active_tab`, `browser_new_tab`, `browser_switch_tab`, `browser_close_tab`
- **Navigation:** `browser_navigate`, `browser_go_back`, `browser_go_forward`, `browser_reload`, `browser_wait`
- **Observation:** `browser_observe` (structured DOM outline + page text + optional Set-of-Marks screenshot), `browser_screenshot`, `browser_extract_text`
- **Interaction:** `browser_click`, `browser_double_click`, `browser_hover`, `browser_type`, `browser_clear`, `browser_select`, `browser_scroll`, `browser_press_key`

## Project Layout

- `src/shared/` — Shared TypeScript types (`types.ts`), Side Panel / Content / WebSocket bridge protocols (`protocol.ts`), and constants (`constants.ts`).
- `src/mcp-server/` — Local MCP stdio server (`index.ts`), WebSocket bridge (`bridgeServer.ts`), and Zod-validated MCP tool definitions (`tools.ts`).
- `src/background/` — MV3 service worker: WebSocket bridge client (`mcpBridge.ts`), tool executor (`toolExecutor.ts`), safety policy (`safety.ts`), optional CDP input (`cdpController.ts`), and storage (`storage.ts`).
- `src/content/` — Content script (IIFE) for DOM + open Shadow DOM snapshots, action execution, and isolated Shadow DOM overlay (active border, floating Stop button, SoM labels, target flash).
- `src/sidepanel/` — Side Panel control UI (connection status/controls, live action log, inline confirmations, quick toggles, settings drawer with MCP config generator).

## Security Notes

- **Loopback-only binding:** The WebSocket bridge binds strictly to `127.0.0.1`.
- **Origin validation:** Connections with a non-`chrome-extension://` `Origin` header are rejected to block malicious websites from hijacking the local bridge.
- **Optional auth token:** Set a shared secret (`CHROME_USE_TOKEN` / `--token` and the extension Settings drawer); verified with constant-time `crypto.timingSafeEqual`.
- **Domain rules:** Configure `allowedDomains` / `blockedDomains` (exact match, `*.wildcard`, or subdomain matching). Dangerous URL schemes (`javascript:`, `data:`, `file:`, `vbscript:`) are blocked.
- **Sensitive-action confirmation:** High-risk clicks (payments, deletes, submits, transfers, sends) and sensitive inputs (password, credit card fields) prompt for **Allow Once / Deny** in the Side Panel when enabled.
- **Secret masking:** Password input values are masked (`••••••`) in DOM snapshots, action logs, summaries, and confirmation details.
- **Emergency Stop:** Cancel any running tool call from the Side Panel **Stop** button or the floating **Stop** pill inside the page overlay.
