import type { ExtensionSettings } from './types';

export const DEFAULT_BRIDGE_HOST = '127.0.0.1';
export const DEFAULT_BRIDGE_PORT = 8765;
export const EXTENSION_VERSION = '0.2.0';

export const STORAGE_KEYS = {
  settings: 'chrome_use_settings',
  logs: 'chrome_use_logs',
  serverPath: 'chrome_use_server_path',
} as const;

export const DEFAULT_SETTINGS: ExtensionSettings = {
  port: DEFAULT_BRIDGE_PORT,
  authToken: '',
  autoConnect: true,
  useCdp: true,
  defaultIncludeMarks: true,
  confirmSensitiveActions: true,
  allowedDomains: [],
  blockedDomains: [],
  theme: 'dark',
};

export const SENSITIVE_ACTION_KEYWORDS: readonly string[] = [
  'pay',
  'payment',
  'purchase',
  'buy',
  'buy now',
  'checkout',
  'check out',
  'place order',
  'submit order',
  'confirm order',
  'complete order',
  'charge',
  'billing',
  'subscribe',
  'unsubscribe',
  'cancel subscription',
  'delete',
  'remove',
  'erase',
  'deactivate',
  'close account',
  'delete account',
  'terminate',
  'destroy',
  'revoke',
  'reset',
  'transfer',
  'wire',
  'withdraw',
  'send',
  'send email',
  'send message',
  'submit',
  'publish',
  'post',
  'approve',
  'authorize',
  'grant access',
  'change password',
  'reset password',
];

export const SENSITIVE_FIELD_TYPES: readonly string[] = ['password'];

export const SENSITIVE_AUTOCOMPLETE_PATTERNS: readonly string[] = [
  'card',
  'cc-',
  'password',
  'current-password',
  'new-password',
  'one-time-code',
  'csc',
  'cvv',
  'cvc',
];
