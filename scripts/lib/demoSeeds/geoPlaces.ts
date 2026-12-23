import { faker } from '@faker-js/faker';
import type { MongoClient } from 'mongodb';
import { between, objectId, pastDate, pick, pickN, recentDate, withIds } from './random';

/** 6. geo_places — geospatial data */

export async function seedGeoPlaces(client: MongoClient) {
  const db = client.db('geo_places');
  console.log('\n🗺️  Seeding geo_places...');

  const placeTypes = [
    'restaurant',
    'cafe',
    'hotel',
    'museum',
    'park',
    'gym',
    'hospital',
    'school',
    'library',
    'theater'
  ];
  const priceRanges = ['$', '$$', '$$$', '$$$$'];
  const amenities = [
    'wifi',
    'parking',
    'outdoor_seating',
    'delivery',
    'takeout',
    'wheelchair_accessible',
    'pet_friendly',
    'live_music',
    'reservations',
    'vegan_options'
  ];

  const places = Array.from({ length: 300 }, () => {
    const type = pick(placeTypes);
    return {
      _id: objectId(),
      name:
        type === 'restaurant'
          ? `${faker.person.lastName()}'s ${pick(['Kitchen', 'Bistro', 'Grill', 'Diner', 'Eatery'])}`
          : type === 'cafe'
            ? `${faker.word.adjective()} ${pick(['Coffee', 'Brew', 'Bean', 'Cup', 'Roast'])}`
            : faker.company.name(),
      type,
      location: {
        type: 'Point',
        coordinates: [
          Number.parseFloat(faker.location.longitude({ min: -122.5, max: -122.3 }).toFixed(6)),
          Number.parseFloat(faker.location.latitude({ min: 37.7, max: 37.85 }).toFixed(6))
        ]
      },
      address: {
        street: faker.location.streetAddress(),
        city: 'San Francisco',
        state: 'CA',
        zip: faker.location.zipCode('941##'),
        neighborhood: pick([
          'Mission',
          'SoMa',
          'Castro',
          'Marina',
          'Haight',
          'Richmond',
          'Sunset',
          'Nob Hill',
          'North Beach',
          'Chinatown',
          'Financial District',
          'Tenderloin'
        ])
      },
      contact: {
        phone: faker.phone.number(),
        email: faker.internet.email().toLowerCase(),
        website: Math.random() > 0.3 ? faker.internet.url() : null
      },
      rating: Math.round((Math.random() * 3 + 2) * 10) / 10,
      reviewCount: between(0, 3000),
      priceRange: pick(priceRanges),
      amenities: pickN(amenities, between(1, 6)),
      hours: {
        monday: { open: '08:00', close: '22:00' },
        tuesday: { open: '08:00', close: '22:00' },
        wednesday: { open: '08:00', close: '22:00' },
        thursday: { open: '08:00', close: '23:00' },
        friday: { open: '08:00', close: '00:00' },
        saturday: { open: '09:00', close: '00:00' },
        sunday: Math.random() > 0.2 ? { open: '10:00', close: '20:00' } : null
      },
      photos: Array.from({ length: between(0, 8) }, () => ({
        url: faker.image.url(),
        uploadedBy: faker.person.fullName(),
        uploadedAt: pastDate(1)
      })),
      isVerified: Math.random() > 0.2,
      isPermanentlyClosed: Math.random() > 0.95,
      createdAt: pastDate(3),
      updatedAt: recentDate()
    };
  });
  await db.collection('places').insertMany(withIds(places));
  await db.collection('places').createIndex({ location: '2dsphere' });
  await db.collection('places').createIndex({ type: 1, rating: -1 });
  await db.collection('places').createIndex({ 'address.neighborhood': 1 });
  await db.collection('places').createIndex({ priceRange: 1 });
  await db.collection('places').createIndex({ amenities: 1 });
  await db.collection('places').createIndex({ name: 'text', 'address.street': 'text' });

  console.log(`  places: ${places.length}`);
}
