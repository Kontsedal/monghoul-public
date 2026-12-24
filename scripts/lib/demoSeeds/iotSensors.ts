import { faker } from '@faker-js/faker';
import type { MongoClient } from 'mongodb';
import { between, now, objectId, pastDate, pick, recentDate, withIds } from './random';

/** 5. iot_sensors — IoT / time-series sensor data */

export async function seedIoTSensors(client: MongoClient) {
  const db = client.db('iot_sensors');
  console.log('\n🌡️  Seeding iot_sensors...');

  const locations = [
    { name: 'Building A - Floor 1', lat: 37.7749, lng: -122.4194 },
    { name: 'Building A - Floor 2', lat: 37.775, lng: -122.4195 },
    { name: 'Building B - Warehouse', lat: 37.776, lng: -122.418 },
    { name: 'Building C - Lab', lat: 37.774, lng: -122.42 },
    { name: 'Outdoor - Parking', lat: 37.7735, lng: -122.421 },
    { name: 'Outdoor - Garden', lat: 37.7738, lng: -122.4215 }
  ];
  const sensorTypes = [
    'temperature',
    'humidity',
    'pressure',
    'co2',
    'light',
    'motion',
    'noise'
  ] as const;

  const devices = Array.from({ length: 50 }, (_, i) => {
    const sType = pick([...sensorTypes]);
    const location = pick(locations);
    return {
      _id: objectId(),
      deviceId: `SENSOR-${String(i + 1).padStart(4, '0')}`,
      type: sType,
      model: pick(['DHT22', 'BME280', 'MQ-135', 'TSL2561', 'PIR-01', 'SND-01']),
      location,
      firmware: `v${between(1, 3)}.${between(0, 9)}.${between(0, 20)}`,
      battery: between(10, 100),
      status: pick(['online', 'online', 'online', 'offline', 'maintenance']),
      installedAt: pastDate(2),
      lastSeen: recentDate()
    };
  });
  await db.collection('devices').insertMany(withIds(devices));
  await db.collection('devices').createIndex({ deviceId: 1 }, { unique: true });
  await db.collection('devices').createIndex({ type: 1, status: 1 });
  await db.collection('devices').createIndex({ 'location.name': 1 });

  const readings = [];
  for (const device of devices) {
    // 24 hours of readings, every 5 minutes = 288 per device
    for (let minuteOffset = 0; minuteOffset < 24 * 60; minuteOffset += 5) {
      const ts = now();
      ts.setMinutes(ts.getMinutes() - (24 * 60 - minuteOffset));

      let value: number;
      switch (device.type) {
        case 'temperature':
          value =
            Math.round((20 + Math.sin(minuteOffset / 60) * 5 + (Math.random() - 0.5) * 2) * 10) /
            10;
          break;
        case 'humidity':
          value =
            Math.round((55 + Math.cos(minuteOffset / 80) * 15 + (Math.random() - 0.5) * 5) * 10) /
            10;
          break;
        case 'pressure':
          value =
            Math.round(
              (1013 + Math.sin(minuteOffset / 200) * 10 + (Math.random() - 0.5) * 2) * 10
            ) / 10;
          break;
        case 'co2':
          value = Math.round(400 + Math.random() * 600);
          break;
        case 'light':
          value = Math.round(
            Math.max(0, Math.sin((minuteOffset - 360) / 230) * 800 + (Math.random() - 0.5) * 100)
          );
          break;
        case 'motion':
          value = Math.random() > 0.7 ? 1 : 0;
          break;
        case 'noise':
          value = Math.round((35 + Math.random() * 40) * 10) / 10;
          break;
        default:
          value = Math.random() * 100;
      }

      readings.push({
        deviceId: device._id,
        type: device.type,
        value,
        unit:
          device.type === 'temperature'
            ? '°C'
            : device.type === 'humidity'
              ? '%'
              : device.type === 'pressure'
                ? 'hPa'
                : device.type === 'co2'
                  ? 'ppm'
                  : device.type === 'light'
                    ? 'lux'
                    : device.type === 'noise'
                      ? 'dB'
                      : 'bool',
        quality: Math.random() > 0.02 ? 'good' : pick(['degraded', 'poor']),
        timestamp: ts
      });
    }
  }
  for (let i = 0; i < readings.length; i += 3000) {
    await db.collection('readings').insertMany(withIds(readings.slice(i, i + 3000)));
  }
  await db.collection('readings').createIndex({ deviceId: 1, timestamp: -1 });
  await db.collection('readings').createIndex({ type: 1, timestamp: -1 });
  await db.collection('readings').createIndex({ timestamp: -1 });
  await db.collection('readings').createIndex({ quality: 1 }, { sparse: true });

  const alerts = Array.from({ length: 100 }, () => {
    const device = pick(devices);
    return {
      _id: objectId(),
      deviceId: device._id,
      deviceName: device.deviceId,
      type: device.type,
      severity: pick(['info', 'warning', 'critical']),
      message: pick([
        'Value exceeded upper threshold',
        'Value below lower threshold',
        'Device offline',
        'Battery low',
        'Sensor calibration needed',
        'Unusual reading pattern detected'
      ]),
      value: Math.round(Math.random() * 100 * 10) / 10,
      threshold: Math.round(Math.random() * 80 * 10) / 10,
      acknowledged: Math.random() > 0.4,
      acknowledgedBy: Math.random() > 0.5 ? faker.person.fullName() : null,
      resolvedAt: Math.random() > 0.6 ? recentDate() : null,
      createdAt: pastDate(0.25)
    };
  });
  await db.collection('alerts').insertMany(withIds(alerts));
  await db.collection('alerts').createIndex({ deviceId: 1, createdAt: -1 });
  await db.collection('alerts').createIndex({ severity: 1, acknowledged: 1 });
  await db.collection('alerts').createIndex({ createdAt: -1 });

  console.log(
    `  devices: ${devices.length}, readings: ${readings.length}, alerts: ${alerts.length}`
  );
}
