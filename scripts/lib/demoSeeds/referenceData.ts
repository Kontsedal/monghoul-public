import type { MongoClient } from 'mongodb';
import { now, withIds } from './random';

/** 8. small_datasets — additional small collections for variety */

export async function seedSmallDatasets(client: MongoClient) {
  const db = client.db('reference_data');
  console.log('\n📚 Seeding reference_data...');

  const countryData = [
    {
      code: 'US',
      name: 'United States',
      continent: 'North America',
      population: 331_000_000,
      capital: 'Washington, D.C.',
      languages: ['English'],
      currency: 'USD'
    },
    {
      code: 'GB',
      name: 'United Kingdom',
      continent: 'Europe',
      population: 67_000_000,
      capital: 'London',
      languages: ['English'],
      currency: 'GBP'
    },
    {
      code: 'DE',
      name: 'Germany',
      continent: 'Europe',
      population: 83_000_000,
      capital: 'Berlin',
      languages: ['German'],
      currency: 'EUR'
    },
    {
      code: 'FR',
      name: 'France',
      continent: 'Europe',
      population: 67_000_000,
      capital: 'Paris',
      languages: ['French'],
      currency: 'EUR'
    },
    {
      code: 'JP',
      name: 'Japan',
      continent: 'Asia',
      population: 126_000_000,
      capital: 'Tokyo',
      languages: ['Japanese'],
      currency: 'JPY'
    },
    {
      code: 'CN',
      name: 'China',
      continent: 'Asia',
      population: 1_400_000_000,
      capital: 'Beijing',
      languages: ['Mandarin'],
      currency: 'CNY'
    },
    {
      code: 'IN',
      name: 'India',
      continent: 'Asia',
      population: 1_380_000_000,
      capital: 'New Delhi',
      languages: ['Hindi', 'English'],
      currency: 'INR'
    },
    {
      code: 'BR',
      name: 'Brazil',
      continent: 'South America',
      population: 212_000_000,
      capital: 'Brasilia',
      languages: ['Portuguese'],
      currency: 'BRL'
    },
    {
      code: 'AU',
      name: 'Australia',
      continent: 'Oceania',
      population: 25_000_000,
      capital: 'Canberra',
      languages: ['English'],
      currency: 'AUD'
    },
    {
      code: 'CA',
      name: 'Canada',
      continent: 'North America',
      population: 38_000_000,
      capital: 'Ottawa',
      languages: ['English', 'French'],
      currency: 'CAD'
    },
    {
      code: 'KR',
      name: 'South Korea',
      continent: 'Asia',
      population: 52_000_000,
      capital: 'Seoul',
      languages: ['Korean'],
      currency: 'KRW'
    },
    {
      code: 'MX',
      name: 'Mexico',
      continent: 'North America',
      population: 129_000_000,
      capital: 'Mexico City',
      languages: ['Spanish'],
      currency: 'MXN'
    },
    {
      code: 'NG',
      name: 'Nigeria',
      continent: 'Africa',
      population: 206_000_000,
      capital: 'Abuja',
      languages: ['English', 'Hausa', 'Yoruba', 'Igbo'],
      currency: 'NGN'
    },
    {
      code: 'ZA',
      name: 'South Africa',
      continent: 'Africa',
      population: 59_000_000,
      capital: 'Pretoria',
      languages: ['Afrikaans', 'English', 'Zulu', 'Xhosa'],
      currency: 'ZAR'
    },
    {
      code: 'SE',
      name: 'Sweden',
      continent: 'Europe',
      population: 10_000_000,
      capital: 'Stockholm',
      languages: ['Swedish'],
      currency: 'SEK'
    }
  ];
  await db.collection('countries').insertMany(withIds(countryData));
  await db.collection('countries').createIndex({ code: 1 }, { unique: true });
  await db.collection('countries').createIndex({ continent: 1 });

  const errorCodes = [
    {
      code: 400,
      name: 'Bad Request',
      category: 'client',
      description: 'The server cannot process the request due to a client error'
    },
    {
      code: 401,
      name: 'Unauthorized',
      category: 'client',
      description: 'Authentication is required and has failed or not been provided'
    },
    {
      code: 403,
      name: 'Forbidden',
      category: 'client',
      description: 'The server understood the request but refuses to authorize it'
    },
    {
      code: 404,
      name: 'Not Found',
      category: 'client',
      description: 'The requested resource could not be found'
    },
    {
      code: 405,
      name: 'Method Not Allowed',
      category: 'client',
      description: 'The request method is not supported for the requested resource'
    },
    {
      code: 408,
      name: 'Request Timeout',
      category: 'client',
      description: 'The server timed out waiting for the request'
    },
    {
      code: 409,
      name: 'Conflict',
      category: 'client',
      description: 'The request could not be processed because of conflict in the current state'
    },
    {
      code: 422,
      name: 'Unprocessable Entity',
      category: 'client',
      description: 'The request was well-formed but semantically erroneous'
    },
    {
      code: 429,
      name: 'Too Many Requests',
      category: 'client',
      description: 'The user has sent too many requests in a given amount of time'
    },
    {
      code: 500,
      name: 'Internal Server Error',
      category: 'server',
      description: 'An unexpected condition was encountered'
    },
    {
      code: 502,
      name: 'Bad Gateway',
      category: 'server',
      description: 'The server received an invalid response from the upstream server'
    },
    {
      code: 503,
      name: 'Service Unavailable',
      category: 'server',
      description: 'The server is currently unable to handle the request'
    },
    {
      code: 504,
      name: 'Gateway Timeout',
      category: 'server',
      description: 'The server did not receive a timely response from the upstream server'
    }
  ];
  await db.collection('error_codes').insertMany(withIds(errorCodes));
  await db.collection('error_codes').createIndex({ code: 1 }, { unique: true });
  await db.collection('error_codes').createIndex({ category: 1 });

  // Config (key-value, typical app config collection).
  const config = [
    {
      key: 'app.name',
      value: 'Monghoul Demo',
      type: 'string',
      updatedAt: now(),
      updatedBy: 'system'
    },
    {
      key: 'app.version',
      value: '1.0.0',
      type: 'string',
      updatedAt: now(),
      updatedBy: 'system'
    },
    {
      key: 'app.maintenance',
      value: false,
      type: 'boolean',
      updatedAt: now(),
      updatedBy: 'admin'
    },
    {
      key: 'feature.darkMode',
      value: true,
      type: 'boolean',
      updatedAt: now(),
      updatedBy: 'system'
    },
    {
      key: 'feature.beta',
      value: false,
      type: 'boolean',
      updatedAt: now(),
      updatedBy: 'system'
    },
    {
      key: 'limits.maxUploadSize',
      value: 10_485_760,
      type: 'number',
      updatedAt: now(),
      updatedBy: 'admin'
    },
    {
      key: 'limits.rateLimit',
      value: 100,
      type: 'number',
      updatedAt: now(),
      updatedBy: 'admin'
    },
    {
      key: 'email.smtp.host',
      value: 'smtp.example.com',
      type: 'string',
      updatedAt: now(),
      updatedBy: 'admin'
    },
    {
      key: 'email.smtp.port',
      value: 587,
      type: 'number',
      updatedAt: now(),
      updatedBy: 'admin'
    },
    { key: 'cache.ttl', value: 3600, type: 'number', updatedAt: now(), updatedBy: 'system' }
  ];
  await db.collection('config').insertMany(withIds(config));
  await db.collection('config').createIndex({ key: 1 }, { unique: true });

  console.log(
    `  countries: ${countryData.length}, error_codes: ${errorCodes.length}, config: ${config.length}`
  );
}
