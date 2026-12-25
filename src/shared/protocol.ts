import type {
  ActionLogEntry,
  ActionRequest,
  ActiveTabInfo,
  BridgeConnectionStatus,
  BridgeStateSnapshot,
  BridgeToolName,
  ConfirmationRequest,
  ExtensionSettings,
  InteractiveElementInfo,
} from './types';

export const SIDEPANEL_PORT_NAME = 'sidepanel';

export type SidePanelToBgMessage =
  | { type: 'GET_STATE' }
  | { type: 'GET_SETTINGS' }
  | { type: 'SAVE_SETTINGS'; settings: ExtensionSettings }
  | { type: 'UPDATE_SETTING'; patch: Partial<ExtensionSettings> }
  | { type: 'CONNECT_BRIDGE' }
  | { type: 'DISCONNECT_BRIDGE' }
  | { type: 'STOP_CURRENT' }
  | { type: 'CLEAR_LOGS' }
  | { type: 'CONFIRM_RESPONSE'; requestId: string; approved: boolean };

export type BgToSidePanelMessage =
  | { type: 'STATE_SYNC'; state: BridgeStateSnapshot }
  | { type: 'SETTINGS_SYNC'; settings: ExtensionSettings }
  | {
      type: 'CONNECTION_CHANGED';
      status: BridgeConnectionStatus;
      endpoint: string;
      error?: string;
      connectedAt?: number;
      serverPath?: string;
    }
  | { type: 'LOG_ADDED'; entry: ActionLogEntry }
  | { type: 'LOG_UPDATED'; entry: ActionLogEntry }
  | { type: 'LOGS_CLEARED' }
  | { type: 'ACTIVE_TAB_CHANGED'; tab?: ActiveTabInfo }
  | { type: 'CONFIRM_REQUIRED'; request: ConfirmationRequest }
  | { type: 'CONFIRM_CLEARED' }
  | { type: 'TOAST'; level: 'info' | 'success' | 'error'; text: string };

export type BgToContentMessage =
  | { type: 'PING' }
  | { type: 'OBSERVE_PAGE'; maxElements?: number; maxTextChars?: number }
  | { type: 'INSPECT_TARGET'; id?: number; selector?: string }
  | { type: 'EXECUTE_ACTION'; action: ActionRequest }
  | {
      type: 'SHOW_SOM_LABELS';
      elements: Array<Pick<InteractiveElementInfo, 'id' | 'rect'>>;
    }
  | { type: 'HIDE_SOM_LABELS' }
  | { type: 'SET_AGENT_ACTIVE'; active: boolean; statusText?: string }
  | {
      type: 'FLASH_TARGET';
      rect?: { x: number; y: number; width: number; height: number };
      x?: number;
      y?: number;
    };

export type ContentToBgMessage = { type: 'USER_STOP_REQUESTED' };

export type ServerToExtMessage =
  | { type: 'auth_ok'; serverPath?: string }
  | { type: 'auth_error'; message: string }
  | { type: 'ping'; id: string }
  | {
      type: 'tool_call';
      id: string;
      tool: BridgeToolName;
      args: Record<string, unknown>;
    }
  | { type: 'cancel'; id?: string };

export type ExtToServerMessage =
  | {
      type: 'hello';
      extensionVersion: string;
      token?: string;
      capabilities: string[];
    }
  | { type: 'pong'; id: string }
  | {
      type: 'tool_result';
      id: string;
      ok: boolean;
      result?: unknown;
      error?: string;
      image?: { data: string; mimeType: string };
    }
  | {
      type: 'event';
      event: 'disconnected_by_user' | 'tab_changed';
      data?: unknown;
    };
