import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseImport, toEntries } from './importer.ts';

const sample = {
  type: 'fft-import',
  v: 1,
  id: 'test-1',
  date: '2026-09-28',
  items: [
    { meal: 'ontbijt', name: 'Magere kwark', brand: 'AH', amount: 250, kcal: 130, e: 22.5, k: 9.5, v: 0.3 },
    { meal: 'lunch', name: 'Bollen wit', brand: 'AH', amount: 50, kcal: 124, portions: 1, portionLabel: '1 bol' },
  ],
};

test('import lezen en omrekenen naar per 100', () => {
  const r = parseImport('Hier is je tekst: ' + JSON.stringify(sample) + ' klaar');
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const entries = toEntries(r.file);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].food.per.kcal, 52);
  assert.equal(entries[0].food.per.e, 9);
  assert.equal(entries[0].grams, 250);
  assert.equal(entries[0].food.id, 'import:magere-kwark-ah');
  assert.equal(entries[1].food.servingG, 50);
  assert.equal(entries[1].food.servingLabel, '1 bol');
});

test('dagtotalen op andere datums', () => {
  const r = parseImport(
    JSON.stringify({
      ...sample,
      items: [{ meal: 'snacks', name: 'Dagtotaal', amount: 100, kcal: 2304, e: 157, summary: true, date: '2026-09-21' }],
    }),
  );
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const [e] = toEntries(r.file);
  assert.equal(e.date, '2026-09-21');
  assert.equal(e.food.id, 'summary:2026-09-21');
  assert.equal(e.summary, true);
  assert.equal(e.food.per.kcal, 2304);
});

test('foute import geeft een duidelijke melding', () => {
  assert.equal(parseImport('').ok, false);
  assert.equal(parseImport('{kapot').ok, false);
  const bad = parseImport(JSON.stringify({ ...sample, items: [{ meal: 'brunch', name: 'x', amount: 1, kcal: 1 }] }));
  assert.equal(bad.ok, false);
});

test('verzadigd vet, suikers, zout en alleen-porties (screenshot zonder gewicht)', () => {
  const r = parseImport(
    JSON.stringify({
      ...sample,
      items: [
        {
          meal: 'diner',
          name: 'Maaltijd van screenshot',
          amount: 100,
          kcal: 1118,
          e: 47.9,
          k: 104,
          v: 56,
          fiber: 8.4,
          satFat: 13,
          sugar: 10,
          salt: 4.03,
          portions: 1,
          portionLabel: '1 portie',
          servingOnly: true,
        },
      ],
    }),
  );
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const [e] = toEntries(r.file);
  assert.equal(e.food.per.kcal, 1118);
  assert.equal(e.food.per.satFat, 13);
  assert.equal(e.food.per.sugar, 10);
  assert.equal(e.food.per.salt, 4.03);
  assert.equal(e.food.servingG, 100);
  assert.equal(e.food.servingOnly, true);
  assert.equal(e.grams, 100);
  // zonder deze velden blijft alles zoals het was
  const [plain] = toEntries(parseImport(JSON.stringify(sample)).ok ? (parseImport(JSON.stringify(sample)) as any).file : null);
  assert.equal(plain.food.per.satFat, undefined);
  assert.equal(plain.food.servingOnly, undefined);
});
