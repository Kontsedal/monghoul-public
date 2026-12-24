/**
 * The documents query results are made of, spelled as EJSON, because that is what a real result is:
 * the sidecar encodes results to Extended JSON for tRPC
 * (`decisions/lightweight-trpc-transformer.md`), so an `_id` arrives as `{$oid: '…'}`. A plain
 * string `_id` would make the views label, sort and copy it as a string. They cover the type badges
 * worth seeing: ObjectId, Date, Decimal128, Long, Int32, Binary, arrays, nested objects, nulls and
 * a missing field.
 */

const oid = (hex: string) => ({ $oid: hex });
const date = (iso: string) => ({ $date: iso });
const decimal = (value: string) => ({ $numberDecimal: value });
const long = (value: string) => ({ $numberLong: value });
/**
 * A plain number, and that IS the point.
 *
 * `mongoSerialization.ts` serialises RELAXED and then restores only `Long`, so an `Int32` or a
 * `Double` reaches the renderer as an ordinary JSON number — `{$numberInt: '1'}` is canonical-mode
 * spelling the app never receives. Kept as a named helper rather than inlined so the three types
 * read alike here and the difference between them is stated once.
 */
const int = (value: number) => value;

/**
 * A UUID, spelled the way the WIRE spells it.
 *
 * `{$uuid: '…'}` is a mongosh shorthand and the driver's EJSON never emits it — a real UUID
 * arrives as binary subtype 4. The fixture said `$uuid` at first and the tree view dutifully
 * rendered it as a plain `Object` with one key, which looks like the type detection failing on a
 * type it handles fine.
 */
const uuid = (base64: string) => ({ $binary: { base64, subType: '04' } });

export type MockDocument = Record<string, unknown>;

/**
 * Deliberately not uniform. `refundedAt` is null on most rows and a date on one, `couponCode` is
 * missing entirely from two, and `items` varies in length — so the table view has a sparse column
 * and a ragged array to render, and the schema analyser has something to infer.
 */
export const ORDERS: MockDocument[] = [
  {
    _id: oid('66c8f1a2e4b0a9f3d1c40a01'),
    orderNumber: 'SO-2026-118402',
    customerId: oid('66a1c40de4b0a9f3d1c40b12'),
    status: 'shipped',
    placedAt: date('2026-08-28T14:22:09.412Z'),
    shippedAt: date('2026-08-29T08:04:51.220Z'),
    refundedAt: null,
    currency: 'EUR',
    total: decimal('284.90'),
    items: [
      { sku: 'KB-71-BLK', name: 'Mechanical Keyboard 71%', qty: int(1), price: decimal('189.00') },
      { sku: 'CB-USB-C-2M', name: 'USB-C Cable 2m', qty: int(2), price: decimal('47.95') }
    ],
    shipping: { country: 'DE', city: 'Leipzig', postalCode: '04109', method: 'dhl-express' },
    tags: ['priority', 'gift-wrap']
  },
  {
    _id: oid('66c8f1a2e4b0a9f3d1c40a02'),
    orderNumber: 'SO-2026-118403',
    customerId: oid('66a1c40de4b0a9f3d1c40b44'),
    status: 'processing',
    placedAt: date('2026-08-29T09:41:33.008Z'),
    shippedAt: null,
    refundedAt: null,
    currency: 'USD',
    total: decimal('1042.00'),
    items: [
      { sku: 'DSP-27-4K', name: '27" 4K Monitor', qty: int(1), price: decimal('899.00') },
      { sku: 'ARM-DUAL', name: 'Dual Monitor Arm', qty: int(1), price: decimal('143.00') }
    ],
    shipping: { country: 'US', city: 'Austin', postalCode: '78701', method: 'ups-ground' },
    couponCode: 'BACKTOWORK10',
    tags: []
  },
  {
    _id: oid('66c8f1a2e4b0a9f3d1c40a03'),
    orderNumber: 'SO-2026-118404',
    customerId: oid('66a1c40de4b0a9f3d1c40b12'),
    status: 'refunded',
    placedAt: date('2026-08-21T18:03:12.771Z'),
    shippedAt: date('2026-08-22T11:19:40.115Z'),
    refundedAt: date('2026-08-27T10:02:00.000Z'),
    currency: 'EUR',
    total: decimal('59.00'),
    items: [{ sku: 'MSE-ERG', name: 'Ergonomic Mouse', qty: int(1), price: decimal('59.00') }],
    shipping: { country: 'FR', city: 'Lyon', postalCode: '69003', method: 'colissimo' },
    refundReason: 'arrived damaged',
    tags: ['support-ticket']
  },
  {
    _id: oid('66c8f1a2e4b0a9f3d1c40a04'),
    orderNumber: 'SO-2026-118405',
    customerId: oid('66a1c40de4b0a9f3d1c40b91'),
    status: 'delivered',
    placedAt: date('2026-08-19T07:55:02.334Z'),
    shippedAt: date('2026-08-19T16:31:12.900Z'),
    refundedAt: null,
    currency: 'GBP',
    total: decimal('412.50'),
    items: [
      { sku: 'CHR-TASK-B', name: 'Task Chair', qty: int(1), price: decimal('380.00') },
      { sku: 'MAT-DESK-XL', name: 'Desk Mat XL', qty: int(1), price: decimal('32.50') }
    ],
    shipping: { country: 'GB', city: 'Bristol', postalCode: 'BS1 4DJ', method: 'royal-mail-48' },
    couponCode: 'FREEMAT',
    tags: ['repeat-customer']
  },
  {
    _id: oid('66c8f1a2e4b0a9f3d1c40a05'),
    orderNumber: 'SO-2026-118406',
    customerId: oid('66a1c40de4b0a9f3d1c40b44'),
    status: 'cancelled',
    placedAt: date('2026-08-30T06:12:44.190Z'),
    shippedAt: null,
    refundedAt: null,
    currency: 'USD',
    total: decimal('0.00'),
    items: [],
    shipping: { country: 'US', city: 'Portland', postalCode: '97205', method: 'ups-ground' },
    cancelledBy: 'customer',
    tags: []
  }
];

