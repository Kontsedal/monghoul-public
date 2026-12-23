import { faker } from '@faker-js/faker';
import type { MongoClient } from 'mongodb';
import { between, now, objectId, pastDate, pick, pickN, recentDate, withIds } from './random';

/** 7. gaming — leaderboards, matches, player profiles */

export async function seedGaming(client: MongoClient) {
  const db = client.db('gaming');
  console.log('\n🎮 Seeding gaming...');

  const ranks = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Master', 'Grandmaster'];
  const heroes = [
    'Warrior',
    'Mage',
    'Archer',
    'Healer',
    'Assassin',
    'Tank',
    'Summoner',
    'Berserker',
    'Paladin',
    'Necromancer',
    'Ranger',
    'Bard'
  ];
  const regions = ['NA', 'EU', 'APAC', 'SA', 'OCE'];

  const players = Array.from({ length: 200 }, () => {
    return {
      _id: objectId(),
      username: faker.internet.username(),
      displayName: faker.internet.displayName(),
      email: faker.internet.email().toLowerCase(),
      avatar: faker.image.avatar(),
      level: between(1, 100),
      xp: between(0, 1_000_000),
      rank: pick(ranks),
      region: pick(regions),
      mainHero: pick(heroes),
      stats: {
        wins: between(0, 2000),
        losses: between(0, 1500),
        draws: between(0, 200),
        kills: between(0, 50000),
        deaths: between(0, 40000),
        assists: between(0, 30000),
        playtime: between(100, 50000) // hours
      },
      inventory: Array.from({ length: between(3, 20) }, () => ({
        itemId: objectId(),
        name: `${faker.color.human()} ${pick(['Sword', 'Shield', 'Helm', 'Armor', 'Ring', 'Amulet', 'Boots', 'Gloves', 'Cape'])}`,
        rarity: pick(['common', 'uncommon', 'rare', 'epic', 'legendary']),
        level: between(1, 50),
        equipped: Math.random() > 0.8
      })),
      achievements: pickN(
        [
          'First Blood',
          'Veteran',
          'Unstoppable',
          'Team Player',
          'Strategist',
          'Speedrunner',
          'Collector',
          'Explorer',
          'Champion',
          'Legend',
          'Marathon',
          'Perfect Game'
        ],
        between(1, 8)
      ),
      isPremium: Math.random() > 0.7,
      isBanned: Math.random() > 0.97,
      lastOnline: recentDate(),
      createdAt: pastDate(3)
    };
  });
  await db.collection('players').insertMany(withIds(players));
  await db.collection('players').createIndex({ username: 1 }, { unique: true });
  await db.collection('players').createIndex({ rank: 1, 'stats.wins': -1 });
  await db.collection('players').createIndex({ region: 1, level: -1 });
  await db.collection('players').createIndex({ mainHero: 1 });
  await db.collection('players').createIndex({ 'stats.playtime': -1 });
  await db.collection('players').createIndex({ xp: -1 });

  const maps = [
    "Summoner's Rift",
    'Shadow Keep',
    'Frozen Tundra',
    'Desert Oasis',
    'Sky Fortress',
    'Volcano Peak'
  ];
  const modes = ['ranked', 'casual', 'tournament', 'practice'];
  const matches = Array.from({ length: 500 }, () => {
    const teamSize = pick([3, 5, 5, 5]);
    const team1 = pickN(players, teamSize);
    const team2 = pickN(
      players.filter((p) => !team1.includes(p)),
      teamSize
    );
    const winner = pick(['team1', 'team2', 'draw']);
    const duration = between(300, 3600);

    return {
      _id: objectId(),
      matchId: faker.string.uuid(),
      mode: pick(modes),
      map: pick(maps),
      duration,
      team1: team1.map((p) => ({
        playerId: p._id,
        username: p.username,
        hero: pick(heroes),
        kills: between(0, 25),
        deaths: between(0, 15),
        assists: between(0, 20),
        damage: between(5000, 80000),
        healing: between(0, 30000),
        score: between(0, 100)
      })),
      team2: team2.map((p) => ({
        playerId: p._id,
        username: p.username,
        hero: pick(heroes),
        kills: between(0, 25),
        deaths: between(0, 15),
        assists: between(0, 20),
        damage: between(5000, 80000),
        healing: between(0, 30000),
        score: between(0, 100)
      })),
      winner,
      server: `${pick(regions).toLowerCase()}-${between(1, 20)}`,
      version: `${between(1, 3)}.${between(0, 12)}.${between(0, 30)}`,
      startedAt: pastDate(0.5),
      endedAt: now()
    };
  });
  await db.collection('matches').insertMany(withIds(matches));
  await db.collection('matches').createIndex({ matchId: 1 }, { unique: true });
  await db.collection('matches').createIndex({ mode: 1, startedAt: -1 });
  await db.collection('matches').createIndex({ 'team1.playerId': 1 });
  await db.collection('matches').createIndex({ 'team2.playerId': 1 });
  await db.collection('matches').createIndex({ map: 1 });
  await db.collection('matches').createIndex({ startedAt: -1 });

  const leaderboard = players
    .filter((p) => !p.isBanned)
    .map((p) => ({
      playerId: p._id,
      username: p.username,
      rank: p.rank,
      region: p.region,
      rating: between(500, 5000),
      wins: p.stats.wins,
      losses: p.stats.losses,
      winRate:
        Math.round((p.stats.wins / Math.max(1, p.stats.wins + p.stats.losses)) * 10000) / 100,
      streak: between(-10, 15),
      season: 'Season 12',
      updatedAt: recentDate()
    }))
    .sort((a, b) => b.rating - a.rating);
  await db.collection('leaderboard').insertMany(withIds(leaderboard));
  await db.collection('leaderboard').createIndex({ rating: -1 });
  await db.collection('leaderboard').createIndex({ region: 1, rating: -1 });
  await db.collection('leaderboard').createIndex({ playerId: 1 }, { unique: true });

  console.log(
    `  players: ${players.length}, matches: ${matches.length}, ` +
      `leaderboard: ${leaderboard.length}`
  );
}
