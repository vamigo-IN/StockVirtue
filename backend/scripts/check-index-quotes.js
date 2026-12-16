#!/usr/bin/env node
/**
 * App index check, for the API server. Read-only, and prints no secrets.
 *
 * Asks SmartAPI, through the backend's own compiled services (dist/), for
 * the quotes of every index the StockVirtue app lists (its home strip and
 * Indices screen: 38 names), the way the app does: /market/quotes, one call
 * per exchange, each answer matched by the name the app sent. For each name
 * it prints the scrip-master row the backend resolves it to, the name the
 * answer carries back (the app shows the price only when that is its own
 * name) and the last price. Then it asks for the 1-month chart of two
 * indices that only resolve through the app-name aliases (Nifty IT and BSE
 * Sensex 50), the way the app's chart does.
 *
 * Run it on the server, in the backend folder, after `npm run build`:
 *
 *   cd <backend folder> && node scripts/check-index-quotes.js
 *
 * - It reads the backend's .env the way the API does, and prints none of
 *   it: no API key, client code, PIN, TOTP secret, session or feed token,
 *   no JWT. Instrument tokens such as 99926008 are public scrip-master ids,
 *   and index prices are public market data.
 * - It never signs in to Angel One. It reuses the session the running API
 *   keeps in Redis, stops if there is none, and never writes or deletes it.
 * - At most 4 requests to SmartAPI (2 quote calls, 2 chart calls), each
 *   paced by the backend's own rate limiter and at least 2 seconds after
 *   the previous one, so it can run beside the live API.
 * - It loads the scrip master like the API: backend/.cache/scrip-master.json
 *   when under a day old, else Angel's public file (which it saves there,
 *   as the API's daily refresh does).
 *
 * Exit code: 0 when the app gets a price for every index Angel prices (31 of
 * the 38; Angel has no Nifty Healthcare, Nifty Consumer Durables or Nifty
 * Oil & Gas, and has stopped pricing BSE 100, BSE 500, BSE Midcap and BSE
 * Smallcap), 1 otherwise, 2 when it could not run (no build, no Redis, no
 * session).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BACKEND = path.resolve(__dirname, '..');
const DIST = path.join(BACKEND, 'dist');
// The API reads .env and keeps the scrip master in .cache/, both relative
// to the backend folder.
process.chdir(BACKEND);

const MAX_CALLS = 4;
const GAP_MS = 2_000;
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const SESSION_KEY = 'smartapi:session';
const SCRIP_CACHE = path.join(BACKEND, '.cache', 'scrip-master.json');

/**
 * What installed apps ask for (mobile/lib/features/home/indices_universe.dart
 * up to app 1.4.x), in the app's order. The backend's own copy is
 * dist/market/index-aliases.js; this one lets the check run on a build
 * from before it, to show what the app gets there.
 */
