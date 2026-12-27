![Chrome Use — MCP server and browser bridge for AI agents](assets/banner.jpg)

# Chrome Use

A local **Model Context Protocol (MCP)** server and **Chrome Manifest V3** extension bridge that lets any MCP-compatible AI agent (**Antigravity**, **Claude Desktop**, **Cursor**, **ChatGPT / Codex**, etc.) control your real Chrome browser — using your existing tabs and logins, with **no API keys or built-in LLM** inside the extension.

## Highlights

- **25 MCP tools** covering tabs, navigation, DOM observation, screenshots, interaction, file uploads, and downloads.
- **CDP trusted input (on by default):** Uses `chrome.debugger` (`Input.dispatchMouseEvent`, `Input.insertText`, `DOM.setFileInputFiles`) with lazy attach and clean DOM fallback.
- **Visible virtual cursor & monochrome overlay:** Shows where the agent is about to act with a smooth rounded pointer, target ring, neutral status pill, and floating **Stop** button.
- **Tab clarity:** Agent-opened tabs automatically group into a **`Chrome Use`** tab group (`managedByAgent: true` in `browser_list_tabs`), and the actively controlled tab temporarily swaps its favicon to a matching cursor icon (restored on idle/stop).
- **Auto-detected server path:** Build-time default plus live `serverPath` handshake from `dist/mcp-server.js` populates ready-to-copy MCP config snippets inside the Side Panel.
- **Agent-handled confirmations:** Sensitive actions (passwords, credit cards, file uploads, executable downloads, pay/delete/send/confirm buttons) return `requiresConfirmation: true` immediately so the connected agent asks you in chat and retries with `confirmed: true` — no blocking browser popups.
- **No external backend:** All settings and the last 100 activity entries stay in `chrome.storage.local` (screenshots are never persisted; sensitive field values are masked as `••••••`).

## Architecture

```mermaid
flowchart LR
  Agent["MCP Client (Antigravity / Claude Desktop / Cursor / Codex)"] <-->|"stdio JSON-RPC"| Server["dist/mcp-server.js (ChromeBridgeServer)"]
  Server <-->|"WebSocket ws://127.0.0.1:8765"| BG["MV3 Service Worker (McpBridgeController)"]
  BG <-->|"chrome.runtime messages"| CS["Content Script (DOM Snapshot, Actions, Cursor Overlay)"]
  BG <-->|"chrome.debugger (default on)"| CDP["Chrome DevTools Protocol"]
  BG <-->|"chrome.runtime Port"| UI["Side Panel (Status, Activity Feed, Settings)"]
```

## Build

Requires **Node.js 20+** and **Google Chrome** (Chromium-based).

```bash
npm install
npm run typecheck
npm run build
npm test
```

> **Windows PowerShell note:** If execution policy blocks `npm.ps1`, use `npm.cmd` and `npx.cmd`.

Build outputs:
- `dist/` — Unpacked Chrome Manifest V3 extension (`manifest.json`, `background.js`, `content.js`, `sidepanel.js`, `sidepanel.html`, `styles.css`, `icons/*.png`)
- `dist/mcp-server.js` — Executable Node.js MCP stdio server (`#!/usr/bin/env node`)

## Load in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `dist/` folder.
4. Click the **Chrome Use** toolbar icon to open the Side Panel. It auto-connects to `ws://127.0.0.1:8765` and displays the detected MCP config snippet immediately.

## Connect an MCP Client

Use the exact path shown in the Side Panel's **Copy** button (or replace `<ABSOLUTE_PATH>` with your local checkout). Pass `CHROME_USE_PORT` and/or `CHROME_USE_TOKEN` in `env` if you customize them in extension Settings.

### Antigravity / Cursor

Add to `~/.gemini/antigravity/mcp_config.json`, `.cursor/mcp.json`, or your global Cursor MCP settings:

```json
{
  "mcpServers": {
    "chrome-use": {
      "command": "node",
      "args": ["<ABSOLUTE_PATH>/dist/mcp-server.js"]
    }
  }
}
```

### Claude Desktop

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

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.chrome-use]
command = "node"
args = ["<ABSOLUTE_PATH>/dist/mcp-server.js"]

