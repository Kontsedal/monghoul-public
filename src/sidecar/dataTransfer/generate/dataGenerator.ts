import { faker } from '@faker-js/faker';
import { ObjectId } from 'mongodb';
import type {
  DocumentGenerationConfig,
  FieldNode,
  FieldType,
  PrimitiveValueConfig
} from '../../../shared/types';

/**
 * A generated field value: any BSON value the field tree can describe, nested to any depth. It is
 * written to the database or shown as it is, and a caller may read into it.
 */
// biome-ignore lint/suspicious/noExplicitAny: the shape follows the user's field tree, so no static type describes it
export type GeneratedValue = any;

/**
 * Generate a complete document from tree-based configuration.
 *
 * `seq` is the document's index within the run, and it is what makes a field covered by a
 * unique index safe to generate (see `makeUnique`). Callers that generate many documents must
 * pass a value that increases across the whole run (the worker passes `generatedCount + i`, not
 * the index within a batch), because a repeated `seq` is a repeated value.
 */
export function generateDocumentFromTree(
  config: DocumentGenerationConfig,
  seq = 0
): Record<string, GeneratedValue> {
  const doc: Record<string, GeneratedValue> = {};

  for (const field of config.fields) {
    if (!field.enabled) continue;

    const value = generateFieldNodeValue(field, seq);
    if (value !== undefined) {
      doc[field.name] = value;
    }
  }

  return doc;
}

/**
 * Make a generated value unique for the document at `seq`. A random draw cannot promise it
 * (`faker.lorem.word()` has a few hundred words), so each type derives from the position:
 *
 * - strings take a `-<seq>` suffix;
 * - numbers count up from the range's floor, because `value + seq` still collides (5 at seq 3
 *   equals 8 at seq 0);
 * - dates step a millisecond per document;
 * - an ObjectId is already unique, and a boolean cannot be: a unique index on one admits two
 *   documents, which is MongoDB's error to raise.
 */
export function makeUnique(value: unknown, seq: number, node: FieldNode): GeneratedValue {
  if (typeof value === 'string') return value ? `${value}-${seq}` : String(seq);
  if (typeof value === 'number') return (node.valueConfig?.numberRange?.min ?? 0) + seq;
  if (value instanceof Date) return new Date(value.getTime() + seq);
  return value;
}

export function generateFieldNodeValue(node: FieldNode, seq = 0): GeneratedValue {
  if (node.nullProbability > 0 && Math.random() * 100 < node.nullProbability) {
    return null;
  }

  switch (node.type) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'date':
    case 'objectId': {
      const value = generatePrimitiveValue(node.type, node.valueConfig);
      return node.unique ? makeUnique(value, seq, node) : value;
    }

    case 'object':
      return generateObjectValue(node.children || [], seq);

    case 'array':
      return generateArrayFromConfig(node.arrayConfig, seq);

    default:
      return null;
  }
}

export function generatePrimitiveValue(
  type: FieldType,
  config?: PrimitiveValueConfig
): GeneratedValue {
  if (!config) {
    return getDefaultValueForType(type);
  }

  switch (config.mode) {
    case 'literal':
      return parseLiteralValue(config.literalValue || '', type);

    case 'list': {
      if (!config.valueList || config.valueList.length === 0) {
        return getDefaultValueForType(type);
      }
      const randomValue = config.valueList[Math.floor(Math.random() * config.valueList.length)]!;
      return parseLiteralValue(randomValue, type);
    }

    case 'range':
      if (config.numberRange && type === 'number') {
        const { min, max, decimals = 0 } = config.numberRange;
        const value = Math.random() * (max - min) + min;
        return decimals > 0 ? Number(value.toFixed(decimals)) : Math.floor(value);
      }
      return getDefaultValueForType(type);

    case 'faker':
      return generateFakerValueV2(type, config.fakerCategory, config.fakerMethod);

    default:
      return getDefaultValueForType(type);
  }
}

export function generateObjectValue(
  children: FieldNode[],
  seq = 0
): Record<string, GeneratedValue> {
  const obj: Record<string, GeneratedValue> = {};

  for (const child of children) {
    if (!child.enabled) continue;

    const value = generateFieldNodeValue(child, seq);
    if (value !== undefined) {
      obj[child.name] = value;
    }
  }

  return obj;
}

