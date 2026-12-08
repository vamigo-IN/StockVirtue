/**
 * Is the FinCalc market feed live?
 *
 *   node test-clients/feed-check.mjs <base-url> <credential>
 *   node test-clients/feed-check.mjs https://api.stockvirtue.com fincalc-app:SECRET
 *
 * Exits 0 when the feed is serving priced instruments, 1 otherwise — so it
 * works as-is in a cron/uptime check:
 *
 *   node test-clients/feed-check.mjs "$URL" "$KEY" || alert
 *
 * Speaks the Engine.IO/Socket.IO v4 wire protocol directly over `ws`, which the
 * backend already depends on, so this needs no extra install on the server.
 */
import { WebSocket } from 'ws';

const [baseArg, credential] = process.argv.slice(2);
const TIMEOUT_MS = Number(process.env.FEED_CHECK_TIMEOUT ?? 10000);
const NS = '/fincalc';

if (!baseArg || !credential) {
  console.error('usage: node test-clients/feed-check.mjs <base-url> <credential>');
  process.exit(2);
}

const wsUrl =
  baseArg.replace(/^http/, 'ws').replace(/\/+$/, '') +
  '/socket.io/?EIO=4&transport=websocket';

const die = (msg) => {
  console.error(`DOWN  ${msg}`);
  process.exit(1);
};

const ws = new WebSocket(wsUrl, { handshakeTimeout: TIMEOUT_MS });
const timer = setTimeout(() => die(`no snapshot within ${TIMEOUT_MS}ms`), TIMEOUT_MS);
let connected = false;

ws.on('open', () => {
  connected = true;
});

ws.on('message', (raw) => {
  const msg = raw.toString();

  // Engine.IO open → send the Socket.IO CONNECT for our namespace, carrying
  // the credential in the handshake auth payload (never the URL).
  if (msg[0] === '0') {
    ws.send(`40${NS},${JSON.stringify({ token: credential })}`);
    return;
  }
  if (msg === '2') {
    ws.send('3'); // ping → pong
    return;
  }
  if (msg.startsWith(`44${NS}`)) {
    clearTimeout(timer);
    die(`namespace refused the connection: ${msg.slice(3 + NS.length)}`);
  }
  if (!msg.startsWith(`42${NS},`)) return;

  const [event, payload] = JSON.parse(msg.slice(`42${NS},`.length));

  if (event === 'error_frame') {
    clearTimeout(timer);
    die(`rejected: ${payload.code} — ${payload.message}`);
  }

  if (event === 'snapshot') {
    clearTimeout(timer);
    const priced = payload.data.filter((q) => q.ltp > 0);
    const stalest = payload.data
      .filter((q) => q.ts > 0)
      .reduce((oldest, q) => Math.min(oldest, q.ts), Date.now());

    for (const q of payload.data) {
      const flag = q.ltp > 0 ? ' ' : '!';
      console.log(
        `${flag} ${q.id.padEnd(11)} ${String(q.ltp).padStart(11)}  ` +
          `${String(q.changePct).padStart(7)}%  ${q.contract ?? ''}`,
      );
    }
    console.log(
      `\nupstream broker feed : ${payload.live ? 'connected' : 'DISCONNECTED'}\n` +
        `market open          : equity=${payload.marketOpen.equity} commodity=${payload.marketOpen.commodity}\n` +
        `instruments priced   : ${priced.length}/${payload.data.length}\n` +
        `oldest price age     : ${Math.round((Date.now() - stalest) / 1000)}s`,
    );

    ws.close();
    if (priced.length === 0) die('connected, but no instrument has a price');
    if (!payload.live) {
      // Prices still serve from the REST reseed, so this is degraded rather
      // than down — worth alerting on, not worth failing a health check.
      console.log('\nDEGRADED  serving cached prices; broker socket is down');
      process.exit(0);
    }
    console.log(`\nUP  ${priced.length}/${payload.data.length} instruments live`);
    process.exit(0);
  }
});

ws.on('error', (err) => {
  clearTimeout(timer);
  die(`${err.message}`);
});

ws.on('close', () => {
  clearTimeout(timer);
  die(connected ? 'closed before sending a snapshot' : 'could not connect');
});
