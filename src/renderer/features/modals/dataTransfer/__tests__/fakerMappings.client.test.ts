/**
 * `getSuggestedFakerMethods` and its field-name table.
 *
 * The defect: every string field opened on Lorem Ipsum, because the suggestion was keyed on the
 * TYPE and never on the field's name — so a schema-seeded `customers` collection previewed
 * `"email": "adversus"` and `"phone": "aspernatur"` on a modal whose whole argument is that it
 * already knows the collection.
 *
 * What these cases defend is the three rules that keep the table a nudge rather than a guess:
 * exact names only, `string` only, and a miss changing nothing. The last one is the important
 * one — it is what makes the table unable to make any field worse than it was.
 */

import {
  FAKER_CATEGORIES,
  getSuggestedFakerMethods
} from '@renderer/features/modals/dataTransfer/fakerMappings';
import { describe, expect, it } from 'vitest';

/** The first suggestion is the one `createFieldNode` writes into a new field. */
const defaultFor = (type: string, name?: string): string => {
  const [first] = getSuggestedFakerMethods(type, name);
  return `${first?.category}.${first?.method}`;
};

describe('getSuggestedFakerMethods', () => {
  describe('the type suggestion, when no name is given', () => {
    it('opens a string on a lorem word, as it always did', () => {
      expect(defaultFor('string')).toBe('lorem.word');
    });

    it('answers an unknown type with the string list rather than nothing', () => {
      expect(getSuggestedFakerMethods('geoPoint')).toEqual(getSuggestedFakerMethods('string'));
    });

    it('keeps every non-string type on its own list', () => {
      expect(defaultFor('Date', 'createdAt')).toBe('date.past');
      expect(defaultFor('ObjectId', 'name')).toBe('database.mongodbObjectId');
      expect(defaultFor('boolean', 'email')).toBe('datatype.boolean');
      expect(defaultFor('number', 'price')).toBe('datatype.number');
    });
  });

  describe('the field name, on a string', () => {
    it.each([
      ['email', 'internet.email'],
      ['mail', 'internet.email'],
      ['firstName', 'name.firstName'],
      ['lastName', 'name.lastName'],
      ['name', 'name.findName'],
      ['phone', 'phone.phoneNumber'],
      ['tel', 'phone.phoneNumber'],
      ['avatar', 'image.avatar'],
      ['photo', 'image.imageUrl'],
      ['city', 'address.city'],
      ['state', 'address.state'],
      ['country', 'address.country'],
      ['street', 'address.streetAddress'],
      ['zip', 'address.zipCode'],
      ['price', 'commerce.price'],
      ['total', 'commerce.price']
    ])('opens %s on %s', (fieldName, expected) => {
      expect(defaultFor('string', fieldName)).toBe(expected);
    });

    it('reads `first_name`, `firstName` and `FirstName` as one name', () => {
      expect(defaultFor('string', 'first_name')).toBe('name.firstName');
      expect(defaultFor('string', 'FirstName')).toBe('name.firstName');
      expect(defaultFor('string', 'FIRST-NAME')).toBe('name.firstName');
    });

    it('matches the whole name and never a part of it', () => {
      // The trap a "contains `name`" test falls into: `username` is not a first name, and
      // `nameOfSomething` is not a name at all.
      expect(defaultFor('string', 'username')).toBe('lorem.word');
      expect(defaultFor('string', 'nickname')).toBe('lorem.word');
      expect(defaultFor('string', 'emailVerified')).toBe('lorem.word');
    });

    it('falls back to the type suggestion on any name it does not know', () => {
      expect(defaultFor('string', 'sku')).toBe('lorem.word');
      expect(getSuggestedFakerMethods('string', 'sku')).toEqual(getSuggestedFakerMethods('string'));
    });

    it('leaves an empty name alone', () => {
      expect(defaultFor('string', '')).toBe('lorem.word');
    });
  });

  describe('what the list still offers', () => {
    it('promotes the name match rather than replacing the list', () => {
      const ids = (list: ReturnType<typeof getSuggestedFakerMethods>): string[] =>
        list.map((s) => `${s.category}.${s.method}`);
      const withName = getSuggestedFakerMethods('string', 'email');
      const byType = getSuggestedFakerMethods('string');

      // `internet.email` is already in the string list, so it MOVED rather than being added:
      // same set of methods, one of them now first.
      expect(withName).toHaveLength(byType.length);
      expect(ids(withName).sort()).toEqual(ids(byType).sort());
      expect(withName[0]?.method).toBe('email');

      // And it is the SAME entry, not a second copy of it: both tables hold references into
      // `FAKER_CATEGORIES`, so there is one label and this can assert on the object.
      expect(withName.map((s) => s.label).sort()).toEqual(byType.map((s) => s.label).sort());
    });

    it('adds the name match when the type list does not carry it', () => {
      const withName = getSuggestedFakerMethods('string', 'phone');
      expect(withName).toHaveLength(getSuggestedFakerMethods('string').length + 1);
      expect(withName.filter((s) => s.method === 'phoneNumber')).toHaveLength(1);
    });
  });

  /**
   * Every suggestion carries the catalogue's OWN label and example, because the dropdowns are
   * built from the catalogue and a suggestion that disagreed with them would be a second answer
   * to a question with one. `FakerRef` makes a wrong METHOD a compile error; nothing in the type
   * system can say the label came from the right place, so it is said here.
   */
  it('carries the catalogue label and example, never a copy of one', () => {
    const catalogue = new Map<string, { label: string; example: string }>(
      FAKER_CATEGORIES.flatMap((c) => c.methods.map((m) => [`${c.name}.${m.method}`, m] as const))
    );
    const everySuggestion = [
      ...['string', 'number', 'boolean', 'Date', 'ObjectId', 'object', 'array'].flatMap((t) =>
        getSuggestedFakerMethods(t)
      ),
      ...['email', 'phone', 'city', 'zip', 'avatar', 'price', 'name'].flatMap((n) =>
        getSuggestedFakerMethods('string', n)
      )
    ];
    expect(everySuggestion.length).toBeGreaterThan(0);
    for (const s of everySuggestion) {
      const entry = catalogue.get(`${s.category}.${s.method}`);
      expect(entry, `${s.category}.${s.method} is not in FAKER_CATEGORIES`).toBeDefined();
      expect(s.label).toBe(entry?.label);
      expect(s.example).toBe(entry?.example);
    }
  });

  /**
   * The one failure mode that produces no value at all rather than a wrong one: the generator
   * resolves `faker[category][method]`, so a method spelled from memory silently generates
   * nothing. Every suggestion has to exist in the catalogue the dropdowns are built from.
   */
  it('only ever suggests a method the generator can resolve', () => {
    const known = new Set(
      FAKER_CATEGORIES.flatMap((c) => c.methods.map((m) => `${c.name}.${m.method}`))
    );
    const names = [
      'email',
      'mail',
      'emailaddress',
      'firstname',
      'givenname',
      'lastname',
      'surname',
      'familyname',
      'name',
      'fullname',
      'phone',
      'tel',
      'telephone',
      'phonenumber',
      'mobile',
      'avatar',
      'image',
      'photo',
      'picture',
      'city',
      'town',
      'state',
      'province',
      'country',
      'street',
      'streetaddress',
      'zip',
      'zipcode',
      'postcode',
      'postalcode',
      'price',
      'amount',
      'total',
      'cost'
    ];

    for (const name of names) {
      const suggestion = defaultFor('string', name);
      expect(known, `${name} suggests ${suggestion}`).toContain(suggestion);
      // And it is a name the table actually answers, so a typo in this list cannot pass by
      // falling through to `lorem.word`.
      expect(suggestion, `${name} fell through to the type default`).not.toBe('lorem.word');
    }
  });
});