export function generateArrayFromConfig(
  arrayConfig?: FieldNode['arrayConfig'],
  seq = 0
): GeneratedValue[] {
  if (!arrayConfig) return [];

  const {
    minLength,
    maxLength,
    elementType,
    elementValueConfig,
    elementValueConfigByIndex,
    elementChildren,
    nestedArrayConfig,
    closeRing
  } = arrayConfig;
  const length = Math.floor(Math.random() * (maxLength - minLength + 1)) + minLength;
  const array: GeneratedValue[] = [];

  for (let i = 0; i < length; i++) {
    switch (elementType) {
      case 'string':
      case 'number':
      case 'boolean':
      case 'date':
      case 'objectId':
        array.push(
          generatePrimitiveValue(elementType, elementValueConfigByIndex?.[i] ?? elementValueConfig)
        );
        break;

      case 'object':
        array.push(generateObjectValue(elementChildren || [], seq));
        break;

      case 'array':
        array.push(generateArrayFromConfig(nestedArrayConfig, seq));
        break;

      default:
        array.push(null);
    }
  }

  /*
   * The one place an element is not independent of the others.
   *
   * A GeoJSON linear ring has to close (first vertex repeated as the last), and the loop above
   * draws each element on its own. Without the repeat, Mongo refuses the insert with
   * `Loop is not closed`. The repeat is appended rather than folded into the length, so a caller
   * asking for 3 gets 3 distinct vertices and a 4-position ring, the minimum GeoJSON accepts.
   *
   * A copy, not the same reference: a position is an array, and two references to one array in a
   * document mean an edit to either changes both.
   */
  if (closeRing && array.length > 0) {
    const first = array[0];
    array.push(Array.isArray(first) ? [...first] : first);
  }

  return array;
}

function getDefaultValueForType(type: FieldType | string): unknown {
  switch (type) {
    case 'string':
      return '';
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'date':
      return new Date();
    case 'objectId':
      return new ObjectId();
    case 'object':
      return {};
    case 'array':
      return [];
    default:
      return null;
  }
}

function generateFakerValueV2(
  type: FieldType | string,
  category?: string,
  method?: string
): unknown {
  if (!category || !method) {
    return getDefaultValueForType(type);
  }

  try {
    const resolved = resolveFakerMethod(category, method);
    if (!resolved) return getDefaultValueForType(type);

    const { ctx, fn } = resolved;
    const value = fn.call(ctx);

    return convertToType(value, type);
  } catch {
    return getDefaultValueForType(type);
  }
}

function convertToType(value: unknown, type: FieldType | string): unknown {
  switch (type.toLowerCase()) {
    case 'number':
    case 'int32':
    case 'long':
    case 'double':
      if (typeof value === 'string') {
        const num = Number(value);
        return Number.isNaN(num) ? 0 : num;
      }
      return typeof value === 'number' ? value : 0;

    case 'boolean':
      return Boolean(value);

    case 'date':
      if (value instanceof Date) return value;
      try {
        return new Date(value as string | number);
      } catch {
        return new Date();
      }

    case 'objectid':
      if (typeof value === 'string' && value.length === 24) {
        try {
          return new ObjectId(value);
        } catch {
          return new ObjectId();
        }
      }
      return new ObjectId();

    default:
      return value;
  }
}

export function parseLiteralValue(value: string, type: string): GeneratedValue {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  switch (type.toLowerCase()) {
    case 'number':
    case 'int32':
    case 'long':
    case 'double': {
      const num = Number(value);
      return Number.isNaN(num) ? null : num;
    }

    case 'boolean':
      return value.toLowerCase() === 'true' || value === '1';

    case 'date':
      try {
        return new Date(value);
      } catch {
        return new Date();
      }

    case 'objectid':
      try {
        return new ObjectId(value);
      } catch {
        return new ObjectId();
      }

    case 'object':
      try {
        return JSON.parse(value);
      } catch {
        return {};
      }

    case 'array':
      try {
        return JSON.parse(value);
      } catch {
        return value.split(',').map((v) => v.trim());
      }

    default:
      return value;
  }
}

/** Real locale codes, for the catalog's `random.locale` (Faker 10 has no locale generator). */
const LOCALES = [
  'en_US',
  'en_GB',
  'de_DE',
  'fr_FR',
  'es_ES',
  'it_IT',
  'pt_BR',
  'nl_NL',
  'pl_PL',
  'uk_UA',
  'ja_JP',
  'zh_CN'
];

