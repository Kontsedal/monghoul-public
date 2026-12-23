/**
 * A large database for the Database Map: 74 collections, in the shape a real one of that size
 * has. One `users` hub that twenty collections reference, a merchants group, a ledger chain,
 * a dozen pairs, and twenty collections that reference nothing, which the rail lists and the map
 * does not draw. It is what the grouped layout, the minimap and the compact boxes are for.
 *
 * Generated, not written out: the numbers are made up, and the map's claim here is its shape. The
 * shop fixture in `databaseMap.ts` is the one whose evidence is written by hand.
 */
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapField,
  DatabaseMapRelationship
} from '@shared/databaseMap/databaseMap';

const AT = '2026-10-31T09:56:00Z';

const COMMON: DatabaseMapField[] = [
  { path: 'status', depth: 0, type: 'string', optional: false },
  { path: 'createdAt', depth: 0, type: 'Date', optional: false },
  { path: 'updatedAt', depth: 0, type: 'Date', optional: true }
];

function collection(name: string, index: number, refs: string[]): DatabaseMapCollection {
  const fields: DatabaseMapField[] = [
    { path: '_id', depth: 0, type: 'ObjectId', optional: false },
    ...refs.map((path) => ({ path, depth: 0, type: 'ObjectId', optional: false })),
    ...COMMON.slice(0, 1 + (index % 3)),
    ...Array.from({ length: index % 5 }, (_, i) => ({
      path: `attr${i + 1}`,
      depth: 0,
      type: i % 2 === 0 ? 'string' : 'number',
      optional: i === 3
    }))
  ];
  const documents = 1000 + ((index * 7919) % 90_000);
  return {
    name,
    kind: 'collection',
    documents,
    avgSize: 400 + (index % 7) * 150,
    dataSize: documents * 600,
    indexCount: 1 + (index % 4),
    sampled: 100,
    status: 'done',
    fields,
    schema: { sampleSize: 100, analyzedAt: AT }
  };
}

let n = 0;
function reference(source: string, path: string, target: string): DatabaseMapRelationship {
  n += 1;
  return {
    id: `large-${n}`,
    source: { collection: source, path },
    target: { collection: target, path: '_id' },
    tier: n % 6 === 0 ? 'likely' : 'verified',
    score: n % 6 === 0 ? 72 : 93,
    evidence: null,
    verdict: null,
    origin: 'scan',
    updatedAt: AT
  };
}

const HUB_SOURCES = [
  'accounts',
  'api_keys',
  'audit_events',
  'carts',
  'devices',
  'kyc_documents',
  'login_attempts',
  'notifications',
  'orders',
  'password_resets',
  'payment_methods',
  'preferences',
  'referrals',
  'reviews',
  'sessions',
  'support_tickets',
  'subscriptions',
  'two_factor',
  'wallets',
  'wishlists'
];
const MERCHANT_SOURCES = ['merchant_users', 'payouts', 'settlements', 'stores', 'terminals'];
const LEDGER = ['ledger_entries', 'ledger_accounts', 'ledger_books'];
const PAIRS: [string, string][] = [
  ['liquidity_bridge_orders', 'liquidity_pools'],
  ['fx_quotes', 'currencies'],
  ['invoice_lines', 'invoices'],
  ['shipment_events', 'shipments'],
  ['campaign_sends', 'campaigns'],
  ['report_runs', 'reports'],
  ['webhook_deliveries', 'webhooks'],
  ['job_runs', 'jobs'],
  ['coupon_redemptions', 'coupons'],
  ['price_changes', 'price_lists'],
  ['translations', 'locales'],
  ['exports', 'export_templates']
];
const LONE = Array.from({ length: 20 }, (_, i) => `archive_${String(i + 1).padStart(2, '0')}`);

const refs = new Map<string, string[]>();
const relationships: DatabaseMapRelationship[] = [];
const link = (source: string, path: string, target: string) => {
  refs.set(source, [...(refs.get(source) ?? []), path]);
  relationships.push(reference(source, path, target));
};
for (const source of HUB_SOURCES) link(source, 'userId', 'users');
for (const source of MERCHANT_SOURCES) link(source, 'merchantId', 'merchants');
link('merchants', 'ownerId', 'users');
link('ledger_entries', 'accountId', 'ledger_accounts');
link('ledger_accounts', 'bookId', 'ledger_books');
link('ledger_entries', 'orderId', 'orders');
for (const [source, target] of PAIRS) link(source, `${target.replace(/s$/, '')}Id`, target);

const names = [
  'users',
  'merchants',
  ...HUB_SOURCES,
  ...MERCHANT_SOURCES,
  ...LEDGER.filter((name) => !HUB_SOURCES.includes(name)),
  ...PAIRS.flat(),
  ...LONE
];
const unique = [...new Set(names)];

export const LARGE_MAP: DatabaseMap = {
  connectionId: 'conn-prod',
  dbName: 'shop',
  collections: unique.map((name, i) => collection(name, i, refs.get(name) ?? [])),
  relationships,
  findings: [],
  scan: {
    id: 'scan-large',
    status: 'finished',
    options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
    startedAt: '2026-10-31T09:54:00Z',
    finishedAt: AT,
    elapsedMs: 120_000,
    progress: { collectionsDone: unique.length, collectionsTotal: unique.length },
    budget: { valuesChecked: 1840, valuesBudget: 2000, commands: 412 },
    found: {
      verified: relationships.filter((r) => r.tier === 'verified').length,
      likely: relationships.filter((r) => r.tier === 'likely').length
    },
    gaps: [],
    remaining: 0
  },
  scannedAt: AT
};
