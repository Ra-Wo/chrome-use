import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { BridgeToolName } from '../shared/types';
import type { BridgeCallResult, ChromeBridgeServer } from './bridgeServer';

const tabIdSchema = z
  .number()
  .int()
  .nonnegative()
  .optional()
  .describe('Target Chrome tab ID. Defaults to the active tab.');

const confirmedSchema = z
  .boolean()
  .optional()
  .describe(
    'Set to true ONLY after the user explicitly approves a sensitive action in chat.',
  );

const CONFIRMATION_HINT =
  ' If this returns requiresConfirmation: true, ask the user in chat before retrying with confirmed: true.';

const targetSchema = {
  id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Element ID from the latest browser_observe output.'),
  selector: z
    .string()
    .min(1)
    .optional()
    .describe('CSS selector targeting an element on the page.'),
  tabId: tabIdSchema,
};

const pointerTargetSchema = {
  ...targetSchema,
  x: z
    .number()
    .finite()
    .optional()
    .describe('Viewport X coordinate in CSS pixels.'),
  y: z
    .number()
    .finite()
    .optional()
    .describe('Viewport Y coordinate in CSS pixels.'),
};

function stripDataUrlPrefix(base64OrDataUrl: string): string {
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(base64OrDataUrl);
  return match ? match[1] : base64OrDataUrl;
}

function compactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function formatObserveResult(data: Record<string, unknown>): string {
  const parts: string[] = [];

  if (typeof data.url === 'string' || typeof data.title === 'string') {
    const title = typeof data.title === 'string' ? data.title : '';
    const url = typeof data.url === 'string' ? data.url : '';
    parts.push(`Page: ${title}${title && url ? ' — ' : ''}${url}`);
  }

  if (data.viewport && typeof data.viewport === 'object') {
    const vp = data.viewport as Record<string, unknown>;
    if (typeof vp.width === 'number' && typeof vp.height === 'number') {
      const scrollY = typeof vp.scrollY === 'number' ? vp.scrollY : 0;
      const scrollHeight =
        typeof vp.scrollHeight === 'number' ? vp.scrollHeight : vp.height;
      parts.push(
        `Viewport: ${vp.width}x${vp.height} (scrollY=${scrollY}/${scrollHeight})`,
      );
    }
  }

  if (typeof data.outline === 'string' && data.outline.trim().length > 0) {
    parts.push(`Interactive Elements:\n${data.outline.trim()}`);
  } else if (Array.isArray(data.elements)) {
    parts.push(`Interactive Elements (${data.elements.length}):\n${JSON.stringify(data.elements, null, 2)}`);
  }

  if (typeof data.pageText === 'string' && data.pageText.trim().length > 0) {
    parts.push(`Page Text:\n${data.pageText.trim()}`);
  }

  if (parts.length === 0) {
    return JSON.stringify(data, null, 2);
  }
  return parts.join('\n\n');
}

function formatBridgeResult(
  tool: BridgeToolName,
  res: BridgeCallResult,
): CallToolResult {
  if (!res.ok) {
    return {
      content: [
        {
          type: 'text',
          text: res.error ?? `Tool "${tool}" failed without an error message.`,
        },
      ],
      isError: true,
    };
  }

  const content: CallToolResult['content'] = [];

  if (typeof res.result === 'string' && res.result.length > 0) {
    content.push({ type: 'text', text: res.result });
  } else if (res.result !== undefined && res.result !== null) {
    if (tool === 'observe' && typeof res.result === 'object' && !Array.isArray(res.result)) {
      content.push({
        type: 'text',
        text: formatObserveResult(res.result as Record<string, unknown>),
      });
    } else {
      content.push({
        type: 'text',
        text: JSON.stringify(res.result, null, 2),
      });
    }
  }

  if (res.image && res.image.data) {
    content.push({
      type: 'image',
      data: stripDataUrlPrefix(res.image.data),
      mimeType: res.image.mimeType || 'image/png',
    });
  }

  if (content.length === 0) {
    content.push({
      type: 'text',
      text: `${tool} completed.`,
    });
  }

  return { content };
}

async function invokeBridgeTool(
  bridge: ChromeBridgeServer,
  tool: BridgeToolName,
  args: Record<string, unknown> = {},
): Promise<CallToolResult> {
  try {
    const res = await bridge.callTool(tool, compactArgs(args));
    return formatBridgeResult(tool, res);
  } catch (err) {
    return {
      content: [
        {
          type: 'text',
          text: err instanceof Error ? err.message : String(err),
        },
      ],
      isError: true,
    };
  }
}