/** A street suffix of the locale's data; the last word of a street for a locale with none. */
function streetSuffix(): string {
  try {
    const suffixes = faker.definitions.location.street_suffix;
    if (suffixes && suffixes.length > 0) return faker.helpers.arrayElement(suffixes);
  } catch {
    // A locale with no location data: Faker throws on the read.
  }
  return faker.location.street().split(' ').at(-1) ?? '';
}

/** The company suffixes Faker 8 drew from for `company.companySuffix`. */
const COMPANY_SUFFIXES = ['Inc', 'and Sons', 'LLC', 'Group'];

/**
 * The catalog's methods that Faker 10 removed, each as a call of Faker 10's own functions.
 *
 * The window's catalog (`fakerMappings.ts`) and every saved generation config name these methods.
 * Faker 10 has no function of that name, so without this table the field would take its type's
 * default (an empty string for `datatype.uuid`, 0 for `datatype.number`). The defaults keep
 * Faker 8's: `number` and `float` up to 99,999, `float` with 2 decimals.
 */
const REMOVED_FAKER_METHODS: Record<string, () => unknown> = {
  'datatype.number': () => faker.number.int({ max: 99_999 }),
  'datatype.float': () => faker.number.float({ max: 99_999, fractionDigits: 2 }),
  'datatype.uuid': () => faker.string.uuid(),
  'datatype.hexaDecimal': () => faker.string.hexadecimal({ length: 6 }),
  'datatype.json': () =>
    JSON.stringify({ [faker.lorem.word()]: faker.lorem.word(), id: faker.number.int(1000) }),
  'internet.color': () => faker.color.rgb(),
  // The locale's suffix words (Avenue, Lane), not a whole street.
  'address.streetSuffix': () => streetSuffix(),
  'company.companySuffix': () => faker.helpers.arrayElement(COMPANY_SUFFIXES),
  'commerce.color': () => faker.color.human(),
  'finance.account': () => faker.finance.accountNumber(),
  'random.alphaNumeric': () => faker.string.alphanumeric(6),
  'random.word': () => faker.word.sample(),
  'random.words': () => faker.word.words(),
  'random.locale': () => faker.helpers.arrayElement(LOCALES),
  'image.image': () => faker.image.url(),
  'image.imageUrl': () => faker.image.url(),
  'git.shortSha': () => faker.git.commitSha({ length: 7 })
};

/** The catalog's image themes: Faker 10 draws a themed picture with `urlLoremFlickr`. */
const IMAGE_THEMES: Record<string, string> = {
  abstract: 'abstract',
  animals: 'animals',
  business: 'business',
  cats: 'cats',
  city: 'city',
  food: 'food',
  nature: 'nature',
  people: 'people',
  sports: 'sports',
  transport: 'transport'
};

/** A Faker method as this file calls it: with no argument. */
type FakerMethod = () => GeneratedValue;

