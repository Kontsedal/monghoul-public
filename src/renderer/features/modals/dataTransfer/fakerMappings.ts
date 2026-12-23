// Hardcoded mapping of MongoDB types to Faker.js methods
// Used to provide intelligent suggestions for data generation

export interface FakerMethodInfo {
  category: string;
  method: string;
  label: string;
  example: string;
}

export interface FakerCategory {
  name: string;
  label: string;
  methods: readonly Omit<FakerMethodInfo, 'category'>[];
}

/**
 * The catalogue, and the ONE place a method's label and example are written.
 *
 * `as const` is what makes the suggestion tables below checkable: it keeps the literal method
 * names in the type, so `FakerRef` can be a union of the pairs that actually exist and a
 * suggestion for a method nobody implemented is a compile error rather than a field that
 * silently generates nothing.
 */
export const FAKER_CATEGORIES = [
  {
    name: 'name',
    label: 'Personal Names',
    methods: [
      { method: 'firstName', label: 'First Name', example: 'John' },
      { method: 'lastName', label: 'Last Name', example: 'Doe' },
      { method: 'findName', label: 'Full Name', example: 'John Doe' },
      { method: 'jobTitle', label: 'Job Title', example: 'Software Engineer' },
      { method: 'prefix', label: 'Name Prefix', example: 'Mr.' },
      { method: 'suffix', label: 'Name Suffix', example: 'Jr.' },
      { method: 'title', label: 'Professional Title', example: 'Dr.' },
      { method: 'jobDescriptor', label: 'Job Descriptor', example: 'Lead' },
      { method: 'jobArea', label: 'Job Area', example: 'Implementation' },
      { method: 'jobType', label: 'Job Type', example: 'Manager' }
    ]
  },
  {
    name: 'internet',
    label: 'Internet & Email',
    methods: [
      {
        method: 'email',
        label: 'Email Address',
        example: 'john.doe@example.com'
      },
      { method: 'userName', label: 'Username', example: 'john_doe123' },
      { method: 'password', label: 'Password', example: 'aB3$dEfG' },
      { method: 'url', label: 'Website URL', example: 'https://example.com' },
      { method: 'domainName', label: 'Domain Name', example: 'example.com' },
      { method: 'ip', label: 'IP Address', example: '192.168.1.1' },
      { method: 'ipv6', label: 'IPv6 Address', example: '2001:0db8::1' },
      { method: 'userAgent', label: 'User Agent', example: 'Mozilla/5.0...' },
      { method: 'color', label: 'Hex Color', example: '#ff5733' },
      { method: 'mac', label: 'MAC Address', example: '00:1B:44:11:3A:B7' },
      { method: 'protocol', label: 'Protocol', example: 'https' }
    ]
  },
  {
    name: 'address',
    label: 'Location & Address',
    methods: [
      {
        method: 'streetAddress',
        label: 'Street Address',
        example: '123 Main St'
      },
      { method: 'city', label: 'City', example: 'New York' },
      { method: 'state', label: 'State', example: 'California' },
      { method: 'country', label: 'Country', example: 'United States' },
      { method: 'zipCode', label: 'ZIP Code', example: '90210' },
      { method: 'latitude', label: 'Latitude', example: '37.7749' },
      { method: 'longitude', label: 'Longitude', example: '-122.4194' },
      { method: 'countryCode', label: 'Country Code', example: 'US' },
      { method: 'cityPrefix', label: 'City Prefix', example: 'North' },
      { method: 'citySuffix', label: 'City Suffix', example: 'town' },
      { method: 'streetName', label: 'Street Name', example: 'Main Street' },
      { method: 'streetSuffix', label: 'Street Suffix', example: 'Avenue' }
    ]
  },
  {
    name: 'phone',
    label: 'Phone Numbers',
    methods: [
      {
        method: 'phoneNumber',
        label: 'Phone Number',
        example: '(555) 123-4567'
      },
      {
        method: 'phoneNumberFormat',
        label: 'Formatted Phone',
        example: '555-123-4567'
      },
      {
        method: 'phoneFormats',
        label: 'Phone Format',
        example: '###-###-####'
      }
    ]
  },
  {
    name: 'company',
    label: 'Company & Business',
    methods: [
      { method: 'companyName', label: 'Company Name', example: 'Acme Corp' },
      { method: 'companySuffix', label: 'Company Suffix', example: 'LLC' },
      {
        method: 'catchPhrase',
        label: 'Catch Phrase',
        example: 'Innovative solutions'
      },
      { method: 'bs', label: 'Business Speak', example: 'synergize platforms' },
      {
        method: 'catchPhraseAdjective',
        label: 'Catchphrase Adjective',
        example: 'Innovative'
      },
      {
        method: 'catchPhraseDescriptor',
        label: 'Catchphrase Descriptor',
        example: 'explicit'
      },
      {
        method: 'catchPhraseNoun',
        label: 'Catchphrase Noun',
        example: 'solutions'
      },
      { method: 'bsAdjective', label: 'BS Adjective', example: 'dynamic' },
      { method: 'bsBuzz', label: 'BS Buzz', example: 'synergize' },
      { method: 'bsNoun', label: 'BS Noun', example: 'platforms' }
    ]
  },
  {
    name: 'commerce',
    label: 'Commerce & Products',
    methods: [
      {
        method: 'productName',
        label: 'Product Name',
        example: 'Ergonomic Chair'
      },
      { method: 'price', label: 'Price', example: '99.99' },
      {
        method: 'productAdjective',
        label: 'Product Adjective',
        example: 'Ergonomic'
      },
      {
        method: 'productMaterial',
        label: 'Product Material',
        example: 'Steel'
      },
      { method: 'product', label: 'Product Type', example: 'Chair' },
      { method: 'color', label: 'Color Name', example: 'Blue' },
      { method: 'department', label: 'Department', example: 'Electronics' }
    ]
  },
  {
    name: 'finance',
    label: 'Finance & Banking',
    methods: [
      { method: 'account', label: 'Account Number', example: '12345678' },
      {
        method: 'accountName',
        label: 'Account Name',
        example: 'Savings Account'
      },
      { method: 'amount', label: 'Amount', example: '1234.56' },
      {
        method: 'transactionType',
        label: 'Transaction Type',
        example: 'deposit'
      },
      { method: 'currencyCode', label: 'Currency Code', example: 'USD' },
      { method: 'currencyName', label: 'Currency Name', example: 'US Dollar' },
      { method: 'currencySymbol', label: 'Currency Symbol', example: '$' },
      {
        method: 'bitcoinAddress',
        label: 'Bitcoin Address',
        example: '1A2B3C...'
      },
      { method: 'iban', label: 'IBAN', example: 'DE89370400440532013000' },
      { method: 'bic', label: 'BIC/SWIFT', example: 'DEUTDEFF' }
    ]
  },
  {
    name: 'lorem',
    label: 'Lorem Ipsum Text',
    methods: [
      { method: 'word', label: 'Single Word', example: 'lorem' },
      {
        method: 'words',
        label: 'Multiple Words',
        example: 'lorem ipsum dolor'
      },
      {
        method: 'sentence',
        label: 'Sentence',
        example: 'Lorem ipsum dolor sit amet.'
      },
      {
        method: 'sentences',
        label: 'Multiple Sentences',
        example: 'Lorem ipsum...'
      },
      {
        method: 'paragraph',
        label: 'Paragraph',
        example: 'Lorem ipsum dolor...'
      },
      {
        method: 'paragraphs',
        label: 'Multiple Paragraphs',
        example: 'Lorem ipsum...'
      },
      { method: 'text', label: 'Random Text', example: 'Lorem ipsum...' },
      {
        method: 'lines',
        label: 'Text Lines',
        example: 'Lorem ipsum\nDolor sit'
      }
    ]
  },
  {
    name: 'datatype',
    label: 'Numbers & Booleans',
    methods: [
      { method: 'number', label: 'Number', example: '42' },
      { method: 'float', label: 'Float Number', example: '3.14159' },
      { method: 'boolean', label: 'Boolean', example: 'true' },
      {
        method: 'uuid',
        label: 'UUID',
        example: '550e8400-e29b-41d4-a716-446655440000'
      },
      { method: 'hexaDecimal', label: 'Hexadecimal', example: '0x1a2b3c' },
      { method: 'json', label: 'JSON Object', example: '{"key": "value"}' }
    ]
  },
  {
    name: 'date',
    label: 'Dates & Times',
    methods: [
      { method: 'past', label: 'Past Date', example: '2023-01-15' },
      { method: 'future', label: 'Future Date', example: '2026-06-20' },
      { method: 'recent', label: 'Recent Date', example: '2025-12-01' },
      { method: 'soon', label: 'Soon Date', example: '2025-12-15' },
      { method: 'month', label: 'Month Name', example: 'January' },
      { method: 'weekday', label: 'Weekday Name', example: 'Monday' }
    ]
  },
  {
    name: 'database',
    label: 'Database IDs',
    methods: [
      {
        method: 'mongodbObjectId',
        label: 'MongoDB ObjectId',
        example: '507f1f77bcf86cd799439011'
      },
      { method: 'column', label: 'Column Name', example: 'id' },
      { method: 'type', label: 'Database Type', example: 'VARCHAR' },
      { method: 'collation', label: 'Collation', example: 'utf8_unicode_ci' },
      { method: 'engine', label: 'Database Engine', example: 'InnoDB' }
    ]
  },
  {
    name: 'random',
    label: 'Random Data',
    methods: [
      { method: 'alphaNumeric', label: 'Alphanumeric', example: 'a1B2c3' },
      { method: 'word', label: 'Random Word', example: 'random' },
      { method: 'words', label: 'Random Words', example: 'random words here' },
      { method: 'locale', label: 'Locale Code', example: 'en_US' }
    ]
  },
  {
    name: 'image',
    label: 'Images & Media',
    methods: [
      {
        method: 'image',
        label: 'Image URL',
        example: 'https://loremflickr.com/640/480'
      },
      {
        method: 'avatar',
        label: 'Avatar URL',
        example: 'https://cloudflare-ipfs.com/ipfs/...'
      },
      {
        method: 'imageUrl',
        label: 'Image URL (Generic)',
        example: 'https://picsum.photos/200'
      },
      { method: 'abstract', label: 'Abstract Image', example: 'https://...' },
      { method: 'animals', label: 'Animal Image', example: 'https://...' },
      { method: 'business', label: 'Business Image', example: 'https://...' },
      { method: 'cats', label: 'Cat Image', example: 'https://...' },
      { method: 'city', label: 'City Image', example: 'https://...' },
      { method: 'food', label: 'Food Image', example: 'https://...' },
      { method: 'nature', label: 'Nature Image', example: 'https://...' },
      { method: 'people', label: 'People Image', example: 'https://...' },
      { method: 'sports', label: 'Sports Image', example: 'https://...' },
      { method: 'transport', label: 'Transport Image', example: 'https://...' }
    ]
  },
  {
    name: 'vehicle',
    label: 'Vehicles',
    methods: [
      { method: 'vehicle', label: 'Vehicle Name', example: 'Toyota Camry' },
      { method: 'manufacturer', label: 'Manufacturer', example: 'Toyota' },
      { method: 'model', label: 'Model', example: 'Camry' },
      { method: 'type', label: 'Vehicle Type', example: 'Sedan' },
      { method: 'fuel', label: 'Fuel Type', example: 'Gasoline' },
      { method: 'vin', label: 'VIN Number', example: '1HGBH41JXMN109186' },
      { method: 'color', label: 'Vehicle Color', example: 'Red' }
    ]
  },
  {
    name: 'music',
    label: 'Music',
    methods: [
      { method: 'genre', label: 'Music Genre', example: 'Rock' },
      { method: 'songName', label: 'Song Name', example: 'Bohemian Rhapsody' }
    ]
  },
  {
    name: 'system',
    label: 'System & Files',
    methods: [
      { method: 'fileName', label: 'File Name', example: 'document.pdf' },
      {
        method: 'commonFileName',
        label: 'Common File Name',
        example: 'file.txt'
      },
      { method: 'mimeType', label: 'MIME Type', example: 'application/pdf' },
      { method: 'commonFileType', label: 'Common File Type', example: 'text' },
      {
        method: 'commonFileExt',
        label: 'Common File Extension',
        example: 'txt'
      },
      { method: 'fileType', label: 'File Type', example: 'video' },
      { method: 'fileExt', label: 'File Extension', example: 'mp4' },
      { method: 'filePath', label: 'File Path', example: '/usr/local/bin' },
      { method: 'semver', label: 'Semantic Version', example: '1.2.3' }
    ]
  },
  {
    name: 'git',
    label: 'Git & Version Control',
    methods: [
      {
        method: 'branch',
        label: 'Branch Name',
        example: 'feature/new-feature'
      },
      {
        method: 'commitEntry',
        label: 'Commit Entry',
        example: 'commit abc123...'
      },
      {
        method: 'commitMessage',
        label: 'Commit Message',
        example: 'Add new feature'
      },
      { method: 'commitSha', label: 'Commit SHA', example: 'abc123def456' },
      { method: 'shortSha', label: 'Short SHA', example: 'abc123' }
    ]
  }
] as const satisfies readonly FakerCategory[];

