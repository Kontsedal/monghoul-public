import { faker } from '@faker-js/faker';
import type { MongoClient, ObjectId } from 'mongodb';
import { between, now, objectId, pastDate, pick, pickN, recentDate, withIds } from './random';

/** 4. blog_cms — content management with nested documents */

export async function seedBlogCMS(client: MongoClient) {
  const db = client.db('blog_cms');
  console.log('\n📝 Seeding blog_cms...');

  const authors = Array.from({ length: 20 }, () => {
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    return {
      _id: objectId(),
      name: `${firstName} ${lastName}`,
      slug: `${firstName.toLowerCase()}-${lastName.toLowerCase()}`,
      email: faker.internet.email({ firstName, lastName }).toLowerCase(),
      bio: faker.person.bio(),
      avatar: faker.image.avatar(),
      social: {
        twitter: Math.random() > 0.3 ? `@${faker.internet.username()}` : null,
        github: Math.random() > 0.4 ? faker.internet.username() : null,
        linkedin: Math.random() > 0.3 ? faker.internet.url() : null
      },
      role: pick(['admin', 'editor', 'contributor', 'guest']),
      articlesCount: 0,
      joinedAt: pastDate(3)
    };
  });
  await db.collection('authors').insertMany(withIds(authors));
  await db.collection('authors').createIndex({ slug: 1 }, { unique: true });
  await db.collection('authors').createIndex({ email: 1 }, { unique: true });
  await db.collection('authors').createIndex({ role: 1 });

  const tagNames = [
    'JavaScript',
    'TypeScript',
    'React',
    'Node.js',
    'MongoDB',
    'PostgreSQL',
    'Docker',
    'Kubernetes',
    'DevOps',
    'CI/CD',
    'Testing',
    'Performance',
    'Security',
    'API Design',
    'GraphQL',
    'REST',
    'Microservices',
    'Serverless',
    'Machine Learning',
    'Career',
    'Tutorial',
    'Best Practices',
    'Architecture',
    'Open Source',
    'Rust',
    'Go'
  ];
  const dbTags = tagNames.map((name) => ({
    _id: objectId(),
    name,
    slug: name
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-')
      .replace(/-+/g, '-'),
    postCount: 0,
    color: faker.color.rgb()
  }));
  await db.collection('tags').insertMany(withIds(dbTags));
  await db.collection('tags').createIndex({ slug: 1 }, { unique: true });

  const articleStatuses = ['draft', 'review', 'published', 'archived'] as const;
  const articles = Array.from({ length: 150 }, () => {
    const author = pick(authors);
    const postTags = pickN(dbTags, between(1, 5));
    const status = pick([...articleStatuses]);
    const created = pastDate(2);
    const wordCount = between(300, 5000);
    return {
      _id: objectId(),
      title: faker.lorem.sentence({ min: 4, max: 10 }).replace(/\.$/, ''),
      slug: faker.lorem.slug({ min: 3, max: 6 }),
      excerpt: faker.lorem.paragraph(1),
      body: faker.lorem.paragraphs({ min: 3, max: 12 }, '\n\n'),
      authorId: author._id,
      authorName: author.name,
      tags: postTags.map((t) => ({ id: t._id, name: t.name, slug: t.slug })),
      status,
      isFeatured: Math.random() > 0.9,
      coverImage:
        Math.random() > 0.2 ? { url: faker.image.url(), caption: faker.lorem.sentence() } : null,
      seo: {
        metaTitle: faker.lorem.sentence({ min: 4, max: 8 }),
        metaDescription: faker.lorem.sentence({ min: 10, max: 20 }),
        canonicalUrl: Math.random() > 0.8 ? faker.internet.url() : null
      },
      stats: {
        views: between(0, 50000),
        likes: between(0, 500),
        shares: between(0, 200),
        readTime: Math.ceil(wordCount / 250),
        wordCount
      },
      publishedAt: status === 'published' ? faker.date.between({ from: created, to: now() }) : null,
      createdAt: created,
      updatedAt: recentDate()
    };
  });
  await db.collection('articles').insertMany(withIds(articles));
  await db.collection('articles').createIndex({ slug: 1 }, { unique: true });
  await db.collection('articles').createIndex({ authorId: 1, createdAt: -1 });
  await db.collection('articles').createIndex({ 'tags.slug': 1 });
  await db.collection('articles').createIndex({ status: 1, publishedAt: -1 });
  await db.collection('articles').createIndex({ 'stats.views': -1 });
  await db.collection('articles').createIndex({ title: 'text', body: 'text', excerpt: 'text' });

  const comments = [];
  for (const article of articles.filter((a) => a.status === 'published')) {
    const commentCount = between(0, 20);
    const topLevel = Array.from({ length: commentCount }, () => {
      const cId = objectId();
      return {
        _id: cId,
        articleId: article._id,
        parentId: null as ObjectId | null,
        author: {
          name: faker.person.fullName(),
          email: faker.internet.email().toLowerCase(),
          avatar: faker.image.avatar()
        },
        body: faker.lorem.paragraph({ min: 1, max: 3 }),
        likes: between(0, 50),
        isApproved: Math.random() > 0.1,
        createdAt: faker.date.between({ from: article.publishedAt!, to: now() })
      };
    });
    comments.push(...topLevel);

    // Add some replies
    for (const parent of topLevel) {
      if (Math.random() > 0.6) {
        const replyCount = between(1, 4);
        for (let r = 0; r < replyCount; r++) {
          comments.push({
            _id: objectId(),
            articleId: article._id,
            parentId: parent._id,
            author: {
              name: faker.person.fullName(),
              email: faker.internet.email().toLowerCase(),
              avatar: faker.image.avatar()
            },
            body: faker.lorem.paragraph(1),
            likes: between(0, 15),
            isApproved: Math.random() > 0.05,
            createdAt: faker.date.between({ from: parent.createdAt, to: now() })
          });
        }
      }
    }
  }
  if (comments.length > 0) {
    for (let i = 0; i < comments.length; i += 2000) {
      await db.collection('comments').insertMany(withIds(comments.slice(i, i + 2000)));
    }
  }
  await db.collection('comments').createIndex({ articleId: 1, createdAt: -1 });
  await db.collection('comments').createIndex({ parentId: 1 });
  await db.collection('comments').createIndex({ 'author.email': 1 });
  await db.collection('comments').createIndex({ isApproved: 1 });

  // Validation on articles
  await db.command({
    collMod: 'articles',
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['title', 'slug', 'authorId', 'status'],
        properties: {
          title: { bsonType: 'string', minLength: 1 },
          slug: { bsonType: 'string', pattern: '^[a-z0-9-]+$' },
          status: { enum: ['draft', 'review', 'published', 'archived'] }
        }
      }
    },
    validationLevel: 'strict',
    validationAction: 'error'
  });

  console.log(
    `  authors: ${authors.length}, tags: ${dbTags.length}, ` +
      `articles: ${articles.length}, comments: ${comments.length}`
  );
}