// prettier-ignore
const APP = [
  ['NIFTY', 'NSE', 'Nifty 50'], ['BANKNIFTY', 'NSE', 'Nifty Bank'], ['SENSEX', 'BSE', 'BSE Sensex'],
  ['FINNIFTY', 'NSE', 'Nifty Financial'], ['NIFTYNXT50', 'NSE', 'Nifty Next 50'],
  ['MIDCPNIFTY', 'NSE', 'Nifty Midcap Select'], ['NIFTY100', 'NSE', 'Nifty 100'],
  ['NIFTY200', 'NSE', 'Nifty 200'], ['NIFTY500', 'NSE', 'Nifty 500'],
  ['NIFTYMIDCAP100', 'NSE', 'Nifty Midcap 100'], ['NIFTYMIDCAP150', 'NSE', 'Nifty Midcap 150'],
  ['NIFTYSMLCAP100', 'NSE', 'Nifty Smallcap 100'], ['NIFTYSMLCAP250', 'NSE', 'Nifty Smallcap 250'],
  ['BSE100', 'BSE', 'BSE 100'], ['BSE500', 'BSE', 'BSE 500'], ['BSEMIDCAP', 'BSE', 'BSE Midcap'],
  ['BSESMLCAP', 'BSE', 'BSE Smallcap'], ['NIFTYAUTO', 'NSE', 'Nifty Auto'], ['NIFTYIT', 'NSE', 'Nifty IT'],
  ['NIFTYPHARMA', 'NSE', 'Nifty Pharma'], ['NIFTYFMCG', 'NSE', 'Nifty FMCG'], ['NIFTYMETAL', 'NSE', 'Nifty Metal'],
  ['NIFTYREALTY', 'NSE', 'Nifty Realty'], ['NIFTYENERGY', 'NSE', 'Nifty Energy'], ['NIFTYMEDIA', 'NSE', 'Nifty Media'],
  ['NIFTYPSUBANK', 'NSE', 'Nifty PSU Bank'], ['NIFTYPVTBANK', 'NSE', 'Nifty Private Bank'],
  ['NIFTYHEALTHCARE', 'NSE', 'Nifty Healthcare'], ['NIFTYCONSUMERDURABLES', 'NSE', 'Nifty Consumer Durables'],
  ['NIFTYOILGAS', 'NSE', 'Nifty Oil & Gas'], ['BANKEX', 'BSE', 'BSE Bankex'], ['NIFTYCPSE', 'NSE', 'Nifty CPSE'],
  ['NIFTYPSE', 'NSE', 'Nifty PSE'], ['NIFTYMNC', 'NSE', 'Nifty MNC'], ['NIFTYCOMMODITIES', 'NSE', 'Nifty Commodities'],
  ['NIFTYINFRA', 'NSE', 'Nifty Infrastructure'], ['NIFTYSERVSECTOR', 'NSE', 'Nifty Services'],
  ['SENSEX50', 'BSE', 'BSE Sensex 50'],
].map(([symbol, exchange, label]) => ({ symbol, exchange, label }));
/** Angel's file has no row for these (6 Nov 2026). */
const ANGEL_LACKS = new Set(['NIFTYHEALTHCARE', 'NIFTYCONSUMERDURABLES', 'NIFTYOILGAS']);
/** Angel's price for these never moves, so the API leaves them out (16 Dec 2026). */
const FROZEN = new Set(['BSE100', 'BSE500', 'BSEMIDCAP', 'BSESMLCAP']);
const NOT_PRICED = new Set([...ANGEL_LACKS, ...FROZEN]);
/** Two charts the app asks for that only resolve through the aliases. */
const CHARTS = [
  ['NIFTYIT', 'NSE'],
  ['SENSEX50', 'BSE'],
];

// ── Never print a secret ─────────────────────────────────────────────
const secrets = new Set();
function keepSecret(value) {
  if (typeof value === 'string' && value.length >= 6) secrets.add(value);
}
function redact(text) {
  let s = String(text);
  for (const v of secrets) s = s.split(v).join('[hidden]');
  // Anything shaped like a JWT, and long opaque strings (keys, tokens).
  s = s.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[hidden]');
  s = s.replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, '[hidden]');
  return s;
}
const message = (err) =>
  redact(err && err.message ? err.message : String(err)).slice(0, 300);

function out(line = '') {
  process.stdout.write(`${redact(line)}\n`);
}

function stop(code, line) {
  out(line);
  process.exit(code);
}

function load(rel, optional = false) {
  const file = path.join(DIST, `${rel}.js`);
  if (!fs.existsSync(file)) {
    if (optional) return null;
    stop(2, `Missing dist/${rel}.js. Build the backend first: npm run build`);
  }
  return require(file);
}

