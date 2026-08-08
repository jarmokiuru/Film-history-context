import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOSSIER_SCHEMA, buildPrompt } from '../server/lib/claude.js';
import { excludePosthumousCredits } from '../server/lib/wikidata.js';

/**
 * Structured outputs reject schemas that use unsupported keywords or leave
 * `additionalProperties` open, and the failure arrives as a 400 at request time
 * rather than at startup. Walking the schema here turns that into a test failure.
 */
const UNSUPPORTED_KEYWORDS = [
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'uniqueItems',
];

function walk(node, path, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node, path);
  if (node.properties) {
    for (const [key, child] of Object.entries(node.properties)) {
      walk(child, `${path}.${key}`, visit);
    }
  }
  if (node.items) walk(node.items, `${path}[]`, visit);
}

test('dossier schema uses only structured-output-supported keywords', () => {
  walk(DOSSIER_SCHEMA, 'root', (node, path) => {
    for (const keyword of UNSUPPORTED_KEYWORDS) {
      assert.ok(
        !(keyword in node),
        `${path} uses "${keyword}", which structured outputs reject`
      );
    }
  });
});

test('every object in the schema is closed and fully required', () => {
  walk(DOSSIER_SCHEMA, 'root', (node, path) => {
    if (node.type !== 'object') return;

    assert.equal(
      node.additionalProperties,
      false,
      `${path} must set additionalProperties: false`
    );

    const declared = Object.keys(node.properties || {}).sort();
    const required = [...(node.required || [])].sort();
    assert.deepEqual(
      required,
      declared,
      `${path} must list every property in "required"`
    );
  });
});

test('every claim-bearing object carries a confidence field', () => {
  const levels = ['documented', 'widely-argued', 'interpretive'];

  for (const key of ['movements', 'ancestors', 'descendants', 'contemporaries', 'techniques', 'trivia']) {
    const item = DOSSIER_SCHEMA.properties[key].items;
    assert.ok(item.properties.confidence, `${key}[] must declare confidence`);
    assert.deepEqual(
      item.properties.confidence.enum,
      levels,
      `${key}[] confidence must use the shared levels`
    );
  }
});

test('prompt carries the facts the model is meant to reason over', () => {
  const prompt = buildPrompt({
    tmdb: {
      title: 'Stalker',
      year: 1979,
      directors: ['Andrei Tarkovsky'],
      cinematographers: ['Georgy Rerberg'],
      countries: ['Soviet Union'],
      genres: ['Science Fiction'],
      keywords: ['zone'],
      overview: 'A guide leads two men into the Zone.',
    },
    wikidata: { basedOn: [{ label: 'Roadside Picnic' }], movement: [] },
    wikipedia: {
      summary: { extract: 'Stalker is a 1979 Soviet film.' },
      sections: [{ heading: 'Production', text: 'Shot on Kodak 5247 stock.' }],
    },
    collaborators: [
      { name: 'Georgy Rerberg', roles: ['cinematographer'], films: [{ title: 'The Mirror', year: 1975 }] },
    ],
    descendants: [{ title: 'Roadside Picnic', year: 1972, relation: 'derivativeWork' }],
  });

  assert.match(prompt, /Andrei Tarkovsky/);
  assert.match(prompt, /Roadside Picnic/);
  assert.match(prompt, /Georgy Rerberg \(cinematographer\) — also: The Mirror \(1975\)/);
  assert.match(prompt, /Kodak 5247/);
  assert.match(prompt, /Wikipedia — Production/);
});

test('drops people who died before the film was made', () => {
  // The real 2001 case: Wikidata credits both Strausses via licensed recordings.
  const people = [
    { name: 'Stanley Kubrick', deathYear: 1999 },
    { name: 'Geoffrey Unsworth', deathYear: 1978 },
    { name: 'Richard Strauss', deathYear: 1949 },
    { name: 'Johann Strauss II', deathYear: 1899 },
    { name: 'György Ligeti', deathYear: 2006 },
  ];

  const kept = excludePosthumousCredits(people, 1968).map((p) => p.name);
  assert.deepEqual(kept, ['Stanley Kubrick', 'Geoffrey Unsworth', 'György Ligeti']);
});

test('keeps the living, and anyone whose death date is unknown', () => {
  const people = [
    { name: 'Christopher Doyle', deathYear: null },
    { name: 'Died the release year', deathYear: 2000 },
  ];
  assert.equal(excludePosthumousCredits(people, 2000).length, 2);
});

test('leaves the list alone when the film year is unknown', () => {
  const people = [{ name: 'Richard Strauss', deathYear: 1949 }];
  assert.equal(excludePosthumousCredits(people, null).length, 1);
});

test('prompt survives sources that returned nothing', () => {
  const prompt = buildPrompt({
    tmdb: null,
    wikidata: { label: 'Some Film', year: 1970 },
    wikipedia: null,
    collaborators: [],
    descendants: [],
  });

  assert.ok(prompt.includes('## The film'));
  assert.ok(!prompt.includes('undefined'));
  assert.ok(!prompt.includes('## Wikipedia'));
});