/**
 * `'<category>.<method>'` for every pair the catalogue actually carries — 128 of them.
 *
 * This is the type the suggestion tables are written in: a reference, not a copy of the label and
 * the example, so the tables cannot drift from the catalogue.
 */
type FakerCategoryEntry = (typeof FAKER_CATEGORIES)[number];

/**
 * The pairs ONE category carries, distributed over the union so each category is matched with
 * its own methods.
 *
 * A key-remapped mapped type is the obvious way to write this and it is wrong: it pairs every
 * category name with every method name in the catalogue, so `'internet.city'` typechecks: a cross
 * product of 2064 members against the 128 real ones.
 */
type RefOf<C> = C extends {
  name: infer N extends string;
  methods: readonly { method: infer M extends string }[];
}
  ? `${N}.${M}`
  : never;

type FakerRef = RefOf<FakerCategoryEntry>;

/** Built once from the catalogue, so a resolved suggestion cannot disagree with the dropdowns. */
const CATALOGUE: ReadonlyMap<string, FakerMethodInfo> = new Map(
  FAKER_CATEGORIES.flatMap((c) =>
    c.methods.map(
      (m) => [`${c.name}.${m.method}`, Object.freeze({ category: c.name, ...m })] as const
    )
  )
);

/**
 * Resolve a reference to the catalogue's own entry.
 *
 * The `throw` is unreachable while `FakerRef` is derived from `FAKER_CATEGORIES` — both sides
 * come from the same literal. It is here rather than a `!` because the thing that would break
 * that guarantee is someone widening the type, and a thrown name is a better answer to that
 * than an `undefined` propagating into a generated document.
 */
