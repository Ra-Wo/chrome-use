import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function loadTsModule(relPath) {
  const result = await build({
    entryPoints: [path.join(rootDir, relPath)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    write: false,
  });
  const code = result.outputFiles[0].text;
  const encoded = Buffer.from(code, 'utf8').toString('base64');
  return import(`data:text/javascript;base64,${encoded}`);
}

const safety = await loadTsModule('src/background/safety.ts');
const constants = await loadTsModule('src/shared/constants.ts');

const { isDomainMatched, evaluateDomainAccess, evaluateActionSafety, isSensitiveInputField } = safety;
const { DEFAULT_SETTINGS } = constants;

function makeSettings(overrides = {}) {
  return {
    ...DEFAULT_SETTINGS,
    allowedDomains: [],
    blockedDomains: [],
    confirmSensitiveActions: true,
    ...overrides,
  };
}

describe('isDomainMatched', () => {
  it('matches exact hostnames case-insensitively', () => {
    assert.equal(isDomainMatched('example.com', ['example.com']), true);
    assert.equal(isDomainMatched('EXAMPLE.COM', ['example.com']), true);
    assert.equal(isDomainMatched('example.com', ['EXAMPLE.COM']), true);
    assert.equal(isDomainMatched('other.com', ['example.com']), false);
  });

  it('matches wildcard subdomain patterns (*.example.com)', () => {
    assert.equal(isDomainMatched('sub.example.com', ['*.example.com']), true);
    assert.equal(isDomainMatched('a.b.example.com', ['*.example.com']), true);
    assert.equal(isDomainMatched('notexample.com', ['*.example.com']), false);
    assert.equal(isDomainMatched('example.org', ['*.example.com']), false);
  });

  it('matches bare domain subdomains without matching suffix spoofs', () => {
    assert.equal(isDomainMatched('mail.example.com', ['example.com']), true);
    assert.equal(isDomainMatched('a.b.example.com', ['example.com']), true);
    assert.equal(isDomainMatched('evil-example.com', ['example.com']), false);
    assert.equal(isDomainMatched('notexample.com', ['example.com']), false);
  });

  it('ignores empty or whitespace patterns and handles empty pattern list', () => {
    assert.equal(isDomainMatched('example.com', []), false);
    assert.equal(isDomainMatched('example.com', ['', '   ']), false);
    assert.equal(isDomainMatched('example.com', ['  example.com  ']), true);
  });
});

describe('evaluateDomainAccess', () => {
  it('allows standard http/https URLs when lists are empty', () => {
    const decision = evaluateDomainAccess('https://example.com/page', {
      allowedDomains: [],
      blockedDomains: [],
    });
    assert.equal(decision.allowed, true);
  });

  it('blocks dangerous schemes: javascript:, data:, file:, vbscript:', () => {
    for (const url of [
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'file:///C:/Windows/System32/cmd.exe',
      'vbscript:msgbox(1)',
    ]) {
      const decision = evaluateDomainAccess(url, {
        allowedDomains: [],
        blockedDomains: [],
      });
      assert.equal(decision.allowed, false, `Expected ${url} to be blocked`);
      assert.equal(decision.risk, 'high', `Expected ${url} to have high risk`);
    }
  });

  it('blocks domains in blockedDomains', () => {
    const decision = evaluateDomainAccess('https://bank.example.com/login', {
      allowedDomains: [],
      blockedDomains: ['*.example.com'],
    });
    assert.equal(decision.allowed, false);
  });

  it('enforces allowedDomains allowlist when non-empty', () => {
    const settings = {
      allowedDomains: ['docs.example.com'],
      blockedDomains: [],
    };
    assert.equal(evaluateDomainAccess('https://docs.example.com/guide', settings).allowed, true);
    assert.equal(evaluateDomainAccess('https://other.org/', settings).allowed, false);
  });

  it('gives blockedDomains precedence over allowedDomains', () => {
    const settings = {
      allowedDomains: ['example.com', '*.example.com'],
      blockedDomains: ['admin.example.com'],
    };
    assert.equal(evaluateDomainAccess('https://app.example.com/', settings).allowed, true);
    assert.equal(evaluateDomainAccess('https://admin.example.com/panel', settings).allowed, false);
  });

  it('rejects malformed URLs safely', () => {
    const decision = evaluateDomainAccess('not-a-valid-url', {
      allowedDomains: [],
      blockedDomains: [],
    });
    assert.equal(decision.allowed, false);
  });
});

describe('isSensitiveInputField', () => {
  it('detects password type, autocomplete, placeholder, and payment/credential fields', () => {
    assert.equal(isSensitiveInputField({ elementType: 'password' }).sensitive, true);
    assert.equal(isSensitiveInputField({ elementAutocomplete: 'current-password' }).sensitive, true);
    assert.equal(isSensitiveInputField({ elementAutocomplete: 'cc-number' }).sensitive, true);
    assert.equal(isSensitiveInputField({ elementPlaceholder: 'Enter your password' }).sensitive, true);
    assert.equal(isSensitiveInputField({ elementName: 'cvv' }).sensitive, true);
    assert.equal(isSensitiveInputField({ elementLabel: 'Social Security Number' }).sensitive, true);
    assert.equal(isSensitiveInputField({ elementType: 'text', elementPlaceholder: 'Search docs' }).sensitive, false);
  });
});

describe('evaluateActionSafety', () => {
  it('blocks navigate to dangerous schemes', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'file:///tmp/a']) {
      const res = evaluateActionSafety(
        { tool: 'navigate', url },
        { currentUrl: 'https://example.com', settings: makeSettings() }
      );
      assert.equal(res.allowed, false, `navigate to ${url} must be blocked`);
    }
  });

  it('blocks new_tab to dangerous schemes or blocked domains', () => {
    const jsRes = evaluateActionSafety(
      { tool: 'new_tab', url: 'javascript:void(0)' },
      { currentUrl: 'https://example.com', settings: makeSettings() }
    );
    assert.equal(jsRes.allowed, false);

    const blockedRes = evaluateActionSafety(
      { tool: 'new_tab', url: 'https://evil.test/page' },
      {
        currentUrl: 'https://example.com',
        settings: makeSettings({ blockedDomains: ['evil.test'] }),
      }
    );
    assert.equal(blockedRes.allowed, false);
  });

  it('blocks actions on blocked currentUrl domain', () => {
    const res = evaluateActionSafety(
      { tool: 'click', id: 1 },
      {
        currentUrl: 'https://secret.bank.com/transfer',
        elementLabel: 'View',
        settings: makeSettings({ blockedDomains: ['bank.com'] }),
      }
    );
    assert.equal(res.allowed, false);
  });

  it('flags typing into password fields as high risk and respects confirmSensitiveActions', () => {
    const action = { tool: 'type', id: 2, text: 'hunter2' };

    const confirmOn = evaluateActionSafety(action, {
      currentUrl: 'https://example.com/login',
      elementType: 'password',
      elementLabel: 'Password',
      settings: makeSettings({ confirmSensitiveActions: true }),
    });
    assert.equal(confirmOn.allowed, true);
    assert.equal(confirmOn.risk, 'high');
    assert.equal(confirmOn.requiresConfirmation, true);

    const confirmOff = evaluateActionSafety(action, {
      currentUrl: 'https://example.com/login',
      elementType: 'password',
      elementLabel: 'Password',
      settings: makeSettings({ confirmSensitiveActions: false }),
    });
    assert.equal(confirmOff.allowed, true);
    assert.equal(confirmOff.requiresConfirmation, false);
  });

  it('detects sensitive click keywords (payment, delete, send, purchase, checkout)', () => {
    const sensitiveLabels = [
      'Complete Purchase',
      'Delete Account',
      'Pay Now',
      'Proceed to Checkout',
      'Send Email',
      'Confirm Payment',
      'Transfer Funds',
    ];

    for (const label of sensitiveLabels) {
      const confirmOn = evaluateActionSafety(
        { tool: 'click', id: 3 },
        {
          currentUrl: 'https://shop.example.com',
          elementLabel: label,
          settings: makeSettings({ confirmSensitiveActions: true }),
        }
      );
      assert.equal(confirmOn.allowed, true, `click "${label}" should be allowed with confirmation`);
      assert.notEqual(confirmOn.risk, 'low', `click "${label}" should not be low risk`);
      assert.equal(
        confirmOn.requiresConfirmation,
        true,
        `click "${label}" should require confirmation when toggle is on`
      );

      const confirmOff = evaluateActionSafety(
        { tool: 'click', id: 3 },
        {
          currentUrl: 'https://shop.example.com',
          elementLabel: label,
          settings: makeSettings({ confirmSensitiveActions: false }),
        }
      );
      assert.equal(confirmOff.allowed, true);
      assert.equal(
        confirmOff.requiresConfirmation,
        false,
        `click "${label}" should not require confirmation when toggle is off`
      );
    }
  });

  it('allows benign observe/scroll/click actions without confirmation', () => {
    const observe = evaluateActionSafety(
      { tool: 'observe_page' },
      { currentUrl: 'https://example.com', settings: makeSettings() }
    );
    assert.equal(observe.allowed, true);
    assert.equal(observe.risk, 'low');
    assert.equal(observe.requiresConfirmation, false);

    const benignClick = evaluateActionSafety(
      { tool: 'click', id: 5 },
      {
        currentUrl: 'https://example.com/docs',
        elementLabel: 'Next Page',
        settings: makeSettings(),
      }
    );
    assert.equal(benignClick.allowed, true);
    assert.equal(benignClick.risk, 'low');
    assert.equal(benignClick.requiresConfirmation, false);
  });

  it('blocks clicking javascript: href links', () => {
    const res = evaluateActionSafety(
      { tool: 'click', id: 9 },
      {
        currentUrl: 'https://example.com',
        elementLabel: 'Click me',
        elementHref: 'javascript:alert(1)',
        settings: makeSettings(),
      }
    );
    assert.equal(res.allowed, false);
  });
});