[mcp_servers.chrome-use.env]
CHROME_USE_PORT = "8765"
```

### Standalone CLI

```bash
npm run mcp
# or:
node dist/mcp-server.js --port 8765 --token my-secret
```

## Available MCP Tools (25)

| Category | Tools |
|---|---|
| **Session & Tabs** | `browser_status`, `browser_list_tabs`, `browser_active_tab`, `browser_new_tab`, `browser_switch_tab`, `browser_close_tab` |
| **Navigation** | `browser_navigate`, `browser_go_back`, `browser_go_forward`, `browser_reload`, `browser_wait` |
| **Observation** | `browser_observe` (DOM outline + page text + optional Set-of-Marks PNG), `browser_screenshot`, `browser_extract_text` |
| **Interaction** | `browser_click`, `browser_double_click`, `browser_hover`, `browser_type`, `browser_clear`, `browser_select`, `browser_scroll`, `browser_press_key` |
| **Files** | `browser_upload_file` (CDP `DOM.setFileInputFiles`, supports Shadow DOM & multi-file), `browser_download` (`chrome.downloads`), `browser_list_downloads` |

Tools that can trigger sensitive side effects (`browser_click`, `browser_double_click`, `browser_type`, `browser_clear`, `browser_select`, `browser_press_key`, `browser_navigate`, `browser_upload_file`, `browser_download`) accept an optional `confirmed: boolean` parameter. Pass `confirmed: true` **only** after the user explicitly approves in chat.

## Project Structure

```text
src/
├── shared/       # Shared types, Side Panel / Content / WebSocket protocols, constants
├── mcp-server/   # Node stdio MCP server, localhost WebSocket bridge, Zod tool schemas
├── background/   # MV3 service worker: WS client, tool executor, CDP wrapper, safety, storage
├── content/      # IIFE content script: DOM/Shadow DOM/iframe snapshot, actions, cursor overlay
└── sidepanel/    # Monochrome Side Panel UI: status, activity inspector, settings, config copy
tests/            # Node built-in unit tests (bridge security, safety policy, manifest & CSP)
public/icons/     # Chrome-style monochrome outline cursor icons (16/32/48/128)
```

## Security

- **Loopback-only bridge:** WebSocket binds strictly to `127.0.0.1`.
- **Origin validation:** Rejects non-`chrome-extension://` `Origin` headers with `403` (missing `Origin` rejected unless `authToken` is configured).
- **Optional auth token:** Verified with SHA-256 + `crypto.timingSafeEqual`; generate one directly in Side Panel Settings.
- **Target inspection before acting:** Resolves target attributes by `id`, cached selector, or live `INSPECT_TARGET` across open Shadow DOM and same-origin iframes before running safety checks and masking.
- **Domain & scheme rules:** Supports `allowedDomains` / `blockedDomains` (exact, `*.wildcard`, subdomain matching). Blocks `javascript:`, `data:`, `file:`, and `vbscript:` navigation/downloads.
- **Executable download gating:** Flags script/installer extensions (`.exe`, `.msi`, `.bat`, `.ps1`, `.sh`, `.dmg`, etc.) for agent chat confirmation.
- **Strict MV3 CSP:** Zero `innerHTML`, `eval`, or inline scripts/styles/handlers in the Side Panel; zero `stdout` noise outside MCP JSON-RPC in `dist/mcp-server.js`.
- **Emergency stop:** Cancel active actions from the Side Panel **Stop** button or the in-page **Stop** pill.

## Notes

- **Chrome `chrome://` pages** cannot be observed, screenshotted, or scripted due to browser restrictions.
- **Connection refused in `chrome://extensions` → Errors:** Expected when no MCP server is currently listening on port `8765` while **Auto-connect** is enabled. Toggle **Auto-connect** off in Settings if you prefer manual connects.
- **Lazy CDP attach:** `chrome.debugger` attaches on the first input/upload command per tab (not on `new_tab` or `observe`) so Chrome's debugging banner stays quiet for read-only browsing.
- **Activity history:** Kept in `chrome.storage.local` under `chrome_use_logs`, capped at the last 100 entries. Click **Clear** in the Side Panel to wipe it.