export const CUSTOMERS: MockDocument[] = [
  {
    _id: oid('66a1c40de4b0a9f3d1c40b12'),
    email: 'lena.hartmann@example.com',
    name: { first: 'Lena', last: 'Hartmann' },
    country: 'DE',
    tier: 'gold',
    lifetimeValue: decimal('4218.40'),
    orderCount: int(27),
    createdAt: date('2024-02-11T10:03:22.000Z'),
    lastSeenAt: date('2026-08-29T21:14:02.881Z'),
    marketingOptIn: true,
    referredBy: null
  },
  {
    _id: oid('66a1c40de4b0a9f3d1c40b44'),
    email: 'j.okafor@example.com',
    name: { first: 'Jide', last: 'Okafor' },
    country: 'US',
    tier: 'silver',
    lifetimeValue: decimal('1884.00'),
    orderCount: int(11),
    createdAt: date('2025-06-30T16:41:09.000Z'),
    lastSeenAt: date('2026-08-30T06:13:55.204Z'),
    marketingOptIn: false,
    referredBy: oid('66a1c40de4b0a9f3d1c40b12')
  },
  {
    _id: oid('66a1c40de4b0a9f3d1c40b91'),
    email: 'r.mccallister@example.org',
    name: { first: 'Rhona', last: 'McCallister' },
    country: 'GB',
    tier: 'gold',
    lifetimeValue: decimal('7902.15'),
    orderCount: int(44),
    createdAt: date('2023-11-02T08:20:00.000Z'),
    lastSeenAt: date('2026-08-28T12:02:41.007Z'),
    marketingOptIn: true,
    referredBy: null
  }
];