function fakerRef(ref: FakerRef): FakerMethodInfo {
  const info = CATALOGUE.get(ref);
  if (!info) throw new Error(`Unknown faker method: ${ref}`);
  return info;
}

// Type-to-faker method suggestions
const TYPE_TO_FAKER_SUGGESTIONS: Record<string, readonly FakerRef[]> = {
  string: [
    'lorem.word',
    'lorem.sentence',
    'name.firstName',
    'name.lastName',
    'internet.email',
    'internet.userName',
    'address.city',
    'company.companyName'
  ],
  number: ['datatype.number', 'datatype.float', 'commerce.price', 'finance.amount'],
  boolean: ['datatype.boolean'],
  Date: ['date.past', 'date.future', 'date.recent'],
  ObjectId: ['database.mongodbObjectId'],
  object: ['datatype.json'],
  array: ['lorem.words']
};

/**
 * Field-name suggestions keyed on the field's own name, so `email` opens on `internet.email` rather
 * than Lorem Ipsum.
 *
 * - Exact name, never a substring: `username` is `internet.userName`, not a first name.
 * - `string` only: other types' suggestions are already specific, and a number gets a range
 *   (`createFieldNode`), which `commerce.price` would replace with a string.
 * - A miss falls through to the type suggestion.
 *
 * Every method is a `FakerRef` into `FAKER_CATEGORIES`, so a misspelt name is a compile error
 * rather than an empty value.
 */
