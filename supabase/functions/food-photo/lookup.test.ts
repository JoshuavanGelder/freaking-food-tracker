import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookupPrompt, mergeLookup, parseLookup, plausible, sourcesOf, textOf, tidyItems, toLookup } from './lookup.ts';

const FIRST = {
  titel: 'Big Mac menu',
  onderdelen: [
    { naam: 'Big Mac', zoekterm: 'hamburger', gram: 230, portie: '2 stuks', eenheid: 'g', zekerheid: 'midden', kcal: 240, eiwit: 12, koolhydraten: 19, vet: 13, merk: "McDonald's", aantal: 2 },
    { naam: 'Friet', zoekterm: 'frites bereid', gram: 114, portie: '1 medium', eenheid: 'g', zekerheid: 'midden', kcal: 300, eiwit: 3, koolhydraten: 40, vet: 14, merk: "McDonald's", aantal: 1 },
    { naam: 'Appel', zoekterm: 'appel', gram: 150, portie: '1 stuk', eenheid: 'g', zekerheid: 'hoog', kcal: 52, eiwit: 0.3, koolhydraten: 12, vet: 0.2, merk: '' },
    { naam: 'Reep', zoekterm: 'reep', gram: 50, eenheid: 'g', zekerheid: 'hoog', kcal: 480, eiwit: 6, koolhydraten: 60, vet: 24, merk: 'Mars', etiket: true },
  ],
  verborgen_vet: false,
  opmerking: '',
};