export const PRODUCTS: MockDocument[] = [
  {
    _id: oid('65f0aa12e4b0a9f3d1c4c001'),
    sku: 'KB-71-BLK',
    name: 'Mechanical Keyboard 71%',
    category: 'peripherals',
    price: decimal('189.00'),
    stock: int(412),
    weightGrams: int(780),
    active: true,
    attributes: { layout: 'ISO-DE', switches: 'brown', backlight: true },
    thumbnail: { $binary: { base64: 'iVBORw0KGgoAAAANSUhEUg==', subType: '00' } },
    updatedAt: date('2026-08-14T09:00:00.000Z')
  },
  {
    _id: oid('65f0aa12e4b0a9f3d1c4c002'),
    sku: 'DSP-27-4K',
    name: '27" 4K Monitor',
    category: 'displays',
    price: decimal('899.00'),
    stock: int(38),
    weightGrams: int(6200),
    active: true,
    attributes: { panel: 'IPS', hz: int(60), ports: ['HDMI 2.1', 'DP 1.4', 'USB-C 90W'] },
    updatedAt: date('2026-08-27T15:42:10.000Z')
  },
  {
    _id: oid('65f0aa12e4b0a9f3d1c4c003'),
    sku: 'CHR-TASK-B',
    name: 'Task Chair',
    category: 'furniture',
    price: decimal('380.00'),
    stock: int(0),
    weightGrams: int(18400),
    active: false,
    discontinuedAt: date('2026-07-01T00:00:00.000Z'),
    attributes: { colour: 'black', armrests: '4D' },
    updatedAt: date('2026-07-01T00:00:00.000Z')
  }
];

/**
 * Wide and repetitive on purpose. The chart view needs a categorical field with a handful of
 * values and a numeric one to aggregate; the table view needs enough rows that its virtualiser
 * actually virtualises.
 */
export const EVENTS: MockDocument[] = Array.from({ length: 60 }, (_, i) => {
  // A funnel's shares rather than one name in five: the site's chart grid draws these in a pie,
  // and five equal slices of 20% read as made up. Purchases still fall on every device.
  const names = [
    'page_view',
    'search',
    'page_view',
    'add_to_cart',
    'page_view',
    'purchase',
    'page_view',
    'checkout_start',
    'search',
    'add_to_cart'
  ] as const;
  const countries = ['DE', 'US', 'GB', 'FR', 'NL'] as const;
  const name = names[i % names.length]!;
  const country = countries[(i * 3) % countries.length]!;
  const hour = String(6 + (i % 16)).padStart(2, '0');
  return {
    _id: oid(
      `66c9${String(1000 + i).padStart(4, '0')}e4b0a9f3d1c4e0${String(i % 100).padStart(2, '0')}`
    ),
    name,
    ts: date(`2026-08-${String(24 + (i % 6)).padStart(2, '0')}T${hour}:0${i % 10}:00.000Z`),
    country,
    sessionId: uuid(`PytgAAAAAAAAAAAAAAAA${String(i % 10)}g==`),
    durationMs: int(120 + ((i * 37) % 4800)),
    revenue: name === 'purchase' ? decimal(((i % 9) * 41.5 + 19.9).toFixed(2)) : null,
    device: i % 3 === 0 ? 'mobile' : i % 3 === 1 ? 'desktop' : 'tablet',
    experiments: i % 4 === 0 ? ['checkout-v3'] : []
  };
});

/** Daily totals — the shape the chart stories aggregate over. */
export const DAILY_METRICS: MockDocument[] = Array.from({ length: 30 }, (_, i) => {
  const day = String(1 + i).padStart(2, '0');
  const orders = 180 + Math.round(70 * Math.sin(i / 3.1)) + (i % 7 === 0 ? -60 : 0);
  return {
    _id: oid(`66d0${day}00e4b0a9f3d1c4f0${day}`),
    day: date(`2026-08-${day}T00:00:00.000Z`),
    orders: int(orders),
    revenue: decimal((orders * 84.2).toFixed(2)),
    visitors: long(String(orders * 34 + (i % 5) * 210)),
    conversionRate: Number((orders / (orders * 34 + 1)).toFixed(4)),
    // Organic half the days, paid three in ten, email two: the channel bars differ, as a shop's do.
    channel: (
      [
        'organic',
        'organic',
        'paid',
        'organic',
        'email',
        'paid',
        'organic',
        'paid',
        'organic',
        'email'
      ] as const
    )[i % 10]
  };
});

/** A single document, for the stories that show one record rather than a result set. */
export const SINGLE_ORDER = ORDERS[0] as MockDocument;