export function resolveFakerMethod(
  categoryName: string,
  methodName: string
): { ctx: unknown; fn: FakerMethod } | null {
  // biome-ignore lint/suspicious/noExplicitAny: a saved config names the category and the method, and Faker has no string index
  const anyFaker: any = faker;

  // 1) Try direct access first
  const directCategory = anyFaker[categoryName];
  if (directCategory && typeof directCategory[methodName] === 'function') {
    return { ctx: directCategory, fn: directCategory[methodName] };
  }

  // A method Faker 10 removed: Faker 10's own functions answer the catalog's name.
  const removed = REMOVED_FAKER_METHODS[`${categoryName}.${methodName}`];
  if (removed) return { ctx: null, fn: removed };
  const theme = categoryName === 'image' ? IMAGE_THEMES[methodName] : undefined;
  if (theme) return { ctx: null, fn: () => faker.image.urlLoremFlickr({ category: theme }) };

  // 2) Map legacy categories to new ones
  const categoryMap: Record<string, string> = {
    name: 'person',
    address: 'location',
    phone: 'phone',
    company: 'company',
    commerce: 'commerce',
    internet: 'internet',
    color: 'color',
    finance: 'finance',
    date: 'date',
    lorem: 'lorem',
    database: 'database',
    git: 'git',
    vehicle: 'vehicle',
    music: 'music',
    system: 'system',
    datatype: 'datatype'
  };

  const mappedCategoryName = categoryMap[categoryName] || categoryName;
  const mappedCategory = anyFaker[mappedCategoryName];

  // Legacy method mappings per category
  const mapMethod = (cat: string, method: string): string | undefined => {
    switch (cat) {
      case 'person': {
        const m: Record<string, string> = {
          findName: 'fullName',
          title: 'jobTitle',
          jobTitle: 'jobTitle',
          prefix: 'prefix',
          suffix: 'suffix',
          firstName: 'firstName',
          lastName: 'lastName'
        };
        return m[method];
      }
      case 'internet': {
        const m: Record<string, string> = {
          userName: 'username',
          domainName: 'domainName',
          url: 'url',
          email: 'email',
          ip: 'ip',
          ipv6: 'ipv6',
          userAgent: 'userAgent',
          color: 'color',
          mac: 'mac',
          protocol: 'protocol'
        };
        return m[method];
      }
      case 'location': {
        const m: Record<string, string> = {
          streetAddress: 'streetAddress',
          city: 'city',
          state: 'state',
          country: 'country',
          zipCode: 'zipCode',
          postalCode: 'postalCode',
          latitude: 'latitude',
          longitude: 'longitude',
          countryCode: 'countryCode',
          cityPrefix: 'city',
          citySuffix: 'city',
          streetName: 'street',
          streetSuffix: 'streetSuffix'
        };
        return m[method];
      }
      case 'phone': {
        const m: Record<string, string> = {
          phoneNumber: 'number',
          phoneNumberFormat: 'number',
          phoneFormats: 'number'
        };
        return m[method];
      }
      case 'company': {
        const m: Record<string, string> = {
          companyName: 'name',
          companySuffix: 'suffix',
          catchPhrase: 'catchPhrase',
          catchPhraseAdjective: 'catchPhraseAdjective',
          catchPhraseDescriptor: 'catchPhraseDescriptor',
          catchPhraseNoun: 'catchPhraseNoun',
          bs: 'buzzPhrase',
          bsAdjective: 'buzzAdjective',
          bsBuzz: 'buzzVerb',
          bsNoun: 'buzzNoun'
        };
        return m[method];
      }
      case 'commerce': {
        const m: Record<string, string> = {
          productName: 'productName',
          price: 'price',
          department: 'department',
          productAdjective: 'productAdjective',
          productMaterial: 'productMaterial',
          product: 'product',
          productDescription: 'productDescription'
        };
        return m[method];
      }
      case 'color': {
        const m: Record<string, string> = {
          color: 'human',
          rgb: 'rgb',
          space: 'space',
          cssSupportedFunction: 'cssSupportedFunction'
        };
        return m[method];
      }
      case 'finance': {
        const m: Record<string, string> = {
          accountName: 'accountName',
          accountNumber: 'accountNumber',
          routingNumber: 'routingNumber',
          amount: 'amount',
          currencyCode: 'currencyCode',
          currencyName: 'currencyName',
          bitcoinAddress: 'bitcoinAddress',
          ethereumAddress: 'ethereumAddress',
          iban: 'iban',
          bic: 'bic'
        };
        return m[method];
      }
      case 'date': {
        const m: Record<string, string> = {
          past: 'past',
          future: 'future',
          between: 'between',
          recent: 'recent',
          soon: 'soon',
          month: 'month',
          weekday: 'weekday'
        };
        return m[method];
      }
      case 'lorem': {
        const m: Record<string, string> = {
          word: 'word',
          words: 'words',
          sentence: 'sentence',
          sentences: 'sentences',
          paragraph: 'paragraph',
          paragraphs: 'paragraphs',
          slug: 'slug'
        };
        return m[method];
      }
      default:
        return undefined;
    }
  };

  let mappedMethodName = methodName;
  if (mappedCategory) {
    const maybe = mapMethod(mappedCategoryName, methodName);
    if (maybe) mappedMethodName = maybe;

    if (typeof mappedCategory[mappedMethodName] === 'function') {
      return { ctx: mappedCategory, fn: mappedCategory[mappedMethodName] };
    }

    // Special fallbacks
    if (
      mappedCategoryName === 'location' &&
      methodName === 'zipCode' &&
      typeof mappedCategory['postalCode'] === 'function'
    ) {
      return { ctx: mappedCategory, fn: mappedCategory['postalCode'] };
    }

    if (
      mappedCategoryName === 'color' &&
      methodName === 'color' &&
      typeof mappedCategory['human'] === 'function'
    ) {
      return { ctx: mappedCategory, fn: mappedCategory['human'] };
    }
  }

  return null;
}
