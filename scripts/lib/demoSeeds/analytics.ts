import { faker } from '@faker-js/faker';
import type { MongoClient } from 'mongodb';
import { between, money, now, pastDate, pick, withIds } from './random';

/** 3. analytics — event tracking / time-series data (great for charts) */

export async function seedAnalytics(client: MongoClient) {
  const db = client.db('analytics');
  console.log('\n📊 Seeding analytics...');

  const pages = [
    '/',
    '/pricing',
    '/features',
    '/docs',
    '/blog',
    '/signup',
    '/login',
    '/dashboard',
    '/settings',
    '/profile',
    '/about',
    '/contact',
    '/changelog'
  ];
  const browsers = ['Chrome', 'Firefox', 'Safari', 'Edge', 'Arc', 'Brave'];
  const devices = ['desktop', 'mobile', 'tablet'];
  const countries = [
    'US',
    'GB',
    'DE',
    'FR',
    'JP',
    'CA',
    'AU',
    'BR',
    'IN',
    'KR',
    'NL',
    'SE',
    'PL',
    'ES',
    'IT'
  ];
  const campaigns = [
    'google_ads',
    'twitter_promo',
    'newsletter',
    'product_hunt',
    'organic',
    'referral',
    'direct',
    'youtube',
    'reddit'
  ];
  const eventTypes = [
    'page_view',
    'click',
    'scroll',
    'form_submit',
    'signup',
    'purchase',
    'error',
    'video_play'
  ];

  // Page views (90 days, many docs — great for time-series charts).
  const pageViews = [];
  for (let dayOffset = 0; dayOffset < 90; dayOffset++) {
    const date = now();
    date.setDate(date.getDate() - dayOffset);
    // More traffic on weekdays, less on weekends
    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
    const dailyViews = between(isWeekend ? 30 : 80, isWeekend ? 80 : 200);

    for (let v = 0; v < dailyViews; v++) {
      const hour = between(0, 23);
      const ts = new Date(date);
      ts.setHours(hour, between(0, 59), between(0, 59));
      pageViews.push({
        page: pick(pages),
        sessionId: faker.string.uuid(),
        userId: Math.random() > 0.4 ? faker.string.uuid() : null,
        browser: pick(browsers),
        device: pick(devices),
        country: pick(countries),
        campaign: Math.random() > 0.6 ? pick(campaigns) : null,
        referrer: Math.random() > 0.5 ? faker.internet.url() : null,
        duration: between(1, 600),
        scrollDepth: between(10, 100),
        timestamp: ts
      });
    }
  }
  for (let i = 0; i < pageViews.length; i += 2000) {
    await db.collection('page_views').insertMany(withIds(pageViews.slice(i, i + 2000)));
  }
  await db.collection('page_views').createIndex({ timestamp: -1 });
  await db.collection('page_views').createIndex({ page: 1, timestamp: -1 });
  await db.collection('page_views').createIndex({ country: 1 });
  await db.collection('page_views').createIndex({ campaign: 1 });
  await db.collection('page_views').createIndex({ device: 1, browser: 1 });

  const events = Array.from({ length: 3000 }, () => {
    const type = pick(eventTypes);
    return {
      type,
      category: pick(['navigation', 'engagement', 'conversion', 'error']),
      page: pick(pages),
      sessionId: faker.string.uuid(),
      userId: Math.random() > 0.3 ? faker.string.uuid() : null,
      properties:
        type === 'purchase'
          ? {
              amount: money(10, 500),
              plan: pick(['monthly', 'annual', 'lifetime']),
              currency: 'USD'
            }
          : type === 'error'
            ? { message: faker.hacker.phrase(), code: pick([400, 403, 404, 500, 502, 503]) }
            : type === 'click'
              ? {
                  element: pick(['button', 'link', 'card', 'nav', 'cta']),
                  text: faker.lorem.words(2)
                }
              : { value: faker.lorem.word() },
      device: pick(devices),
      country: pick(countries),
      timestamp: pastDate(0.25)
    };
  });
  await db.collection('events').insertMany(withIds(events));
  await db.collection('events').createIndex({ type: 1, timestamp: -1 });
  await db.collection('events').createIndex({ category: 1 });
  await db.collection('events').createIndex({ userId: 1 }, { sparse: true });
  await db.collection('events').createIndex({ 'properties.code': 1 }, { sparse: true });

  // Conversion funnel snapshots (daily aggregates — perfect for charts).
  const funnelSteps = [
    'visit',
    'signup_start',
    'email_verified',
    'onboarded',
    'subscribed'
  ] as const;
  const funnelData = [];
  for (let dayOffset = 0; dayOffset < 90; dayOffset++) {
    const date = now();
    date.setDate(date.getDate() - dayOffset);
    date.setHours(0, 0, 0, 0);
    let remaining = between(500, 2000);
    // Cast rather than index signature: the loop below fills every member, and the
    // conversion rate reads two of them by name.
    const steps = {} as Record<(typeof funnelSteps)[number], number>;
    for (const step of funnelSteps) {
      steps[step] = remaining;
      remaining = Math.floor(remaining * (Math.random() * 0.3 + 0.5));
    }
    funnelData.push({
      date,
      steps,
      conversionRate: Math.round((steps.subscribed / steps.visit) * 10000) / 100,
      source: pick(campaigns)
    });
  }
  await db.collection('conversion_funnel').insertMany(withIds(funnelData));
  await db.collection('conversion_funnel').createIndex({ date: -1 });
  await db.collection('conversion_funnel').createIndex({ source: 1 });

  console.log(
    `  page_views: ${pageViews.length}, events: ${events.length}, ` +
      `conversion_funnel: ${funnelData.length}`
  );
}
