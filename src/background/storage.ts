import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/constants';
import type { ActionLogEntry, ExtensionSettings } from '../shared/types';

const MAX_PERSISTED_LOGS = 100;
const MAX_PERSISTED_TEXT_CHARS = 4000;

function sanitizeDomainList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

function clampPort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_SETTINGS.port;
  }
  const rounded = Math.round(value);
  if (rounded < 1024 || rounded > 65535) {
    return DEFAULT_SETTINGS.port;
  }
  return rounded;
}

function mergeSettings(raw: Partial<ExtensionSettings> | undefined): ExtensionSettings {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    port: clampPort(source.port),
    authToken: typeof source.authToken === 'string' ? source.authToken.trim() : DEFAULT_SETTINGS.authToken,
    autoConnect:
      typeof source.autoConnect === 'boolean' ? source.autoConnect : DEFAULT_SETTINGS.autoConnect,
    useCdp: typeof source.useCdp === 'boolean' ? source.useCdp : DEFAULT_SETTINGS.useCdp,
    defaultIncludeMarks:
      typeof source.defaultIncludeMarks === 'boolean'
        ? source.defaultIncludeMarks
        : DEFAULT_SETTINGS.defaultIncludeMarks,
    confirmSensitiveActions:
      typeof source.confirmSensitiveActions === 'boolean'
        ? source.confirmSensitiveActions
        : DEFAULT_SETTINGS.confirmSensitiveActions,
    allowedDomains: Array.isArray(source.allowedDomains)
      ? sanitizeDomainList(source.allowedDomains)
      : [...DEFAULT_SETTINGS.allowedDomains],
    blockedDomains: Array.isArray(source.blockedDomains)
      ? sanitizeDomainList(source.blockedDomains)
      : [...DEFAULT_SETTINGS.blockedDomains],
    theme:
      source.theme === 'dark' || source.theme === 'light' || source.theme === 'system'
        ? source.theme
        : DEFAULT_SETTINGS.theme,
  };
}

function truncateString(value: string | undefined, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function sanitizeLogForStorage(entry: ActionLogEntry): ActionLogEntry {
  const { screenshotDataUrl: _omitted, ...rest } = entry;
  return {
    ...rest,
    result: truncateString(rest.result, MAX_PERSISTED_TEXT_CHARS),
    error: truncateString(rest.error, MAX_PERSISTED_TEXT_CHARS),
  };
}

export async function loadSettings(): Promise<ExtensionSettings> {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.settings);
    return mergeSettings(data[STORAGE_KEYS.settings] as Partial<ExtensionSettings> | undefined);
  } catch {
    return mergeSettings(undefined);
  }
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  const clean = mergeSettings(settings);
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: clean });
}

export async function loadLogs(): Promise<ActionLogEntry[]> {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.logs);
    const raw = data[STORAGE_KEYS.logs];
    if (!Array.isArray(raw)) return [];
    return (raw as ActionLogEntry[]).slice(-MAX_PERSISTED_LOGS);
  } catch {
    return [];
  }
}

export async function saveLogs(logs: ActionLogEntry[]): Promise<void> {
  const capped = logs.slice(-MAX_PERSISTED_LOGS).map(sanitizeLogForStorage);
  await chrome.storage.local.set({ [STORAGE_KEYS.logs]: capped });
}

export async function clearLogs(): Promise<void> {
  await chrome.storage.local.remove(STORAGE_KEYS.logs);
}

export async function loadServerPath(): Promise<string | undefined> {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.serverPath);
    const raw = data[STORAGE_KEYS.serverPath];
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

export async function saveServerPath(serverPath: string): Promise<void> {
  const trimmed = typeof serverPath === 'string' ? serverPath.trim() : '';
  if (!trimmed) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.serverPath]: trimmed });
}
