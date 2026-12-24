import { faker } from '@faker-js/faker';
import type { MongoClient } from 'mongodb';
import { between, money, objectId, pastDate, pick, pickN, recentDate, withIds } from './random';

/** 1. ecommerce — rich e-commerce dataset */

export async function seedEcommerce(client: MongoClient) {
  const db = client.db('ecommerce');
  console.log('\n📦 Seeding ecommerce...');

  const categoryNames = [
    'Electronics',
    'Clothing',
    'Home & Garden',
    'Books',
    'Sports & Outdoors',
    'Toys & Games',
    'Health & Beauty',
    'Automotive',
    'Food & Beverages',
    'Office Supplies'
  ];
  const categories = categoryNames.map((name, i) => ({
    _id: objectId(),
    name,
    slug: name.toLowerCase().replace(/ & /g, '-').replace(/ /g, '-'),
    description: faker.commerce.productDescription(),
    icon: faker.internet.emoji(),
    sortOrder: i,
    isActive: true,
    createdAt: pastDate(2)
  }));
  await db.collection('categories').insertMany(withIds(categories));
  await db.collection('categories').createIndex({ slug: 1 }, { unique: true });
  await db.collection('categories').createIndex({ isActive: 1, sortOrder: 1 });

  const tags = [
    'sale',
    'new',
    'bestseller',
    'clearance',
    'premium',
    'eco-friendly',
    'limited-edition',
    'handmade'
  ];
  const products = Array.from({ length: 500 }, () => {
    const category = pick(categories);
    const basePrice = money(5, 500);
    const discount = Math.random() > 0.7 ? between(5, 40) : 0;
    return {
      _id: objectId(),
      name: faker.commerce.productName(),
      sku: faker.string.alphanumeric({ length: 8, casing: 'upper' }),
      description: faker.commerce.productDescription(),
      categoryId: category._id,
      categoryName: category.name,
      price: basePrice,
      discountPercent: discount,
      finalPrice: Math.round(basePrice * (1 - discount / 100) * 100) / 100,
      currency: 'USD',
      stock: between(0, 1000),
      tags: pickN(tags, between(0, 3)),
      rating: {
        average: Math.round((Math.random() * 3 + 2) * 10) / 10,
        count: between(0, 2500)
      },
      dimensions: {
        weight: money(0.1, 50),
        width: money(1, 100),
        height: money(1, 100),
        depth: money(1, 100),
        unit: 'cm'
      },
      manufacturer: faker.company.name(),
      isActive: Math.random() > 0.05,
      isFeatured: Math.random() > 0.85,
      images: Array.from({ length: between(1, 5) }, () => ({
        url: faker.image.url(),
        alt: faker.commerce.productName(),
        isPrimary: false
      })),
      metadata: {
        color: faker.color.human(),
        material: faker.commerce.productMaterial()
      },
      createdAt: pastDate(2),
      updatedAt: recentDate()
    };
  });
  // Mark first image as primary
  for (const p of products) {
    const primary = p.images[0];
    if (primary) primary.isPrimary = true;
  }
  await db.collection('products').insertMany(withIds(products));
  await db.collection('products').createIndex({ sku: 1 }, { unique: true });
  await db.collection('products').createIndex({ categoryId: 1, isActive: 1 });
  await db.collection('products').createIndex({ price: 1 });
  await db.collection('products').createIndex({ 'rating.average': -1 });
  await db.collection('products').createIndex({ tags: 1 });
  await db.collection('products').createIndex({ name: 'text', description: 'text' });
  await db.collection('products').createIndex({ createdAt: -1 });
  await db
    .collection('products')
    .createIndex(
      { stock: 1 },
      { partialFilterExpression: { stock: { $lt: 10 } }, name: 'low_stock_idx' }
    );

  const tiers = ['bronze', 'silver', 'gold', 'platinum'] as const;
  const customers = Array.from({ length: 200 }, () => {
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    return {
      _id: objectId(),
      firstName,
      lastName,
      email: faker.internet.email({ firstName, lastName }).toLowerCase(),
      phone: faker.phone.number(),
      avatar: faker.image.avatar(),
      address: {
        street: faker.location.streetAddress(),
        city: faker.location.city(),
        state: faker.location.state({ abbreviated: true }),
        zip: faker.location.zipCode(),
        country: faker.location.countryCode()
      },
      tier: pick([...tiers]),
      totalSpent: money(0, 15000),
      orderCount: between(0, 80),
      isVerified: Math.random() > 0.15,
      preferences: {
        newsletter: Math.random() > 0.4,
        smsAlerts: Math.random() > 0.7,
        preferredCategories: pickN(categoryNames, between(1, 3))
      },
      notes: Math.random() > 0.7 ? faker.lorem.sentence() : null,
      registeredAt: pastDate(3),
      lastLoginAt: recentDate()
    };
  });
  await db.collection('customers').insertMany(withIds(customers));
  await db.collection('customers').createIndex({ email: 1 }, { unique: true });
  await db.collection('customers').createIndex({ tier: 1 });
  await db.collection('customers').createIndex({ 'address.country': 1, 'address.state': 1 });
  await db.collection('customers').createIndex({ totalSpent: -1 });
  await db.collection('customers').createIndex({ registeredAt: -1 });

  const statuses = [
    'pending',
    'confirmed',
    'shipped',
    'delivered',
    'cancelled',
    'refunded'
  ] as const;
  const paymentMethods = [
    'credit_card',
    'debit_card',
    'paypal',
    'apple_pay',
    'bank_transfer'
  ] as const;
  const orders = Array.from({ length: 1500 }, () => {
    const customer = pick(customers);
    const itemCount = between(1, 6);
    const items = Array.from({ length: itemCount }, () => {
      const product = pick(products);
      const qty = between(1, 5);
      return {
        productId: product._id,
        productName: product.name,
        sku: product.sku,
        quantity: qty,
        unitPrice: product.finalPrice,
        total: Math.round(product.finalPrice * qty * 100) / 100
      };
    });
    const subtotal = items.reduce((s, i) => s + i.total, 0);
    const tax = Math.round(subtotal * 0.08 * 100) / 100;
    const shipping = subtotal > 100 ? 0 : 9.99;
    const status = pick([...statuses]);
    const orderDate = pastDate(1);

    return {
      _id: objectId(),
      orderNumber: `ORD-${faker.string.alphanumeric({ length: 8, casing: 'upper' })}`,
      customerId: customer._id,
      customerEmail: customer.email,
      status,
      items,
      subtotal: Math.round(subtotal * 100) / 100,
      tax,
      shipping,
      total: Math.round((subtotal + tax + shipping) * 100) / 100,
      payment: {
        method: pick([...paymentMethods]),
        transactionId: faker.string.uuid(),
        paidAt:
          status !== 'pending' ? new Date(orderDate.getTime() + between(60_000, 3_600_000)) : null
      },
      shippingAddress: {
        street: faker.location.streetAddress(),
        city: faker.location.city(),
        state: faker.location.state({ abbreviated: true }),
        zip: faker.location.zipCode(),
        country: 'US'
      },
      tracking:
        status === 'shipped' || status === 'delivered'
          ? {
              carrier: pick(['UPS', 'FedEx', 'USPS', 'DHL']),
              number: faker.string.alphanumeric(18).toUpperCase()
            }
          : null,
      notes: Math.random() > 0.8 ? faker.lorem.sentence() : null,
      createdAt: orderDate,
      updatedAt: new Date(orderDate.getTime() + between(0, 86_400_000 * 7))
    };
  });
  await db.collection('orders').insertMany(withIds(orders));
  await db.collection('orders').createIndex({ orderNumber: 1 }, { unique: true });
  await db.collection('orders').createIndex({ customerId: 1, createdAt: -1 });
  await db.collection('orders').createIndex({ status: 1 });
  await db.collection('orders').createIndex({ createdAt: -1 });
  await db.collection('orders').createIndex({ 'payment.method': 1 });
  await db.collection('orders').createIndex({ total: -1 });

  const reviews = Array.from({ length: 800 }, () => {
    const product = pick(products);
    const customer = pick(customers);
    return {
      _id: objectId(),
      productId: product._id,
      productName: product.name,
      customerId: customer._id,
      customerName: `${customer.firstName} ${customer.lastName}`,
      rating: between(1, 5),
      title: faker.lorem.sentence({ min: 3, max: 8 }),
      body: faker.lorem.paragraph({ min: 1, max: 4 }),
      pros:
        Math.random() > 0.3
          ? Array.from({ length: between(1, 3) }, () => faker.lorem.words(3))
          : [],
      cons:
        Math.random() > 0.5
          ? Array.from({ length: between(1, 2) }, () => faker.lorem.words(3))
          : [],
      isVerifiedPurchase: Math.random() > 0.3,
      helpfulVotes: between(0, 150),
      images:
        Math.random() > 0.8 ? Array.from({ length: between(1, 3) }, () => faker.image.url()) : [],
      createdAt: pastDate(1)
    };
  });
  await db.collection('reviews').insertMany(withIds(reviews));
  await db.collection('reviews').createIndex({ productId: 1, createdAt: -1 });
  // No index on `customerId`, on purpose: the Database Map lists "Reference without an index"
  // for it, and its video follows that finding into Create Index.
  await db.collection('reviews').createIndex({ rating: 1 });

  const inventoryLogs = Array.from({ length: 600 }, (_, i) => {
    const product = pick(products);
    const type = pick(['restock', 'sale', 'return', 'adjustment', 'damage']);
    return {
      productId: product._id,
      sku: product.sku,
      type,
      // The order a sale or a return came from. `source` names no collection, so the Database
      // Map finds this reference by its values alone and calls it Likely until someone confirms
      // it: the one relationship in the demo that asks for a person's word. Chosen by position,
      // not by `pick`, so the random sequence every later document is drawn from is unchanged.
      ...(type === 'sale' || type === 'return'
        ? { source: orders[(i * 37) % orders.length]?._id }
        : {}),
      quantityChange: pick([-1, -2, -5, -10, 1, 5, 10, 25, 50, 100]),
      previousStock: between(0, 500),
      warehouse: pick(['NYC-01', 'LA-02', 'CHI-03', 'DAL-04', 'SEA-05']),
      timestamp: pastDate(0.5)
    };
  });
  await db.collection('inventory_logs').insertMany(withIds(inventoryLogs));
  await db.collection('inventory_logs').createIndex({ productId: 1, timestamp: -1 });
  await db.collection('inventory_logs').createIndex({ type: 1 });
  await db.collection('inventory_logs').createIndex({ warehouse: 1, timestamp: -1 });

  // Validation on products
  await db.command({
    collMod: 'products',
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['name', 'sku', 'price', 'categoryId'],
        properties: {
          name: { bsonType: 'string', minLength: 1, description: 'Product name is required' },
          sku: {
            bsonType: 'string',
            pattern: '^[A-Z0-9]{8}$',
            description: 'SKU must be 8 alphanumeric characters'
          },
          price: { bsonType: 'double', minimum: 0, description: 'Price must be non-negative' },
          stock: { bsonType: 'int', minimum: 0 }
        }
      }
    },
    validationLevel: 'moderate',
    validationAction: 'warn'
  });

  console.log(
    `  categories: ${categories.length}, products: ${products.length}, ` +
      `customers: ${customers.length}, orders: ${orders.length}, ` +
      `reviews: ${reviews.length}, inventory_logs: ${inventoryLogs.length}`
  );
}