const EMAIL = 'internet.email';
const FIRST_NAME = 'name.firstName';
const LAST_NAME = 'name.lastName';
const FULL_NAME = 'name.findName';
const PHONE = 'phone.phoneNumber';
const AVATAR = 'image.avatar';
const IMAGE_URL = 'image.imageUrl';
const CITY = 'address.city';
const STATE = 'address.state';
const COUNTRY = 'address.country';
const STREET = 'address.streetAddress';
const ZIP = 'address.zipCode';
const PRICE = 'commerce.price';

const NAME_TO_FAKER_SUGGESTION: Record<string, FakerRef> = {
  email: EMAIL,
  mail: EMAIL,
  emailaddress: EMAIL,

  // `name` is a FULL name: on a `customers` document it is the person, and a collection that
  // splits the two spells both of them out.
  firstname: FIRST_NAME,
  givenname: FIRST_NAME,
  lastname: LAST_NAME,
  surname: LAST_NAME,
  familyname: LAST_NAME,
  name: FULL_NAME,
  fullname: FULL_NAME,

  phone: PHONE,
  tel: PHONE,
  telephone: PHONE,
  phonenumber: PHONE,
  mobile: PHONE,

  // `avatar` is a face; a bare `image` or `photo` is any picture.
  avatar: AVATAR,
  image: IMAGE_URL,
  photo: IMAGE_URL,
  picture: IMAGE_URL,

  city: CITY,
  town: CITY,
  state: STATE,
  province: STATE,
  country: COUNTRY,
  street: STREET,
  streetaddress: STREET,
  zip: ZIP,
  zipcode: ZIP,
  postcode: ZIP,
  postalcode: ZIP,

  // Money, on a STRING field only — see the header. `commerce.price` renders '99.99'.
  price: PRICE,
  amount: PRICE,
  total: PRICE,
  cost: PRICE
};

