import { MailAccount, NO_LIMITS } from '../mail/mail-accounts';
import { BrokerAccountInfo } from '../smartapi/broker-accounts';
import {
  emailAccountFormBody,
  emailAccountsBody,
  smartapiAccountFormBody,
  smartapiAccountsBody,
} from './accounts-views';

const EVIL = '<script>alert(1)</script>';

function mailAccount(over: Partial<MailAccount> = {}): MailAccount {
  const smtp = {
    host: 'smtp.zoho.in',
    port: 587,
    secure: false,
    user: 'no-reply@stockvirtue.com',
    pass: 'SUPER-SECRET-PASS',
    from: 'StockVirtue <no-reply@stockvirtue.com>',
  };
  const { pass: _pass, ...server } = smtp;
  return {
    id: '0d7e3f0e-0000-4000-8000-000000000001',
    label: EVIL,
    source: 'admin',
    slot: null,
    enabled: true,
    limits: { perMinute: 5, perHour: null, perDay: 300 },
    groups: ['codes', 'updates'],
    server,
    smtp,
    problem: null,
    ...over,
  };
}

function brokerAccount(over: Partial<BrokerAccountInfo> = {}): BrokerAccountInfo {
  return {
    id: '0d7e3f0e-0000-4000-8000-000000000002',
    label: EVIL,
    source: 'admin',
    slot: null,
    enabled: true,
    services: ['quotes', 'feed'],
    clientCode: 'B123456',
    creds: {
      apiKey: 'SECRET-API-KEY',
      clientCode: 'B123456',
      pin: '9876',
      totpSecret: 'JBSWY3DPEHPK3PXP',
    },
    problem: null,
    ...over,
  };
}

describe('the sending-account pages', () => {
  it('the email list escapes names and never shows a password', () => {
    const env = mailAccount({
      id: 'env-0',
      label: 'Server .env',
      source: 'env',
      slot: 0,
      limits: NO_LIMITS,
    });
    const html = emailAccountsBody({
      strategy: 'failover',
      version: 3,
      rows: [
        { account: env, use: null, removable: false },
        {
          account: mailAccount(),
          use: {
            sentThisMinute: 1,
            sentThisHour: 4,
            sentToday: 1234,
            failedToday: 2,
            restingUntil: Date.now() + 60_000,
            restReason: 'throttled: 421 try later',
            lastFailure: { at: Date.now(), kind: 'throttled', text: EVIL },
            lastSentAt: Date.now(),
          },
          removable: true,
        },
      ],
      warnings: ['No active account is set to send “Team and website”.'],
      notice: null,
      now: Date.now(),
    });
    expect(html).not.toContain(EVIL);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('SUPER-SECRET-PASS');
    expect(html).toContain('1,234 today');
    expect(html).toContain('Resting until');
    expect(html).toContain('Use it again now');
    // Only the removable account has a delete button.
    expect(html.match(/\/delete"/g)).toHaveLength(1);
    expect(html).toContain('name="version" value="3"');
    expect(html).toContain('data-confirm=');
    expect(html).toContain('5 a minute · 300 a day');
  });

  it('the email form never writes a password into the page', () => {
    const html = emailAccountFormBody({
      creating: false,
      id: '0d7e3f0e-0000-4000-8000-000000000001',
      source: 'admin',
      slot: null,
      envServer: null,
      input: {
        label: EVIL,
        enabled: true,
        limits: NO_LIMITS,
        groups: ['codes'],
        smtp: {
          host: 'smtp.zoho.in',
          port: 465,
          secure: true,
          user: 'u',
          pass: 'TYPED-PASSWORD',
          from: '',
        },
      },
      version: 2,
      problems: [{ field: 'host', message: EVIL }],
      notice: null,
      defaultFrom: 'StockVirtue <no-reply@stockvirtue.com>',
    });
    expect(html).not.toContain('TYPED-PASSWORD');
    expect(html).not.toContain(EVIL);
    expect(html).toContain('Saved. Leave blank to keep it');
    expect(html).toContain('<option value="tls" selected>');
    expect(html).toContain('action="/admin/email-accounts/0d7e3f0e-0000-4000-8000-000000000001"');
  });

  it('a .env account form shows where its settings come from', () => {
    const html = emailAccountFormBody({
      creating: false,
      id: 'env-2',
      source: 'env',
      slot: 2,
      envServer: mailAccount().server,
      input: { label: 'Set 2', enabled: true, limits: NO_LIMITS, groups: ['codes'] },
      version: 1,
      problems: [],
      notice: null,
      defaultFrom: 'x@y.z',
    });
    expect(html).toContain('SMTP_HOST2');
    expect(html).not.toContain('name="host"');
    expect(html).not.toContain('name="pass"');
  });

  it('the SmartAPI list shows the session, the feed and the lanes, never a key', () => {
    const lane = { limit: { perSecond: 8, perMinute: 450, perHour: 4500 }, lastMinute: 12, hourBudgetLeft: 4000 };
    const html = smartapiAccountsBody({
      strategy: 'least-used',
      version: 4,
      rows: [
        {
          account: brokerAccount(),
          status: {
            id: '0d7e3f0e-0000-4000-8000-000000000002',
            signedIn: true,
            sessionTtlSeconds: 3 * 3600 + 600,
            carriesFeed: true,
            lanes: {
              login: lane,
              ltp: lane,
              quote: lane,
              candles: lane,
              marketData: lane,
              margin: lane,
            },
            pauses: [{ bucket: 'quote', refusalsInARow: 1, pausedForMs: 30_000, trialRunning: false }],
            lastOkAt: Date.now(),
            lastError: { at: Date.now(), text: EVIL },
          },
          removable: true,
        },
        {
          account: brokerAccount({
            id: 'env-0',
            label: 'Server .env',
            source: 'env',
            slot: 0,
            creds: null,
            problem: 'Missing in the server’s .env: SMARTAPI_PIN.',
          }),
          status: null,
          removable: false,
        },
      ],
      warnings: [],
      notice: { tone: 'good', text: 'Angel One answered: Nifty 50 at 24,123.5.' },
    });
    expect(html).not.toContain('SECRET-API-KEY');
    expect(html).not.toContain('9876');
    expect(html).not.toContain('B123456');
    expect(html).toContain('B1•••56');
    expect(html).not.toContain(EVIL);
    expect(html).toContain('Carries the live feed');
    expect(html).toContain('renewed in 3 h 10 min');
    expect(html).toContain('quote for 30 s');
    expect(html).toContain('4,000 left this hour');
    expect(html).toContain('Can’t sign in');
    expect(html.match(/\/check"/g)).toHaveLength(1);
    expect(html.match(/\/delete"/g)).toHaveLength(1);
    expect(html).toContain('value="least-used" checked');
  });

  it('the SmartAPI form never writes a key into the page', () => {
    const html = smartapiAccountFormBody({
      creating: false,
      id: '0d7e3f0e-0000-4000-8000-000000000002',
      source: 'admin',
      slot: null,
      envClientCode: null,
      input: {
        label: 'Second',
        enabled: true,
        services: ['quotes'],
        creds: { clientCode: 'B123456', apiKey: 'TYPED-KEY', pin: '1357', totpSecret: 'TYPEDSECRETTOTP2' },
      },
      version: 4,
      problems: [],
      notice: null,
    });
    expect(html).not.toContain('TYPED-KEY');
    expect(html).not.toContain('1357');
    expect(html).not.toContain('TYPEDSECRETTOTP2');
    expect(html).toContain('value="B123456"');
    expect(html).toContain('Saved. Leave blank to keep it');
  });
});