test('alleen merkproducten zonder etiket worden opgezocht', () => {
  const items = toLookup(FIRST);
  assert.deepEqual(items.map((i) => [i.nr, i.naam, i.merk]), [
    [0, 'Big Mac', "McDonald's"],
    [1, 'Friet', "McDonald's"],
  ]);
  const p = lookupPrompt(items);
  assert.match(p, /0\. McDonald's – Big Mac \(2 stuks\)/);
  assert.match(p, /1\. McDonald's – Friet/);
  assert.deepEqual(toLookup(null), []);
  assert.deepEqual(toLookup({ onderdelen: 'x' }), []);
});

test('antwoord van de zoekstap lezen: JSON in tekst, rommel en onmogelijke waarden vallen weg', () => {
  const text = `Hier zijn de waarden:
\`\`\`json
[
  {"nr": 0, "gevonden": true, "kcal": 231, "eiwit": 11.6, "koolhydraten": 19.3, "vet": 11.7, "verzadigd_vet": 4.6, "suikers": 3.9, "zout": 0.95, "vezels": 1.6, "portie_gram": 219, "bron": "mcdonalds.nl"},
  {"nr": 1, "gevonden": false},
  {"nr": 2, "gevonden": true, "kcal": 900, "eiwit": 1, "koolhydraten": 1, "vet": 1},
  {"nr": 3, "kcal": "250,5", "eiwit": "10", "koolhydraten": 30, "vet": 10, "verzadigd_vet": 40}
]
\`\`\``;
  const f = parseLookup(text);
  assert.deepEqual([...f.keys()], [0, 3]);
  assert.equal(f.get(0)!.kcal, 231);
  assert.equal(f.get(0)!.portie_gram, 219);
  assert.equal(f.get(0)!.bron, 'mcdonalds.nl');
  assert.equal(f.get(3)!.kcal, 250.5);
  assert.equal(f.get(3)!.verzadigd_vet, undefined); // meer verzadigd dan vet kan niet
  assert.equal(parseLookup('geen json').size, 0);
  assert.equal(parseLookup('[kapot').size, 0);
  // bron uit de zoekresultaten als de AI er geen noemt
  assert.equal(parseLookup('[{"nr":0,"kcal":100,"eiwit":5,"koolhydraten":15,"vet":2}]', ['ah.nl']).get(0)!.bron, 'ah.nl');
});

test('plausibel: kcal moet passen bij de macro’s', () => {
  assert.equal(plausible({ kcal: 231, eiwit: 11.6, koolhydraten: 19.3, vet: 11.7 }), true);
  assert.equal(plausible({ kcal: 50, eiwit: 20, koolhydraten: 30, vet: 20 }), false);
});

test('opgezochte waarden invullen; aantal × stuksgewicht', () => {
  const found = parseLookup(
    '[{"nr":0,"kcal":231,"eiwit":11.6,"koolhydraten":19.3,"vet":11.7,"verzadigd_vet":4.6,"zout":0.95,"portie_gram":219,"bron":"mcdonalds.nl"},' +
      '{"nr":1,"kcal":323,"eiwit":3.4,"koolhydraten":42,"vet":15.5}]',
  );
  const out = mergeLookup(FIRST, found) as any;
  const [mac, friet, appel] = out.onderdelen;
  assert.equal(mac.kcal, 231);
  assert.equal(mac.verzadigd_vet, 4.6);
  assert.equal(mac.opgezocht, true);
  assert.equal(mac.bron, 'mcdonalds.nl');
  assert.equal(mac.portie_gram, 219);
  assert.equal(mac.gram, 438); // 2 × 219
  assert.equal(friet.kcal, 323);
  assert.equal(friet.gram, 114); // geen stuksgewicht gevonden: schatting blijft
  assert.equal(appel.opgezocht, undefined);
  assert.equal(out.titel, 'Big Mac menu');
  // niets gevonden: onveranderd
  assert.equal(mergeLookup(FIRST, new Map()), FIRST);
});

test('tekst en bronnen uit een Gemini-antwoord', () => {
  const body = {
    candidates: [
      {
        content: { parts: [{ text: '[{"nr":0,' }, { text: '"kcal":1}]' }] },
        groundingMetadata: { groundingChunks: [{ web: { uri: 'https://x', title: 'mcdonalds.nl' } }, { web: { title: 'mcdonalds.nl' } }, { web: { title: 'voedingswaardetabel.nl' } }] },
      },
    ],
  };
  assert.equal(textOf(body), '[{"nr":0,"kcal":1}]');
  assert.deepEqual(sourcesOf(body), ['mcdonalds.nl', 'voedingswaardetabel.nl']);
  assert.equal(textOf(null), '');
  assert.deepEqual(sourcesOf({}), []);
});

test('eerste stap netjes: aantal × stuksgewicht, onmogelijke extra waarden begrensd', () => {
  const out = tidyItems({
    titel: 'Mac',
    onderdelen: [
      { naam: 'Single Big Tasty', gram: 330, merk: "McDonald's", aantal: 1, portie_gram: 286, kcal: 234, eiwit: 12.6, koolhydraten: 13.3, vet: 14.3, verzadigd_vet: 6.1, suikers: 3, zout: 0.9 },
      { naam: 'Chicken McNuggets', gram: 100, merk: "McDonald's", aantal: 2, portie_gram: 109, kcal: 243, eiwit: 15, koolhydraten: 16, vet: 13, verzadigd_vet: 20, suikers: 30 },
      { naam: 'Cola', gram: 400, merk: 'Coca-Cola', aantal: 0, portie_gram: 400, kcal: 42, eiwit: 0, koolhydraten: 10.6, vet: 0 },
      { naam: 'Appel', gram: 150, merk: '', portie_gram: 150, kcal: 52, eiwit: 0.3, koolhydraten: 12, vet: 0.2, vezels: 2.4, verzadigd_vet: 5, suikers: 10, zout: 0 },
      { naam: 'Reep', gram: 50, merk: 'Mars', etiket: true, portie_gram: 50, kcal: 450, eiwit: 4, koolhydraten: 70, vet: 17 },
      { naam: 'Burger', gram: 200, merk: 'FEBO', aantal: 1, portie_gram: 'veel', kcal: 250, eiwit: 12, koolhydraten: 20, vet: 13 },
    ],
  }) as { onderdelen: Record<string, unknown>[] };
  const [tasty, nuggets, cola, appel, reep, burger] = out.onderdelen;
  assert.equal(tasty.gram, 286);
  assert.equal(tasty.verzadigd_vet, 6.1);
  assert.equal(tasty.suikers, 3);
  assert.equal(nuggets.gram, 218);
  assert.equal(nuggets.verzadigd_vet, 13); // begrensd op het vet
  assert.equal(nuggets.suikers, 16); // begrensd op de koolhydraten
  assert.equal(cola.gram, 400); // geen aantal: hoeveelheid blijft
  assert.equal(cola.portie_gram, 400);
  assert.equal(appel.portie_gram, undefined);
  assert.equal(appel.vezels, 2.4); // ook zonder merk: extra's blijven
  assert.equal(appel.verzadigd_vet, 0.2); // meer verzadigd vet dan vet kan niet: begrensd
  assert.equal(appel.suikers, 10);
  assert.equal(appel.zout, 0);
  assert.equal(reep.portie_gram, undefined);
  assert.equal(reep.gram, 50);
  assert.equal(burger.gram, 200);
  assert.equal(burger.portie_gram, undefined);
  assert.equal(tidyItems(null), null);
});