/**
 * `first_name`, `firstName` and `FirstName` are one key.
 *
 * Dropping the separators rather than splitting on them is what lets one table serve both
 * conventions, which a collection can mix inside a single document.
 */
function normalizeFieldName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * The faker methods to offer for a field, best first — `createFieldNode` takes `[0]` as the
 * default. The modal's own category and method dropdowns are built from `FAKER_CATEGORIES` and
 * are unaffected, so this changes what a field OPENS on and never what it can be set to.
 *
 * `fieldName` is optional because one caller genuinely has no name to give: an ARRAY's element
 * type is chosen for the array, and `tags: string[]` says nothing about what one tag is.
 */
export function getSuggestedFakerMethods(type: string, fieldName?: string): FakerMethodInfo[] {
  const byType = TYPE_TO_FAKER_SUGGESTIONS[type] || TYPE_TO_FAKER_SUGGESTIONS['string']!;
  const byName =
    type === 'string' && fieldName
      ? NAME_TO_FAKER_SUGGESTION[normalizeFieldName(fieldName)]
      : undefined;
  if (!byName) return byType.map(fakerRef);

  // Promoted, not appended: the default is `[0]`, and leaving the type's own list behind it keeps
  // this a superset of the type's suggestions. Comparing REFERENCES rather than category/method
  // pairs cannot half-match, because a reference carries both halves or neither.
  return [byName, ...byType.filter((ref) => ref !== byName)].map(fakerRef);
}
