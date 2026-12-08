/**
 * The app's index names (local spec, never staged).
 *
 *   cd backend && npx jest src/market/index-aliases.spec.ts
 *
 * The app asks for indices by its own names ("NIFTYIT", "BSEMIDCAP",
 * "SENSEX50") and matches the quotes it gets back by `symbol`; Angel files
 * most of them under other names, so 29 of the app's 38 names found
 * nothing. These prove that every one of the 38 now resolves to Angel's
 * index row under the app's name (35), or is reported as not available
 * (3), and that nothing else resolves differently. Rows are copied from
 * Angel's public scrip master (index-aliases.testspec.ts).
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  APP_INDICES,
  INDEX_ALIASES,
  INDEX_NOT_AVAILABLE,
  appIndex,
  unavailableIndex,
} from './index-aliases';
import {
  APP_INDEX_ROWS,
  DIRECT_INDEX_TOKENS,
  MISSING,
  appIndexScripMaster,
} from './index-aliases.testspec';
import { RawScripMasterEntry } from './scrip-master.types';

const isIndexType = (t: string) => t === 'AMXIDX' || t === 'INDEX';

describe('the app index table', () => {
  it('lists the 38 names of the app, once each, on NSE or BSE', () => {
    expect(APP_INDICES).toHaveLength(38);
    const keys = APP_INDICES.map((i) => `${i.exchange}:${i.symbol}`);
    expect(new Set(keys).size).toBe(38);
    for (const i of APP_INDICES) {
      expect(i.symbol).toBe(i.symbol.toUpperCase());
      expect(['NSE', 'BSE']).toContain(i.exchange);
    }
    // 28 aliases with Angel's row, 3 Angel lacks, 7 already Angel's names.
    expect(INDEX_ALIASES).toHaveLength(31);
    expect(INDEX_ALIASES.filter((a) => a.angel.token)).toHaveLength(28);
    expect(Object.keys(DIRECT_INDEX_TOKENS)).toHaveLength(7);
  });

  // The app's own list, read from its source in this repo: the backend must
  // know every name the app asks for, under the same label.
  const dartFile = path.resolve(
    __dirname,
    '../../../mobile/lib/features/home/indices_universe.dart',
  );
  const dart = fs.existsSync(dartFile) ? fs.readFileSync(dartFile, 'utf8') : null;
  (dart ? it : it.skip)('knows every index in the app source, by its label', () => {
    const entries = [
      ...dart!.matchAll(
        /IndexEntry\(\s*symbol:\s*'([^']+)',\s*exchange:\s*'([^']+)',\s*fullName:\s*'([^']+)'/g,
      ),
    ].map(([, symbol, exchange, label]) => ({ symbol, exchange, label }));
    expect(entries.length).toBeGreaterThanOrEqual(35);
    for (const e of entries) {
      expect({ ...e, known: appIndex(e.symbol, e.exchange)?.label }).toEqual({
        ...e,
        known: e.label,
      });
    }
    // The next app release drops the three Angel lacks; installed apps
    // still ask for them, so the table keeps them.
    for (const m of MISSING) {
      expect(entries.some((e) => e.symbol === m)).toBe(false);
      expect(appIndex(m, 'NSE')).not.toBeNull();
    }
  });
});

describe('ScripMasterService.getInstrument: the app index names', () => {
  it('resolves each of the 35 to its index row, answering with the app name', () => {
    const sm = appIndexScripMaster();
    const rows: string[] = [];
    for (const i of APP_INDICES) {
      if (MISSING.includes(i.symbol)) continue;
      const inst = sm.getInstrument(i.symbol, i.exchange);
      const series = inst ? (sm.indexTwin(inst) ?? inst) : null;
      const want =
        i.angel?.token ?? DIRECT_INDEX_TOKENS[`${i.exchange}:${i.symbol}`];
      rows.push(
        `${i.exchange}:${i.symbol} -> name ${inst?.name} exchange ${inst?.exchange} ` +
          `index ${series?.token} ${series && isIndexType(series.instrumentType)}`,
      );
      expect(rows[rows.length - 1]).toBe(
        `${i.exchange}:${i.symbol} -> name ${i.symbol} exchange ${i.exchange} index ${want} true`,
      );
    }
    expect(rows).toHaveLength(35);
  });

  it('gives the aliases the index row itself: token, type and lot', () => {
    const sm = appIndexScripMaster();
    const it8 = sm.getInstrument('NIFTYIT', 'NSE');
    expect(it8).toMatchObject({
      token: '99926008',
      symbol: 'Nifty IT',
      name: 'NIFTYIT',
      exchange: 'NSE',
      instrumentType: 'AMXIDX',
      isEquity: false,
      lotSize: 1,
    });
    expect(sm.getInstrument('niftyit', 'NSE')?.token).toBe('99926008');
    // Angel's own row keeps its own name, by token and by name.
    expect(sm.getByToken('NSE', '99926008')?.name).toBe('NIFTY IT');
    expect(sm.getInstrument('NIFTY IT', 'NSE')?.name).toBe('NIFTY IT');
    expect(sm.getInstrument('S&P BSE 100', 'BSE')?.name).toBe('S&P BSE 100');
    // BSE100 is Angel's symbol too: same row, the app's name.
    expect(sm.getInstrument('BSE100', 'BSE')).toMatchObject({
      token: '99919002',
      name: 'BSE100',
    });
    // An alias is per exchange.
    expect(sm.getInstrument('NIFTYIT', 'BSE')).toBeNull();
    expect(sm.getInstrument('SENSEX50', 'NSE')).toBeNull();
  });

  it('finds nothing for the 3 Angel lacks, and says why', () => {
    const sm = appIndexScripMaster();
    for (const m of MISSING) {
      expect(sm.getInstrument(m, 'NSE')).toBeNull();
      expect(unavailableIndex(m, 'NSE')).toEqual({
        symbol: m,
        exchange: 'NSE',
        name: appIndex(m, 'NSE')!.label,
        reason: INDEX_NOT_AVAILABLE,
      });
    }
    // NSE "HEALTHCARE" is a security, not the index: never an alias target.
    expect(sm.getInstrument('HEALTHCARE', 'NSE')?.token).toBe('760986');
    expect(unavailableIndex('RELIANCE', 'NSE')).toBeNull();
    expect(unavailableIndex('NIFTYHEALTHCARE', 'BSE')).toBeNull();
  });

  it('changes nothing else: every key of the file resolves as before', () => {
    const sm = appIndexScripMaster();
    // The table's names are not Angel symbols or names (BSE100/BSE500 are
    // the index rows' own symbols), so Angel's keys resolve as they did.
    const aliasKeys = new Set(INDEX_ALIASES.map((a) => `${a.exchange}:${a.symbol}`));
    let checked = 0;
    for (const r of APP_INDEX_ROWS) {
      for (const key of [r.symbol, r.name]) {
        const k = `${r.exch_seg}:${key.toUpperCase()}`;
        if (aliasKeys.has(k)) continue;
        const inst = sm.getInstrument(key, r.exch_seg as never);
        // Angel's own row (the very object), never an alias copy.
        if (inst) {
          expect({ k, own: sm.getByToken(inst.exchange, inst.token) === inst }).toEqual({ k, own: true });
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(80);
    // The F&O indices keep their code rows (quotes, ticks, watchlists).
    expect(sm.getInstrument('NIFTY', 'NSE')?.token).toBe('26000');
    expect(sm.getInstrument('BANKEX', 'BSE')?.token).toBe('12');
    expect(sm.getInstrument('RELIANCE', 'NSE')?.token).toBe('2885');
    expect(sm.getInstrument('METAL', 'BSE')?.token).toBe('544268');
  });

  it('never takes the name from another listing', () => {
    // If Angel ever lists a security named like an alias, the security wins.
    const share: RawScripMasterEntry = {
      token: '777001',
      symbol: 'NIFTYIT-EQ',
      name: 'NIFTYIT',
      expiry: '',
      strike: '-1.000000',
      lotsize: '1',
      instrumenttype: '',
      exch_seg: 'NSE',
      tick_size: '1.000000',
    };
    const sm = appIndexScripMaster([...APP_INDEX_ROWS, share]);
    expect(sm.getInstrument('NIFTYIT', 'NSE')).toMatchObject({
      token: '777001',
      isEquity: true,
    });
    expect(sm.getInstrument('NIFTY IT', 'NSE')?.token).toBe('99926008');
  });

  it('follows the token when Angel renames an index', () => {
    const renamed = APP_INDEX_ROWS.map((r) =>
      r.token === '99926008' && r.exch_seg === 'NSE'
        ? { ...r, symbol: 'Nifty Info Tech', name: 'NIFTY INFO TECH' }
        : r,
    );
    const sm = appIndexScripMaster(renamed);
    expect(sm.getInstrument('NIFTYIT', 'NSE')).toMatchObject({
      token: '99926008',
      name: 'NIFTYIT',
      instrumentType: 'AMXIDX',
    });
    // A token that isn't an index row any more is not used.
    const reused = APP_INDEX_ROWS.map((r) =>
      r.token === '99926008' && r.exch_seg === 'NSE'
        ? { ...r, symbol: 'X-EQ', name: 'X', instrumenttype: '' }
        : r,
    );
    expect(appIndexScripMaster(reused).getInstrument('NIFTYIT', 'NSE')).toBeNull();
  });

  it('lights up a missing index if Angel adds it under NSE’s short name', () => {
    const added: RawScripMasterEntry = {
      ...APP_INDEX_ROWS.find((r) => r.token === '99926008')!,
      token: '99926999',
      symbol: 'Nifty Healthcare',
      name: 'NIFTY HEALTHCARE',
    };
    const sm = appIndexScripMaster([...APP_INDEX_ROWS, added]);
    expect(sm.getInstrument('NIFTYHEALTHCARE', 'NSE')).toMatchObject({
      token: '99926999',
      name: 'NIFTYHEALTHCARE',
    });
  });

  it('counts the aliases in stats()', () => {
    expect(appIndexScripMaster().stats()).toMatchObject({
      ready: true,
      indexTwins: 6,
      indexAliases: 28,
    });
  });
});
