import { MODULE_METADATA } from '@nestjs/common/constants';
import { WorkerModule } from './worker.module';

// firebase-admin/auth pulls in an ESM-only package Jest can't load; the
// worker only needs the class as a provider token here.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

/// Modules whose timers or upstream connections must exist exactly once, in
/// the API process. If the worker ever loads one, settlements, square-offs or
/// the Angel One session would run twice.
const API_ONLY = [
  'AppModule',
  'OrdersModule',
  'PortfolioModule',
  'RoomsModule',
  'LeaderboardModule',
  'TicksModule',
  'SmartApiModule',
  'MarketModule',
  'FeedModule',
  'MonitoringModule',
  'AdminModule',
];

function importGraph(root: unknown, seen = new Set<string>()): Set<string> {
  const mod = (root as { module?: unknown })?.module ?? root;
  const name = (mod as { name?: string })?.name;
  if (!name || seen.has(name)) return seen;
  seen.add(name);
  const imports =
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as
      | unknown[]
      | undefined) ?? [];
  for (const child of imports) importGraph(child, seen);
  return seen;
}

describe('newsroom worker', () => {
  it('loads none of the API-only trading modules', () => {
    const graph = importGraph(WorkerModule);
    expect(graph.has('WorkerModule')).toBe(true);
    for (const name of API_ONLY) expect(graph.has(name)).toBe(false);
  });
});
