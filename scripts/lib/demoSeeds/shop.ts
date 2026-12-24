import type { MongoClient, ObjectId } from 'mongodb';
import { createDemoRandom, DEMO_REF_DATE } from './random';

/**
 * 10. shop — the showcase film's database: eight collections, twelve references, every one of
 * them Verified by a Database Map scan on its own.
 *
 * ## Why it is not `ecommerce`
 *
 * Thirteen scenes, four stills and `demo-queries-mongodb.md` read `ecommerce`, and the `database-map`
 * scene needs one Likely reference and one unindexed one there. A field added to its `orders` or
 * `customers` moves columns those scenes click, and one extra random draw shifts every document
 * after it. So the film's richer structure is a database of its own, seeded LAST and with its own
 * streams (`createDemoRandom`): nothing another scene reads changes by one byte.
 *
 * ## What the scan needs to call every reference Verified
 *
 * `databaseMapScoring.ts` asks for evidence other than the values, 20 values checked (or every
 * document of a smaller target) and 90% of them found. So every reference has a name the scan
 * reads (`nameMatching.ts`), an index on its field, and enough distinct values:
 *
 * - `categories.parentId` is a self reference by its name, and the tree has 20 parents: 4 roots
 *   above 16 groups above 40 leaves. With 3 parents the check would stop at 3 values, Likely.
 * - `customers.referral.customerId` is a self reference too: a `customerId` inside `customers`.
 * - `orders.items.product._id` and `shipments.customer._id` are embedded references, named by
 *   the key above the id.
 *
 * ## The featured chain
 *
 * The newest order is built by hand, so the film can follow it: Maya Lindqvist's order, total
 * 1249.50, which the showcase plants a wrong total on and corrects back. Maya was referred by
 * Tomás Reyes, who was referred by Aiko Tanaka. Its first item is a pair of studio monitor
 * headphones in Headphones, under Audio, under Electronics.
 */

const SHOP_SEED = 7;

/** `68500000` like every demo id, then "Shops" in ASCII, so a shop id never equals another. */
const SHOP_ID_PREFIX = '6850000053686f7073';

const DAY = 86_400_000;

/** Root → group → leaves. 4 roots, 16 groups, 40 leaves: 20 distinct `parentId` values. */
const CATEGORY_TREE: Record<string, Record<string, string[]>> = {
  Electronics: {
    Audio: ['Headphones', 'Speakers', 'Microphones'],
    Computers: ['Laptops', 'Monitors', 'Keyboards'],
    Phones: ['Smartphones', 'Chargers'],
    Cameras: ['Lenses', 'Tripods']
  },
  Home: {
    Kitchen: ['Cookware', 'Knives', 'Coffee'],
    Furniture: ['Chairs', 'Desks'],
    Lighting: ['Lamps', 'Bulbs', 'Smart lights'],
    Bedding: ['Pillows', 'Duvets']
  },
  Outdoors: {
    Camping: ['Tents', 'Sleeping bags', 'Stoves'],
    Cycling: ['Bikes', 'Helmets'],
    Hiking: ['Boots', 'Backpacks', 'Poles'],
    Fishing: ['Rods', 'Reels']
  },
  Office: {
    Stationery: ['Notebooks', 'Pens', 'Planners'],
    Printing: ['Printers', 'Ink'],
    Storage: ['Shelves', 'Boxes'],
    'Desk gear': ['Mats', 'Stands', 'Organisers']
  }
};

/** The noun a product in each leaf is named after, so a tripod is not filed under Tents. */
const LEAF_NOUN: Record<string, string> = {
  Headphones: 'Headphones',
  Speakers: 'Speaker',
  Microphones: 'Microphone',
  Laptops: 'Laptop',
  Monitors: 'Monitor',
  Keyboards: 'Keyboard',
  Smartphones: 'Phone',
  Chargers: 'Charger',
  Lenses: 'Lens',
  Tripods: 'Tripod',
  Cookware: 'Pan',
  Knives: 'Knife',
  Coffee: 'Grinder',
  Chairs: 'Chair',
  Desks: 'Desk',
  Lamps: 'Lamp',
  Bulbs: 'Bulb',
  'Smart lights': 'Light strip',
  Pillows: 'Pillow',
  Duvets: 'Duvet',
  Tents: 'Tent',
  'Sleeping bags': 'Sleeping bag',
  Stoves: 'Stove',
  Bikes: 'Bike',
  Helmets: 'Helmet',
  Boots: 'Boots',
  Backpacks: 'Backpack',
  Poles: 'Trekking poles',
  Rods: 'Rod',
  Reels: 'Reel',
  Notebooks: 'Notebook',
  Pens: 'Pen',
  Planners: 'Planner',
  Printers: 'Printer',
  Ink: 'Ink cartridge',
  Shelves: 'Shelf',
  Boxes: 'Storage box',
  Mats: 'Desk mat',
  Stands: 'Monitor stand',
  Organisers: 'Organiser'
};

const STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'refunded'] as const;
const PAYMENT_METHODS = ['credit_card', 'debit_card', 'paypal', 'apple_pay', 'bank_transfer'];
const TIERS = ['bronze', 'silver', 'gold', 'platinum'];
const CARRIERS = ['UPS', 'FedEx', 'USPS', 'DHL'];

/** Positions in `customers`, so the chain's order (referrer first) is fixed. */
const FEATURED_CUSTOMERS = [
  { index: 3, name: 'Aiko Tanaka', tier: 'platinum', referredBy: null },
  { index: 40, name: 'Tomás Reyes', tier: 'silver', referredBy: 3 },
  { index: 180, name: 'Maya Lindqvist', tier: 'gold', referredBy: 40 }
] as const;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** `Tomás` → `TOMAS`: a referral code is typed, so it keeps to A-Z. */
const codeOf = (name: string, index: number) =>
  `${(name.split(' ')[0] ?? name)
    .normalize('NFD')
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase()}${10 + (index % 90)}`;

export async function seedShop(client: MongoClient) {
  const db = client.db('shop');
  const r = createDemoRandom(SHOP_SEED, SHOP_ID_PREFIX);
  const f = r.faker;
  console.log('\n🛍️  Seeding shop (the showcase: 8 collections, 12 references)...');

  const warehouses = [
    ['NYC-01', 'New York'],
    ['LA-02', 'Los Angeles'],
    ['CHI-03', 'Chicago'],
    ['DAL-04', 'Dallas'],
    ['SEA-05', 'Seattle'],
    ['ATL-06', 'Atlanta']
  ].map(([code, city]) => ({
    _id: r.objectId(),
    code,
    city,
    country: 'US',
    capacity: r.between(20, 80) * 1000
  }));

  const suppliers = Array.from({ length: 24 }, () => ({
    _id: r.objectId(),
    name: f.company.name(),
    country: f.location.countryCode(),
    contact: { name: f.person.fullName(), email: f.internet.email().toLowerCase() },
    rating: round2(3 + r.random() * 2),
    since: f.date.past({ years: 8, refDate: DEMO_REF_DATE })
  }));

  // Categories: a three-level tree.
  type Category = {
    _id: ObjectId;
    name: string;
    slug: string;
    parentId: ObjectId | null;
    level: number;
    sortOrder: number;
    isActive: boolean;
  };
  const categories: Category[] = [];
  const leaves: Category[] = [];
  const category = (name: string, parentId: ObjectId | null, level: number, sortOrder: number) => {
    const doc: Category = {
      _id: r.objectId(),
      name,
      slug: name.toLowerCase().replace(/ /g, '-'),
      parentId,
      level,
      sortOrder,
      isActive: true
    };
    categories.push(doc);
    return doc;
  };
  Object.entries(CATEGORY_TREE).forEach(([rootName, groups], rootOrder) => {
    const root = category(rootName, null, 0, rootOrder);
    Object.entries(groups).forEach(([groupName, leafNames], groupOrder) => {
      const group = category(groupName, root._id, 1, groupOrder);
      leafNames.forEach((leafName, leafOrder) => {
        leaves.push(category(leafName, group._id, 2, leafOrder));
      });
    });
  });
  const leafByName = new Map(leaves.map((leaf) => [leaf.name, leaf]));
  const leafNamed = (name: string) => {
    const leaf = leafByName.get(name);
    if (!leaf) throw new Error(`no leaf category ${name}`);
    return leaf;
  };

  // Suppliers go round in turn, so every one of the 24 is in any sample of 100 products.
  const product = (name: string, leaf: Category, price: number, i: number) => ({
    _id: r.objectId(),
    name,
    sku: `SH${(100000 + i * 7919).toString(36).toUpperCase()}`,
    categoryId: leaf._id,
    supplierId: (suppliers[i % suppliers.length] ?? suppliers[0])?._id,
    price,
    stock: r.between(0, 400),
    rating: { average: round2(2.5 + r.random() * 2.5), count: r.between(0, 1800) },
    tags: r.chance(0.3) ? [r.pick(['sale', 'new', 'bestseller', 'premium'])] : [],
    isActive: r.random() > 0.05,
    createdAt: f.date.past({ years: 2, refDate: DEMO_REF_DATE })
  });
  const headphones = product('Studio monitor headphones', leafNamed('Headphones'), 349, 0);
  const stand = product('Aluminium monitor stand', leafNamed('Stands'), 229.47, 1);
  const products = [headphones, stand];
  for (let i = 2; i < 500; i++) {
    const leaf = r.pick(leaves);
    const noun = LEAF_NOUN[leaf.name] ?? leaf.name;
    products.push(
      product(
        `${f.commerce.productAdjective()} ${f.commerce.productMaterial().toLowerCase()} ${noun.toLowerCase()}`,
        leaf,
        r.money(5, 900),
        i
      )
    );
  }

  // Customers, and who referred whom.
  type Customer = { _id: ObjectId; name: string; [key: string]: unknown };
  const featuredAt = new Map<number, (typeof FEATURED_CUSTOMERS)[number]>(
    FEATURED_CUSTOMERS.map((c) => [c.index, c])
  );
  const customers: Customer[] = [];
  const registeredFrom = DEMO_REF_DATE.getTime() - 3 * 365 * DAY;
  for (let i = 0; i < 240; i++) {
    const featured = featuredAt.get(i);
    const name = featured?.name ?? f.person.fullName();
    const referrerIndex = featured
      ? featured.referredBy
      : i >= 10 && r.chance(0.65)
        ? r.between(0, i - 1)
        : null;
    const referrer = referrerIndex === null ? undefined : customers[referrerIndex];
    const registeredAt = new Date(registeredFrom + i * 3 * DAY + r.between(0, 2 * DAY));
    customers.push({
      _id: r.objectId(),
      name,
      email: `${name
        .normalize('NFD')
        .replace(/[^A-Za-z ]/g, '')
        .toLowerCase()
        .replace(/ /g, '.')}${i}@example.com`,
      tier: featured?.tier ?? r.pick(TIERS),
      // Absent rather than null when nobody referred them: a referral is an event, not a slot.
      ...(referrer
        ? {
            referral: {
              customerId: referrer._id,
              code: codeOf(referrer.name, referrerIndex ?? 0),
              at: registeredAt
            }
          }
        : {}),
      address: { city: f.location.city(), country: f.location.countryCode() },
      totalSpent: r.money(0, 12000),
      orderCount: r.between(0, 60),
      registeredAt,
      lastLoginAt: f.date.recent({ days: 30, refDate: DEMO_REF_DATE })
    });
  }
  const maya = customers[180];
  if (!maya) throw new Error('the featured customer is missing');

  type Item = { product: { _id: ObjectId; name: string }; quantity: number; unitPrice: number };
  const lineOf = (p: (typeof products)[number], quantity: number) => ({
    product: { _id: p._id, name: p.name },
    quantity,
    unitPrice: p.price,
    total: round2(p.price * quantity)
  });
  const ordersFrom = DEMO_REF_DATE.getTime() - 400 * DAY;
  const step = (400 * DAY) / 1500;
  const order = (
    i: number,
    customer: Customer,
    items: ReturnType<typeof lineOf>[],
    status: (typeof STATUSES)[number]
  ) => {
    const subtotal = round2(items.reduce((sum, item) => sum + item.total, 0));
    const tax = round2(subtotal * 0.08);
    const shipping = subtotal > 100 ? 0 : 9.99;
    const createdAt = new Date(ordersFrom + i * step + r.between(0, Math.floor(step) - 1));
    return {
      _id: r.objectId(),
      orderNumber: `SH-${23318 + i}`,
      customerId: customer._id,
      status,
      items,
      subtotal,
      tax,
      shipping,
      total: round2(subtotal + tax + shipping),
      payment: {
        method: r.pick(PAYMENT_METHODS),
        transactionId: f.string.uuid(),
        paidAt:
          status === 'pending' ? null : new Date(createdAt.getTime() + r.between(1, 60) * 60_000)
      },
      shippingAddress: {
        street: f.location.streetAddress(),
        city: f.location.city(),
        state: f.location.state({ abbreviated: true }),
        zip: f.location.zipCode(),
        country: 'US'
      },
      notes: r.chance(0.2) ? f.lorem.sentence() : null,
      createdAt,
      updatedAt: new Date(createdAt.getTime() + r.between(0, 7 * DAY))
    };
  };
  const orders = [];
  for (let i = 0; i < 1499; i++) {
    const items = Array.from({ length: r.between(1, 4) }, () =>
      lineOf(r.pick(products), r.between(1, 3))
    );
    orders.push(order(i, r.pick(customers), items, r.pick([...STATUSES])));
  }
  // The newest order, built by hand: 2 x 349.00 + 2 x 229.47 = 1156.94, plus 8% tax, is 1249.50.
  orders.push(order(1499, maya, [lineOf(headphones, 2), lineOf(stand, 2)], 'delivered'));

  // Reviews: each by the customer of a real order, of a product in it.
  const delivered = orders.filter((o) => o.status === 'delivered');
  const reviews = Array.from({ length: 800 }, () => {
    const o = r.pick(delivered);
    const item = r.pick(o.items as Item[]);
    return {
      _id: r.objectId(),
      productId: item.product._id,
      customerId: o.customerId,
      orderId: o._id,
      rating: r.between(1, 5),
      title: f.lorem.sentence({ min: 3, max: 7 }),
      body: f.lorem.paragraph({ min: 1, max: 3 }),
      helpfulVotes: r.between(0, 120),
      createdAt: new Date(o.createdAt.getTime() + r.between(3, 30) * DAY)
    };
  });

  // Shipments: one for each order that left a warehouse.
  const nameById = new Map(customers.map((c) => [c._id.toHexString(), c.name]));
  const shipments = orders
    .filter((o) => o.status === 'shipped' || o.status === 'delivered')
    .map((o) => {
      const shippedAt = new Date(o.createdAt.getTime() + r.between(1, 3) * DAY);
      return {
        _id: r.objectId(),
        orderId: o._id,
        customer: { _id: o.customerId, name: nameById.get(o.customerId.toHexString()) ?? '' },
        warehouseId: r.pick(warehouses)._id,
        carrier: r.pick(CARRIERS),
        trackingNumber: f.string.alphanumeric({ length: 16, casing: 'upper' }),
        status: o.status === 'delivered' ? 'delivered' : 'in_transit',
        shippedAt,
        deliveredAt:
          o.status === 'delivered' ? new Date(shippedAt.getTime() + r.between(1, 6) * DAY) : null
      };
    });

  await db.collection('warehouses').insertMany(warehouses);
  await db.collection('suppliers').insertMany(suppliers);
  await db.collection('categories').insertMany(categories);
  await db.collection('products').insertMany(products);
  await db.collection('customers').insertMany(customers);
  await db.collection('orders').insertMany(orders);
  await db.collection('reviews').insertMany(reviews);
  await db.collection('shipments').insertMany(shipments);

  // Every reference field is indexed, leading key first: the map's "indexed source" evidence
  // reads only the leading key, and an unindexed reference would be a finding on the film's map.
  await db.collection('warehouses').createIndex({ code: 1 }, { unique: true });
  await db.collection('categories').createIndex({ slug: 1 }, { unique: true });
  await db.collection('categories').createIndex({ parentId: 1, sortOrder: 1 });
  await db.collection('products').createIndex({ sku: 1 }, { unique: true });
  await db.collection('products').createIndex({ categoryId: 1 });
  await db.collection('products').createIndex({ supplierId: 1 });
  await db.collection('customers').createIndex({ email: 1 }, { unique: true });
  await db.collection('customers').createIndex({ 'referral.customerId': 1 });
  await db.collection('orders').createIndex({ orderNumber: 1 }, { unique: true });
  await db.collection('orders').createIndex({ customerId: 1, createdAt: -1 });
  await db.collection('orders').createIndex({ 'items.product._id': 1 });
  await db.collection('orders').createIndex({ status: 1 });
  await db.collection('orders').createIndex({ createdAt: -1 });
  await db.collection('reviews').createIndex({ productId: 1 });
  await db.collection('reviews').createIndex({ customerId: 1 });
  await db.collection('reviews').createIndex({ orderId: 1 });
  await db.collection('shipments').createIndex({ orderId: 1 });
  await db.collection('shipments').createIndex({ 'customer._id': 1 });
  await db.collection('shipments').createIndex({ warehouseId: 1 });

  console.log(
    `  warehouses: ${warehouses.length}, suppliers: ${suppliers.length}, ` +
      `categories: ${categories.length}, products: ${products.length}, ` +
      `customers: ${customers.length}, orders: ${orders.length}, ` +
      `reviews: ${reviews.length}, shipments: ${shipments.length}`
  );
}