export function registerBrowserTools(
  server: McpServer,
  bridge: ChromeBridgeServer,
): void {
  server.registerTool(
    'browser_status',
    {
      description:
        'Check whether the Chrome Use extension is connected to the local WebSocket bridge and inspect the active tab.',
      inputSchema: {},
    },
    async () => {
      const info = bridge.getConnectionInfo();
      if (!info.connected) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ...info,
                  message: `Chrome Use extension is not connected. Open Chrome, click the Chrome Use icon, and ensure it is connected to ${info.endpoint}.`,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      try {
        const res = await bridge.callTool('status', {}, 10_000);
        if (!res.ok) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { ...info, extensionStatusError: res.error },
                  null,
                  2,
                ),
              },
            ],
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ...info, extension: res.result }, null, 2),
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ...info,
                  extensionStatusError:
                    err instanceof Error ? err.message : String(err),
                },
                null,
                2,
              ),
            },
          ],
        };
      }
    },
  );

  server.registerTool(
    'browser_list_tabs',
    {
      description: 'List all open Chrome tabs with id, title, url, active, and windowId.',
      inputSchema: {},
    },
    async () => invokeBridgeTool(bridge, 'list_tabs'),
  );

  server.registerTool(
    'browser_active_tab',
    {
      description: 'Get details about the currently active Chrome tab.',
      inputSchema: {},
    },
    async () => invokeBridgeTool(bridge, 'active_tab'),
  );

  server.registerTool(
    'browser_new_tab',
    {
      description: 'Open a new Chrome tab, optionally navigating to a URL.',
      inputSchema: {
        url: z
          .string()
          .min(1)
          .optional()
          .describe('URL to open in the new tab (defaults to Chrome new tab page).'),
        active: z
          .boolean()
          .optional()
          .describe('Whether to focus the newly created tab (default true).'),
      },
    },
    async (args) => invokeBridgeTool(bridge, 'new_tab', args),
  );

  server.registerTool(
    'browser_switch_tab',
    {
      description: 'Switch focus to an existing Chrome tab by its tabId.',
      inputSchema: {
        tabId: z.number().int().nonnegative().describe('Target Chrome tab ID.'),
      },
    },
    async (args) => invokeBridgeTool(bridge, 'switch_tab', args),
  );

  server.registerTool(
    'browser_close_tab',
    {
      description: 'Close a Chrome tab by its tabId.',
      inputSchema: {
        tabId: z.number().int().nonnegative().describe('Chrome tab ID to close.'),
      },
    },
    async (args) => invokeBridgeTool(bridge, 'close_tab', args),
  );

  server.registerTool(
    'browser_navigate',
    {
      description:
        'Navigate the active or specified Chrome tab to a URL.' +
        CONFIRMATION_HINT,
      inputSchema: {
        url: z.string().min(1).describe('Destination URL (e.g. https://example.com).'),
        tabId: tabIdSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'navigate', args),
  );

  server.registerTool(
    'browser_go_back',
    {
      description: 'Navigate back in the browser history for the active or specified tab.',
      inputSchema: {
        tabId: tabIdSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'go_back', args),
  );

  server.registerTool(
    'browser_go_forward',
    {
      description: 'Navigate forward in the browser history for the active or specified tab.',
      inputSchema: {
        tabId: tabIdSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'go_forward', args),
  );

  server.registerTool(
    'browser_reload',
    {
      description: 'Reload the active or specified Chrome tab.',
      inputSchema: {
        tabId: tabIdSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'reload', args),
  );

  server.registerTool(
    'browser_observe',
    {
      description:
        'Inspect the current page: returns interactive element outline with numbered IDs, visible page text, viewport metadata, and an optional screenshot.',
      inputSchema: {
        tabId: tabIdSchema,
        maxElements: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe('Maximum number of interactive elements to include.'),
        maxTextChars: z
          .number()
          .int()
          .min(100)
          .max(100_000)
          .optional()
          .describe('Maximum characters of extracted page text.'),
        includeScreenshot: z
          .boolean()
          .optional()
          .describe('Include a PNG screenshot of the visible viewport.'),
        showMarks: z
          .boolean()
          .optional()
          .describe('Draw numbered Set-of-Marks labels on the screenshot when capturing.'),
      },
    },
    async (args) => invokeBridgeTool(bridge, 'observe', args),
  );

  server.registerTool(
    'browser_screenshot',
    {
      description: 'Capture a PNG screenshot of the visible viewport in the active or specified tab.',
      inputSchema: {
        tabId: tabIdSchema,
        showMarks: z
          .boolean()
          .optional()
          .describe('Overlay numbered Set-of-Marks element labels on the screenshot.'),
      },
    },
    async (args) => invokeBridgeTool(bridge, 'screenshot', args),
  );

  server.registerTool(
    'browser_click',
    {
      description:
        'Click an element by ID, CSS selector, or viewport (x, y) coordinates.' +
        CONFIRMATION_HINT,
      inputSchema: {
        ...pointerTargetSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'click', args),
  );

  server.registerTool(
    'browser_double_click',
    {
      description:
        'Double-click an element by ID, CSS selector, or viewport (x, y) coordinates.' +
        CONFIRMATION_HINT,
      inputSchema: {
        ...pointerTargetSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'double_click', args),
  );

  server.registerTool(
    'browser_hover',
    {
      description: 'Hover the pointer over an element by ID, CSS selector, or viewport (x, y) coordinates.',
      inputSchema: pointerTargetSchema,
    },
    async (args) => invokeBridgeTool(bridge, 'hover', args),
  );

  server.registerTool(
    'browser_type',
    {
      description:
        'Type text into an input, textarea, or contenteditable element.' +
        CONFIRMATION_HINT,
      inputSchema: {
        text: z.string().describe('Text to enter into the target element.'),
        ...targetSchema,
        clearFirst: z
          .boolean()
          .optional()
          .describe('Clear existing text before typing.'),
        pressEnter: z
          .boolean()
          .optional()
          .describe('Press Enter after typing.'),
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'type', args),
  );

  server.registerTool(
    'browser_clear',
    {
      description:
        'Clear the value of an input, textarea, or contenteditable element.' +
        CONFIRMATION_HINT,
      inputSchema: {
        ...targetSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'clear', args),
  );

  server.registerTool(
    'browser_select',
    {
      description:
        'Select an option in a <select> dropdown by value or visible label.' +
        CONFIRMATION_HINT,
      inputSchema: {
        value: z.string().describe('Option value or visible text to select.'),
        ...targetSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'select', args),
  );

  server.registerTool(
    'browser_scroll',
    {
      description: 'Scroll the page or a scrollable target element.',
      inputSchema: {
        direction: z
          .enum(['up', 'down', 'left', 'right'])
          .optional()
          .describe('Scroll direction (default "down").'),
        amount: z
          .number()
          .finite()
          .positive()
          .optional()
          .describe('Scroll distance in CSS pixels.'),
        ...targetSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'scroll', args),
  );

  server.registerTool(
    'browser_press_key',
    {
      description:
        'Press a keyboard key (e.g. Enter, Escape, Tab, ArrowDown, Backspace).' +
        CONFIRMATION_HINT,
      inputSchema: {
        key: z.string().min(1).describe('Key name or shortcut (e.g. "Enter", "Escape").'),
        tabId: tabIdSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'press_key', args),
  );

  server.registerTool(
    'browser_extract_text',
    {
      description: 'Extract readable text from an element (by ID or selector) or the whole page.',
      inputSchema: targetSchema,
    },
    async (args) => invokeBridgeTool(bridge, 'extract_text', args),
  );

  server.registerTool(
    'browser_wait',
    {
      description: 'Wait for a duration in milliseconds or until a CSS selector appears on the page.',
      inputSchema: {
        ms: z
          .number()
          .int()
          .min(0)
          .max(60_000)
          .optional()
          .describe('Wait duration in milliseconds (or timeout when selector is given).'),
        selector: z
          .string()
          .min(1)
          .optional()
          .describe('CSS selector to wait for until it exists/is visible.'),
        tabId: tabIdSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'wait', args),
  );

  server.registerTool(
    'browser_upload_file',
    {
      description:
        'Upload one or more local file/image paths into an <input type="file"> element via Chrome DevTools Protocol (CDP).' +
        CONFIRMATION_HINT,
      inputSchema: {
        files: z
          .array(z.string().min(1))
          .min(1)
          .describe('Absolute local file paths to attach to the file input.'),
        ...targetSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'upload_file', args),
  );

  server.registerTool(
    'browser_download',
    {
      description:
        'Download a file or image URL via Chrome downloads manager, optionally waiting for completion and returning saved path and byte counts.' +
        CONFIRMATION_HINT,
      inputSchema: {
        url: z.string().min(1).describe('URL of the file or image to download.'),
        filename: z
          .string()
          .min(1)
          .optional()
          .describe('Optional relative filename inside the Chrome downloads folder.'),
        wait: z
          .boolean()
          .optional()
          .describe('Wait for download completion before returning (default true).'),
        tabId: tabIdSchema,
        confirmed: confirmedSchema,
      },
    },
    async (args) => invokeBridgeTool(bridge, 'download', args),
  );

  server.registerTool(
    'browser_list_downloads',
    {
      description:
        'List recent Chrome downloads with status, filename, MIME type, byte counts, and error details.',
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Maximum number of recent downloads to return.'),
        state: z
          .enum(['in_progress', 'interrupted', 'complete'])
          .optional()
          .describe('Optional filter by download state.'),
      },
    },
    async (args) => invokeBridgeTool(bridge, 'list_downloads', args),
  );
}
