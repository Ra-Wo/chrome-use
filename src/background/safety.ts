import {
  SENSITIVE_ACTION_KEYWORDS,
  SENSITIVE_AUTOCOMPLETE_PATTERNS,
  SENSITIVE_FIELD_TYPES,
} from '../shared/constants';
import type {
  ActionRequest,
  BridgeToolName,
  ExtensionSettings,
  RiskLevel,
  SafetyDecision,
} from '../shared/types';

export interface ActionSafetyContext {
  currentUrl: string;
  elementLabel?: string;
  elementType?: string;
  elementHref?: string;
  elementAutocomplete?: string;
  elementName?: string;
  elementPlaceholder?: string;
  settings: Pick<
    ExtensionSettings,
    'allowedDomains' | 'blockedDomains' | 'confirmSensitiveActions'
  >;
}

export type SafetyActionInput =
  | Pick<ActionRequest, 'tool' | 'url' | 'key' | 'text' | 'id'>
  | { tool: BridgeToolName; url?: string; key?: string; text?: string; id?: number };

const DANGEROUS_SCHEMES = ['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'filesystem:'];

const HIGH_RISK_KEYWORDS = [
  'buy',
  'purchase',
  'pay',
  'payment',
  'checkout',
  'place order',
  'submit order',
  'confirm payment',
  'complete purchase',
  'wire',
  'transfer',
  'delete',
  'remove',
  'destroy',
  'erase',
  'deactivate',
  'close account',
  'delete account',
  'cancel subscription',
  'charge',
  'refund',
  'authorize payment',
];

const MEDIUM_SENSITIVE_KEYWORDS = [
  'send',
  'submit',
  'unsubscribe',
  'publish',
  'post',
  'confirm',
  'approve',
  'revoke',
  'reset password',
  'change password',
];

const EXTRA_SENSITIVE_FIELD_PATTERNS = [
  'cvv',
  'cvc',
  'csc',
  'security code',
  'card number',
  'credit card',
  'debit card',
  'expiration',
  'iban',
  'routing number',
  'account number',
  'ssn',
  'social security',
  'passcode',
  'pin code',
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(text: string, keyword: string): boolean {
  const normalized = keyword.trim().toLowerCase();
  if (!normalized) return false;
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(normalized)}(?:$|[^a-z0-9])`, 'i');
  return pattern.test(text);
}

function findMatchingKeyword(text: string, keywords: readonly string[]): string | undefined {
  if (!text) return undefined;
  const lower = text.toLowerCase();
  for (const kw of keywords) {
    if (matchesKeyword(lower, kw)) {
      return kw;
    }
  }
  return undefined;
}

function normalizePattern(raw: string): string {
  let pattern = raw.trim().toLowerCase();
  if (!pattern) return '';
  if (pattern === '*') return '*';

  if (/^https?:\/\//i.test(pattern)) {
    try {
      pattern = new URL(pattern).hostname.toLowerCase();
    } catch {
      pattern = pattern.replace(/^https?:\/\//i, '').split('/')[0];
    }
  } else {
    pattern = pattern.split('/')[0].split('?')[0].split('#')[0];
  }

  pattern = pattern.replace(/:\d+$/, '').replace(/\.$/, '');
  return pattern;
}

export function isDomainMatched(hostname: string, patterns: string[]): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!host || !Array.isArray(patterns) || patterns.length === 0) {
    return false;
  }

  for (const rawPattern of patterns) {
    const pattern = normalizePattern(rawPattern);
    if (!pattern) continue;

    if (pattern === '*') {
      return true;
    }

    if (pattern.startsWith('*.')) {
      const base = pattern.slice(2);
      if (base.length > 0 && host.endsWith(`.${base}`)) {
        return true;
      }
      continue;
    }

    if (host === pattern || host.endsWith(`.${pattern}`)) {
      return true;
    }
  }

  return false;
}

export function getUrlScheme(url: string): string | null {
  const match = url.trim().match(/^([a-z][a-z0-9+.-]*):/i);
  return match ? `${match[1].toLowerCase()}:` : null;
}

export function isDangerousScheme(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return DANGEROUS_SCHEMES.some((scheme) => lower.startsWith(scheme));
}

function isNewTabOrBlank(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return (
    lower === 'about:blank' ||
    lower === 'chrome://newtab' ||
    lower === 'chrome://newtab/' ||
    lower.startsWith('chrome://new-tab-page')
  );
}

export function evaluateDomainAccess(
  url: string,
  settings: Pick<ExtensionSettings, 'allowedDomains' | 'blockedDomains'>
): SafetyDecision {
  const trimmed = url.trim();
  if (!trimmed) {
    return { allowed: true, risk: 'low', requiresConfirmation: false };
  }

  if (isDangerousScheme(trimmed)) {
    const scheme = getUrlScheme(trimmed) ?? 'unknown:';
    return {
      allowed: false,
      risk: 'high',
      requiresConfirmation: false,
      reason: `Blocked unsafe URL scheme "${scheme}".`,
    };
  }

  if (isNewTabOrBlank(trimmed)) {
    return { allowed: true, risk: 'low', requiresConfirmation: false };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      allowed: false,
      risk: 'medium',
      requiresConfirmation: false,
      reason: `Invalid URL "${trimmed}".`,
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return {
      allowed: false,
      risk: 'high',
      requiresConfirmation: false,
      reason: `Only http:// and https:// URLs are allowed (got "${protocol}").`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();

  if (settings.blockedDomains.length > 0 && isDomainMatched(hostname, settings.blockedDomains)) {
    return {
      allowed: false,
      risk: 'high',
      requiresConfirmation: false,
      reason: `Domain "${hostname}" is blocked by your safety rules.`,
    };
  }

  const activeAllowed = settings.allowedDomains.filter((d) => d.trim().length > 0);
  if (activeAllowed.length > 0 && !isDomainMatched(hostname, activeAllowed)) {
    return {
      allowed: false,
      risk: 'medium',
      requiresConfirmation: false,
      reason: `Domain "${hostname}" is not in your allowed domains list.`,
    };
  }

  return { allowed: true, risk: 'low', requiresConfirmation: false };
}

export function isSensitiveInputField(context: {
  elementLabel?: string;
  elementType?: string;
  elementAutocomplete?: string;
  elementName?: string;
  elementPlaceholder?: string;
}): {
  sensitive: boolean;
  reason?: string;
} {
  const fieldType = (context.elementType ?? '').trim().toLowerCase();
  if (fieldType && SENSITIVE_FIELD_TYPES.map((t) => t.toLowerCase()).includes(fieldType)) {
    return {
      sensitive: true,
      reason: `Typing into a "${fieldType}" input field requires confirmation.`,
    };
  }

  const autocomplete = (context.elementAutocomplete ?? '').trim().toLowerCase();
  if (autocomplete) {
    for (const pattern of SENSITIVE_AUTOCOMPLETE_PATTERNS) {
      if (autocomplete.includes(pattern.toLowerCase())) {
        return {
          sensitive: true,
          reason: `Typing into a sensitive field (autocomplete="${autocomplete}") requires confirmation.`,
        };
      }
    }
  }

  const combined = `${context.elementLabel ?? ''} ${context.elementName ?? ''} ${context.elementPlaceholder ?? ''}`
    .trim()
    .toLowerCase();
  if (combined) {
    for (const pattern of SENSITIVE_AUTOCOMPLETE_PATTERNS) {
      if (
        matchesKeyword(combined, pattern) ||
        (pattern.length >= 4 && combined.includes(pattern.toLowerCase()))
      ) {
        return {
          sensitive: true,
          reason: `Typing into a sensitive field ("${context.elementLabel || context.elementName || context.elementPlaceholder}") requires confirmation.`,
        };
      }
    }
    for (const pattern of EXTRA_SENSITIVE_FIELD_PATTERNS) {
      if (combined.includes(pattern)) {
        return {
          sensitive: true,
          reason: `Typing into a sensitive payment/credential field requires confirmation.`,
        };
      }
    }
  }

  return { sensitive: false };
}

function classifyElementActionRisk(
  label: string,
  href: string
): { risk: RiskLevel; matchedKeyword?: string } {
  const combined = `${label} ${href}`.trim();
  if (!combined) {
    return { risk: 'low' };
  }

  const highHit = findMatchingKeyword(combined, HIGH_RISK_KEYWORDS);
  if (highHit) {
    return { risk: 'high', matchedKeyword: highHit };
  }

  const sharedHit = findMatchingKeyword(combined, SENSITIVE_ACTION_KEYWORDS);
  if (sharedHit) {
    const isMedium = MEDIUM_SENSITIVE_KEYWORDS.some((kw) => kw === sharedHit.toLowerCase());
    return {
      risk: isMedium ? 'medium' : 'high',
      matchedKeyword: sharedHit,
    };
  }

  const medHit = findMatchingKeyword(combined, MEDIUM_SENSITIVE_KEYWORDS);
  if (medHit) {
    return { risk: 'medium', matchedKeyword: medHit };
  }

  return { risk: 'low' };
}

function buildConfirmationDecision(
  risk: RiskLevel,
  reason: string,
  confirmSensitiveActions: boolean,
  promptOnMedium = true
): SafetyDecision {
  const shouldConfirm =
    confirmSensitiveActions && (risk === 'high' || (risk === 'medium' && promptOnMedium));
  return {
    allowed: true,
    risk,
    requiresConfirmation: shouldConfirm,
    reason,
  };
}

const DANGEROUS_DOWNLOAD_EXTENSIONS = [
  '.exe',
  '.bat',
  '.cmd',
  '.ps1',
  '.msi',
  '.sh',
  '.scr',
  '.vbs',
  '.js',
  '.mjs',
  '.jar',
  '.dmg',
  '.pkg',
  '.app',
  '.com',
  '.pif',
  '.hta',
];

function getDangerousDownloadExtension(rawUrl: string): string | undefined {
  let target = rawUrl.trim().toLowerCase();
  try {
    target = new URL(rawUrl).pathname.toLowerCase();
  } catch {
    target = target.split('?')[0].split('#')[0];
  }
  for (const ext of DANGEROUS_DOWNLOAD_EXTENSIONS) {
    if (target.endsWith(ext)) {
      return ext;
    }
  }
  return undefined;
}

export function evaluateActionSafety(
  action: SafetyActionInput,
  context: ActionSafetyContext
): SafetyDecision {
  const { settings } = context;

  if (action.tool === 'navigate' || action.tool === 'new_tab') {
    if (action.url && action.url.trim().length > 0) {
      return evaluateDomainAccess(action.url, settings);
    }
    return { allowed: true, risk: 'low', requiresConfirmation: false };
  }

  if (action.tool === 'download') {
    if (action.url && action.url.trim().length > 0) {
      const domainCheck = evaluateDomainAccess(action.url, settings);
      if (!domainCheck.allowed) {
        return domainCheck;
      }
      const dangerousExt =
        getDangerousDownloadExtension(action.url) ??
        (context.elementName ? getDangerousDownloadExtension(context.elementName) : undefined);
      if (dangerousExt) {
        return buildConfirmationDecision(
          'medium',
          `Downloading executable/script file (${dangerousExt}) requires confirmation.`,
          settings.confirmSensitiveActions,
          true
        );
      }
    }
    return { allowed: true, risk: 'low', requiresConfirmation: false };
  }

  if (action.tool === 'upload_file') {
    if (context.currentUrl && context.currentUrl.trim().length > 0) {
      const domainCheck = evaluateDomainAccess(context.currentUrl, settings);
      if (!domainCheck.allowed) {
        return domainCheck;
      }
    }
    return buildConfirmationDecision(
      'high',
      'Uploading local file(s) to this page may share private data and requires confirmation.',
      settings.confirmSensitiveActions,
      true
    );
  }

  if (
    action.tool === 'status' ||
    action.tool === 'active_tab' ||
    action.tool === 'observe' ||
    action.tool === 'observe_page' ||
    action.tool === 'screenshot' ||
    action.tool === 'extract_text' ||
    action.tool === 'wait' ||
    action.tool === 'list_tabs' ||
    action.tool === 'list_downloads' ||
    action.tool === 'switch_tab' ||
    action.tool === 'close_tab' ||
    action.tool === 'go_back' ||
    action.tool === 'go_forward' ||
    action.tool === 'reload' ||
    action.tool === 'ask_user' ||
    action.tool === 'done'
  ) {
    return { allowed: true, risk: 'low', requiresConfirmation: false };
  }

  if (context.currentUrl && context.currentUrl.trim().length > 0) {
    const domainCheck = evaluateDomainAccess(context.currentUrl, settings);
    if (!domainCheck.allowed) {
      return domainCheck;
    }
  }

  if (
    (action.tool === 'click' || action.tool === 'double_click') &&
    context.elementHref &&
    isDangerousScheme(context.elementHref)
  ) {
    return {
      allowed: false,
      risk: 'high',
      requiresConfirmation: false,
      reason: `Blocked clicking link with unsafe scheme (${getUrlScheme(context.elementHref) ?? 'unknown:'}).`,
    };
  }

  if (action.tool === 'type') {
    const sensitive = isSensitiveInputField(context);
    if (sensitive.sensitive) {
      return buildConfirmationDecision(
        'high',
        sensitive.reason ?? 'Typing into a sensitive field.',
        settings.confirmSensitiveActions
      );
    }
    return { allowed: true, risk: 'low', requiresConfirmation: false };
  }

  if (action.tool === 'click' || action.tool === 'double_click') {
    const { risk, matchedKeyword } = classifyElementActionRisk(
      context.elementLabel ?? '',
      context.elementHref ?? ''
    );
    if (risk === 'high' || risk === 'medium') {
      const target = context.elementLabel?.trim()
        ? `"${context.elementLabel.trim().slice(0, 60)}"`
        : 'this element';
      return buildConfirmationDecision(
        risk,
        `Action on ${target} matches sensitive keyword "${matchedKeyword}".`,
        settings.confirmSensitiveActions,
        true
      );
    }
    return { allowed: true, risk: 'low', requiresConfirmation: false };
  }

  if (action.tool === 'press_key' && (action.key ?? '').toLowerCase() === 'enter') {
    const { risk, matchedKeyword } = classifyElementActionRisk(
      context.elementLabel ?? '',
      context.elementHref ?? ''
    );
    if (risk === 'high' || risk === 'medium') {
      return buildConfirmationDecision(
        risk,
        `Pressing Enter on sensitive element matching "${matchedKeyword}".`,
        settings.confirmSensitiveActions,
        true
      );
    }
  }

  return { allowed: true, risk: 'low', requiresConfirmation: false };
}
