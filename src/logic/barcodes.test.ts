import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codesFor, linkCode, mergeBarcodes, moveLinks, orUndefined, parseBarcodes, prettyCode, resolveBarcode, unlinkCode } from './barcodes.ts';
import type { Food } from './off.ts';

const f = (id: string, name: string, source: Food['source'], barcode?: string): Food => ({
  id,
  name,
  per: { kcal: 23, e: 3, k: 1, v: 0.4 },
  source,
  barcode,
});

const spinazie = f('nevo:430', 'Spinazie rauw', 'nevo');
const kwark = f('eigen:8710400111111', 'Kwark van de markt', 'eigen', '8710400111111');
const offCola = f('off:5449000000996', 'Cola', 'off', '5449000000996');
const foods: Record<string, Food> = { [spinazie.id]: spinazie, [kwark.id]: kwark, [offCola.id]: offCola };

test('één product kan meerdere barcodes hebben, één barcode hoort bij één product', () => {
  let m = linkCode({}, '8710400000001', spinazie.id);
  m = linkCode(m, '8718907000002', spinazie.id);
  assert.equal(resolveBarcode(m, foods, '8710400000001')?.food.id, spinazie.id);
  assert.equal(resolveBarcode(m, foods, '8718907000002')?.food.id, spinazie.id);
  assert.deepEqual(
    codesFor(m, spinazie).map((c) => c.code),
    ['8710400000001', '8718907000002'],
  );
  // dezelfde barcode opnieuw koppelen = verhuizen naar het nieuwe product
  m = linkCode(m, '8710400000001', kwark.id);
  assert.equal(resolveBarcode(m, foods, '8710400000001')?.food.id, kwark.id);
  assert.deepEqual(
    codesFor(m, spinazie).map((c) => c.code),
    ['8718907000002'],
  );
});

test('linkCode weigert rare barcodes en verandert niets als het al zo is', () => {
  const m = linkCode({}, '871', spinazie.id);
  assert.deepEqual(m, {});
  const m2 = linkCode({}, '8710400000001', spinazie.id);
  assert.equal(linkCode(m2, '8710400000001', spinazie.id), m2);
});

test('je eigen koppeling gaat voor een eigen of gescand product met dezelfde barcode', () => {
  const m = linkCode({}, '8710400111111', spinazie.id);
  assert.deepEqual(resolveBarcode(m, foods, '8710400111111'), { food: spinazie, linked: true });
  // zonder koppeling: de oudere manier
  assert.deepEqual(resolveBarcode({}, foods, '8710400111111'), { food: kwark, linked: false });
  assert.deepEqual(resolveBarcode(undefined, foods, '5449000000996'), { food: offCola, linked: false });
  assert.equal(resolveBarcode({}, foods, '1234567890128'), null);
});

test('losgekoppeld blijft losgekoppeld, ook als er een ouder eigen product is', () => {
  let m = linkCode({}, '8710400111111', spinazie.id);
  m = unlinkCode(m, '8710400111111');
  assert.equal(m['8710400111111'], '');
  assert.equal(resolveBarcode(m, foods, '8710400111111'), null);
  assert.deepEqual(codesFor(m, kwark), []);
});

test('koppeling naar een product dat (nog) niet op de telefoon staat valt terug op de oudere manier', () => {
  const m = linkCode({}, '8710400111111', 'eigen:weg');
  assert.deepEqual(resolveBarcode(m, foods, '8710400111111'), { food: kwark, linked: false });
});

test('codesFor toont ook de eigen barcode van een product; die van Open Food Facts is niet los te koppelen', () => {
  assert.deepEqual(codesFor({}, kwark), [{ code: '8710400111111', removable: true }]);
  assert.deepEqual(codesFor({}, offCola), [{ code: '5449000000996', removable: false }]);
  // barcode-veld zonder passend id: de scanner vindt hem niet, dus ook niet tonen
  assert.deepEqual(codesFor({}, f('eigen:abc', 'X', 'eigen', '8710400222222')), []);
});

test('moveLinks: barcodes verhuizen mee naar de aangepaste versie', () => {
  let m = linkCode({}, '8710400000001', spinazie.id);
  m = linkCode(m, '8710400000002', spinazie.id);
  m = linkCode(m, '8710400000003', kwark.id);
  const moved = moveLinks(m, spinazie.id, 'eigen:spinazie2');
  assert.deepEqual(moved, { '8710400000001': 'eigen:spinazie2', '8710400000002': 'eigen:spinazie2', '8710400000003': kwark.id });
  assert.equal(moveLinks(m, 'nevo:999', 'eigen:x'), m);
});

test('parseBarcodes en mergeBarcodes', () => {
  assert.deepEqual(parseBarcodes({ '8710400000001': 'nevo:430', abc: 'x', '8710400000002': 5, '8710400000003': '' }), {
    '8710400000001': 'nevo:430',
    '8710400000003': '',
  });
  assert.deepEqual(parseBarcodes(null), {});
  assert.deepEqual(parseBarcodes(['x']), {});
  const mine = { '1111111111111': 'a', '2222222222222': '' };
  const other = { '2222222222222': 'b', '3333333333333': 'c' };
  assert.deepEqual(mergeBarcodes(mine, other), { '1111111111111': 'a', '2222222222222': '', '3333333333333': 'c' });
  assert.equal(orUndefined({}), undefined);
  assert.deepEqual(orUndefined(mine), mine);
});

test('prettyCode', () => {
  assert.equal(prettyCode('8710400123456'), '8 710400 123456');
  assert.equal(prettyCode('12345670'), '1234 5670');
  assert.equal(prettyCode('012345678905'), '012345678905');
});
