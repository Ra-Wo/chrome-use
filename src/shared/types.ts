export type BridgeToolName =
  | 'status'
  | 'list_tabs'
  | 'active_tab'
  | 'new_tab'
  | 'switch_tab'
  | 'close_tab'
  | 'navigate'
  | 'go_back'
  | 'go_forward'
  | 'reload'
  | 'observe'
  | 'screenshot'
  | 'click'
  | 'double_click'
  | 'hover'
  | 'type'
  | 'clear'
  | 'select'
  | 'scroll'
  | 'press_key'
  | 'extract_text'
  | 'wait'
  | 'upload_file'
  | 'download'
  | 'list_downloads';

export type BridgeConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export interface ExtensionSettings {
  port: number;
  authToken: string;
  autoConnect: boolean;
  useCdp: boolean;
  defaultIncludeMarks: boolean;
  confirmSensitiveActions: boolean;
  allowedDomains: string[];
  blockedDomains: string[];
  theme: 'dark' | 'light' | 'system';
}

export interface InteractiveElementInfo {
  id: number;
  tag: string;
  role: string;
  text: string;
  name?: string;
  placeholder?: string;
  value?: string;
  href?: string;
  type?: string;
  disabled?: boolean;
  checked?: boolean;
  rect: { x: number; y: number; width: number; height: number };
  selector: string;
}

export interface PageSnapshot {
  url: string;
  title: string;
  viewport: {
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    scrollHeight: number;
  };
  elements: InteractiveElementInfo[];
  outline: string;
  pageText: string;
  timestamp: number;
}

export type AgentToolName =
  | 'observe_page'
  | 'click'
  | 'double_click'
  | 'type'
  | 'clear'
  | 'select'
  | 'hover'
  | 'scroll'
  | 'press_key'
  | 'navigate'
  | 'go_back'
  | 'go_forward'
  | 'wait'
  | 'extract_text'
  | 'new_tab'
  | 'switch_tab'
  | 'close_tab'
  | 'list_tabs'
  | 'ask_user'
  | 'done';

export interface ActionRequest {
  tool: AgentToolName;
  id?: number;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  direction?: 'up' | 'down' | 'left' | 'right';
  amount?: number;
  url?: string;
  value?: string;
  ms?: number;
  pressEnter?: boolean;
  clearFirst?: boolean;
  selector?: string;
}

export interface ActionResult {
  ok: boolean;
  message: string;
  url?: string;
  title?: string;
  value?: string;
  data?: unknown;
}

export type RiskLevel = 'low' | 'medium' | 'high';

export interface SafetyDecision {
  allowed: boolean;
  risk: RiskLevel;
  requiresConfirmation: boolean;
  reason?: string;
}

export interface ConfirmationRequest {
  requestId: string;
  stepId: string;
  tool: AgentToolName | BridgeToolName;
  summary: string;
  risk: RiskLevel;
  reason: string;
  details?: Record<string, unknown>;
}

export interface ActiveTabInfo {
  id: number;
  url: string;
  title: string;
}

export interface TargetInspectInfo {
  tag: string;
  role: string;
  text: string;
  name?: string;
  placeholder?: string;
  type?: string;
  autocomplete?: string;
  href?: string;
  selector?: string;
}

export type ActionLogStatus =
  | 'running'
  | 'ok'
  | 'error'
  | 'waiting_confirmation'
  | 'needs_confirmation'
  | 'denied'
  | 'cancelled';

export interface ActionLogEntry {
  id: string;
  tool: BridgeToolName;
  args: Record<string, unknown>;
  summary: string;
  status: ActionLogStatus;
  result?: string;
  error?: string;
  screenshotDataUrl?: string;
  risk?: RiskLevel;
  durationMs?: number;
  tabId?: number;
  url?: string;
  timestamp: number;
}

export interface BridgeStateSnapshot {
  connectionStatus: BridgeConnectionStatus;
  endpoint: string;
  lastError?: string;
  activeTab?: ActiveTabInfo;
  activeCommandId?: string;
  logs: ActionLogEntry[];
  pendingConfirmation?: ConfirmationRequest;
  connectedAt?: number;
  serverPath?: string;
}