/** "YYYY-MM-DD HH:mm" in IST. */
function ist(ms) {
  return new Date(ms + IST_MS).toISOString().slice(0, 16).replace('T', ' ');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const price = (n) =>
  typeof n === 'number'
    ? n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '-';

async function main() {
  // The same .env the API reads; values already in the environment win, as
  // they do for the API. dotenv comes with @nestjs/config.
  const configDir = path.dirname(require.resolve('@nestjs/config/package.json'));
  const dotenv = require(require.resolve('dotenv', { paths: [configDir] }));
  dotenv.config({ path: path.join(BACKEND, '.env'), quiet: true });

  const { Logger } = require('@nestjs/common');
  const { default: configuration } = load('config/configuration');
  const { SmartApiClient } = load('smartapi/smartapi.client');
  const { SmartApiRateLimiter } = load('smartapi/smartapi.rate-limiter');
  const { SmartApiService } = load('smartapi/smartapi.service');
  const { ScripMasterService } = load('market/scrip-master.service');
  const { MarketService } = load('market/market.service');
  const aliases = load('market/index-aliases', true);

  const cfg = configuration();
  // (The PIN is never sent or printed; this check doesn't sign in.)
  for (const key of ['apiKey', 'secret', 'clientCode', 'totpSecret']) {
    keepSecret(cfg.smartapi[key]);
  }
  keepSecret(cfg.redis.password);
  const missing = [
    ['SMARTAPI_KEY', cfg.smartapi.apiKey],
    ['SMARTAPI_CLIENT_CODE', cfg.smartapi.clientCode],
  ].filter(([, v]) => !v);
  if (missing.length) {
    stop(2, `Not set in backend/.env: ${missing.map(([k]) => k).join(', ')}.`);
  }

  // The backend's own warnings (rate limits, "no rows"), redacted.
  let expired = false;
  const print = (level) => (msg, ...rest) => {
    const ctx = rest.filter((x) => typeof x === 'string').pop();
    if (/\b401\b/.test(String(msg))) expired = true;
    out(`  [${level}${ctx ? ` ${ctx}` : ''}] ${msg}`);
  };
  Logger.overrideLogger({
    log: () => {},
    debug: () => {},
    verbose: () => {},
    warn: print('warn'),
    error: print('error'),
    fatal: print('error'),
  });

  // ── Redis: read the API's session, never change it ──
  const IORedis = require('ioredis');
  const Redis = IORedis.default || IORedis;
  const where = `${cfg.redis.host || 'localhost'}:${cfg.redis.port}`;
  const redis = new Redis({
    host: cfg.redis.host || 'localhost',
    port: cfg.redis.port,
    password: cfg.redis.password || undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    retryStrategy: () => null,
  });
  redis.on('error', () => {});
  try {
    await redis.connect();
  } catch (err) {
    stop(2, `Can't reach Redis at ${where}: ${message(err)}`);
  }
  const raw = await redis.get(SESSION_KEY);
  if (!raw) {
    await redis.quit();
    stop(
      2,
      'No SmartAPI session in Redis. Start the API (it signs in on boot) or ' +
        'wait for it to sign in, then run this again. This check never signs in.',
    );
  }
  try {
    const s = JSON.parse(raw);
    keepSecret(s.jwtToken);
    keepSecret(s.refreshToken);
    keepSecret(s.feedToken);
  } catch {
    // An unreadable session: the calls below will say so.
  }
  const sessionTtl = await redis.ttl(SESSION_KEY);
  const readOnly = {
    client: {
      get: (k) => redis.get(k),
      ttl: (k) => redis.ttl(k),
      // The API's session is shared: this check never writes or deletes it.
      set: async () => 'OK',
      del: async () => 0,
    },
  };
  // No PIN: SmartApiService can't sign in, whatever happens.
  const noLogin = {
    get: (key) => (key === 'smartapi' ? { ...cfg.smartapi, pin: '' } : cfg[key]),
  };
  const client = new SmartApiClient(noLogin);
  const smartapi = new SmartApiService(
    noLogin,
    readOnly,
    client,
    new SmartApiRateLimiter(),
  );

  // ── Every request to SmartAPI goes through here: budget and pacing ──
  // (Counted at the HTTP layer, so a retry counts as a request too.)
  let sent = 0;
  let lastAt = 0;
  const realPost = client.http.post.bind(client.http);
  client.http.post = async (...args) => {
    if (sent >= MAX_CALLS) {
      throw new Error(`skipped: this check makes at most ${MAX_CALLS} SmartAPI requests`);
    }
    sent++;
    const wait = lastAt + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await realPost(...args);
    } finally {
      lastAt = Date.now();
    }
  };

  // ── The scrip master, loaded as the API loads it ──
  const freshCache =
    fs.existsSync(SCRIP_CACHE) &&
    Date.now() - fs.statSync(SCRIP_CACHE).mtimeMs < DAY_MS;
  const scrip = new ScripMasterService();
  await scrip.onModuleInit();
  scrip.onModuleDestroy();
  if (!scrip.isReady()) stop(2, "The scrip master didn't load (see above).");
  const stats = scrip.stats();
  const fixed = !!aliases && typeof stats.indexAliases === 'number';
  const market = new MarketService(smartapi, scrip, {
    nameFor: () => null,
    matchByName: () => [],
  });

  out(`StockVirtue app index check, ${ist(Date.now())} IST`);
  out(
    `SmartAPI session: found in Redis, expires in about ${Math.max(0, Math.round(sessionTtl / 60))} min. ` +
      'This check never signs in.',
  );
  out(
    `Scrip master: ${stats.total} instruments, ${stats.indices} indices` +
      (fixed ? `, ${stats.indexAliases} app index aliases` : '') +
      `, from ${freshCache ? 'backend/.cache' : "Angel's public file"}.`,
  );
  out(
    `This build answers the app's index names: ${fixed ? 'yes' : 'NO, deploy the index names fix'}.`,
  );
  if (aliases) {
    const known = new Set(aliases.APP_INDICES.map((i) => `${i.exchange}:${i.symbol}`));
    const gap = APP.filter((a) => !known.has(`${a.exchange}:${a.symbol}`));
    if (gap.length) {
      out(`  (The build's table lacks ${gap.map((a) => a.symbol).join(', ')}.)`);
    }
  }
  out();

  const isIndex = (i) => i.instrumentType === 'AMXIDX' || i.instrumentType === 'INDEX';
  const describe = (i) =>
    `${i.exchange}:${i.token} "${i.symbol}" (` +
    (isIndex(i)
      ? 'index row'
      : scrip.indexTwin && scrip.indexTwin(i)
        ? 'index code row'
        : i.instrumentType || 'share') +
    ')';

  // ── Quotes: what the app's home strip and Indices screen get ──
  out(`Quotes, as the app asks them (one call per exchange; at least ${GAP_MS / 1000} s apart)`);
  const answered = new Map();
  const reasons = new Map();
  for (const exchange of ['NSE', 'BSE']) {
    const names = APP.filter((a) => a.exchange === exchange).map((a) => a.symbol);
    try {
      const res = await market.getQuotes(names, exchange);
      for (const q of res.quotes) {
        answered.set(`${q.exchange}:${String(q.symbol).toUpperCase()}`, q);
      }
      for (const u of res.unavailable || []) {
        reasons.set(`${u.exchange}:${u.symbol}`, u.reason);
      }
      // getQuotes leaves a failed broker call out rather than throwing.
      const asked = names.filter((n) => scrip.getInstrument(n, exchange));
      if (asked.length && !res.quotes.length) {
        out(`  ${exchange}: SmartAPI answered no quotes for ${asked.length} indices (see any warning above).`);
      }
    } catch (err) {
      out(`  ${exchange}: the quote call failed: ${message(err)}`);
    }
  }
  let shown = 0;
  const dashes = [];
  for (const a of APP) {
    const key = `${a.exchange}:${a.symbol}`;
    const inst = scrip.getInstrument(a.symbol, a.exchange);
    const q = answered.get(key);
    let line = `  ${key.padEnd(27)} `;
    if (q) {
      shown++;
      line += `${describe(inst)} -> the app shows ${price(q.ltp)} (previous close ${price(q.close)})`;
    } else if (!inst) {
      const why = FROZEN.has(a.symbol) ? 'frozen at Angel One' : 'no row at Angel One';
      line += NOT_PRICED.has(a.symbol)
        ? `${why} -> ${reasons.get(key) || 'not found'} (expected)`
        : 'not found in the scrip master -> the app shows a dash';
      if (!NOT_PRICED.has(a.symbol)) dashes.push(a.symbol);
    } else {
      const back = inst.name.toUpperCase() !== a.symbol ? `, answered as "${inst.name}"` : '';
      line += `${describe(inst)}${back} -> the app shows a dash` + (back ? ' (name mismatch)' : ' (no quote)');
      dashes.push(a.symbol);
    }
    out(line);
  }
  out();

  // ── Charts: two indices that only the aliases resolve ──
  out('Charts (1 month, daily), as the app asks them');
  for (const [symbol, exchange] of CHARTS) {
    const from = sent;
    try {
      const res = await market.getCandles(symbol, exchange, 'ONE_DAY', 24 * 35);
      const ts = res.candles.map((c) => String(c.t).slice(0, 10));
      out(
        `  ${`${exchange}:${symbol}`.padEnd(14)} ${sent - from} request(s) -> ${res.candles.length} candles` +
          (ts.length ? `  ${ts[0]} .. ${ts[ts.length - 1]}` : res.reason ? ` (${res.reason})` : ''),
      );
    } catch (err) {
      out(`  ${`${exchange}:${symbol}`.padEnd(14)} ${message(err)}`);
    }
  }
  out();
  out(`SmartAPI requests made: ${sent} of at most ${MAX_CALLS}.`);

  const expected = APP.length - NOT_PRICED.size;
  if (shown >= expected && !dashes.length) {
    out(
      `Result: the app gets a price for all ${expected} indices Angel One prices ` +
        `(${shown} of ${APP.length}; Nifty Healthcare, Consumer Durables and Oil & Gas have no Angel row, ` +
        'and BSE 100, 500, Midcap and Smallcap are frozen there).',
    );
  } else if (!shown && expired) {
    out(
      "Result: SmartAPI refused the API's session (401): it has expired. This check never signs " +
        'in; wait for the API to sign in again (or restart it), then run this again.',
    );
  } else if (!fixed) {
    out(
      `Result: the app gets a price for ${shown} of ${APP.length} indices. This build doesn't answer ` +
        "the app's index names: deploy the backend with the index names fix.",
    );
  } else {
    out(
      `Result: the app gets a price for ${shown} of ${APP.length}; no price for ${dashes.join(', ')}. ` +
        "See each line above (and SmartAPI's answer, if the quote call failed).",
    );
  }
  await redis.quit();
  return shown >= expected && !dashes.length ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => stop(2, `The check stopped: ${message(err)}`),
);
