import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiFood, brandFood, canRetryPhoto, labelFood, matchItem, parsePhotoResult, photoError, photoTotals, queriesFor, renameLabel, roundGrams } from './photofood.ts';
import type { PhotoItem } from './photofood.ts';
import { nevoToFood, searchIn } from './nevo.ts';
import type { NevoData } from './nevo.ts';
import type { Food } from './off.ts';

const NEVO = JSON.parse(readFileSync(new URL('../data/nevo.json', import.meta.url), 'utf8')) as NevoData;
const find = (mine: Food[] = []) => ({
  nevo: (q: string) => searchIn(NEVO.items, q, 10).map(nevoToFood),
  mine: (q: string) => mine.filter((f) => f.name.toLowerCase().includes(q.toLowerCase())),
});

const item = (name: string, query: string, grams = 150, unit: 'g' | 'ml' = 'g'): PhotoItem => ({
  name,
  query,
  grams,
  unit,
  confidence: 'midden',
  portion: '',
  per: { kcal: 120, e: 5, k: 15, v: 4 },
});

test('parsePhotoResult controleert en rondt af', () => {
  const r = parsePhotoResult({
    titel: 'Rijst met kip',
    onderdelen: [
      { naam: 'witte rijst', zoekterm: 'rijst witte gekookt', gram: 183, portie: '1 bord', eenheid: 'g', zekerheid: 'hoog', kcal: 130, eiwit: 2.7, koolhydraten: 28, vet: 0.3 },
      { naam: 'Kipfilet', zoekterm: '', gram: '120,4', eenheid: 'x', zekerheid: 'zeker', kcal: 'veel' },
      { naam: '', gram: 50 },
      { naam: 'Ijsklontje', gram: -5 },
      { naam: 'Soep', gram: 99999, eenheid: 'ml' },
      'onzin',
    ],
    verborgen_vet: true,
    opmerking: '  Kijk de saus na.  ',
  });
  assert.equal(r.title, 'Rijst met kip');
  assert.equal(r.items.length, 4);
  assert.deepEqual(
    r.items.map((i) => [i.name, i.query, i.grams, i.unit, i.confidence]),
    [
      ['Witte rijst', 'rijst witte gekookt', 180, 'g', 'hoog'],
      ['Kipfilet', 'Kipfilet', 120, 'g', 'midden'],
      ['Ijsklontje', 'Ijsklontje', 1, 'g', 'midden'],
      ['Soep', 'Soep', 2000, 'ml', 'midden'],
    ],
  );
  assert.equal(r.items[1].per.kcal, 0);
  assert.equal(r.items[0].portion, '1 bord');
  assert.equal(r.items[1].portion, '');
  assert.equal(r.hiddenFat, true);
  assert.equal(r.note, 'Kijk de saus na.');
});

test('parsePhotoResult met rommel geeft een lege lijst', () => {
  for (const raw of [null, 'tekst', 42, {}, { onderdelen: 'nee' }]) {
    const r = parsePhotoResult(raw);
    assert.equal(r.items.length, 0);
    assert.equal(r.hiddenFat, false);
    assert.ok(r.title);
  }
});

test('roundGrams', () => {
  assert.deepEqual([3.4, 17.6, 42, 97, 104, 1234, 0, NaN].map(roundGrams), [3, 18, 40, 95, 100, 1230, 1, 1]);
});

test('queriesFor gaat van specifiek naar algemeen en slaat vage woorden over', () => {
  assert.deepEqual(queriesFor(item('Witte rijst', 'rijst witte gekookt')), ['rijst witte gekookt', 'rijst witte', 'rijst', 'Witte rijst']);
  assert.deepEqual(queriesFor(item('Kip', 'kip bereid')), ['kip bereid', 'Kip']);
});

test('koppelt gewone maaltijdonderdelen aan het juiste NEVO-product', () => {
  const cases: [string, string, string][] = [
    ['Witte rijst', 'rijst witte gekookt', 'Rijst witte gekookt'],
    ['Kipfilet', 'kipfilet bereid', 'Kipfilet bereid'],
    ['Broccoli', 'broccoli gekookt', 'Broccoli gekookt'],
    ['Pindasaus', 'saus sate kant-en-klaar', 'Saus sate- kant-en-klaar bereid'],
    ['Pindasaus', 'pindasaus', 'Saus sate- kant-en-klaar bereid'],
    ['Spaghetti', 'pasta witte gekookt', 'Pasta witte gem gekookt'],
    ['Koffie', 'koffie bereid', 'Koffie bereid'],
    ['Friet', 'frites bereid', 'Frites bereid gem'],
    ['Halfvolle melk', 'melk halfvolle', 'Melk halfvolle'],
    ['Sla', 'sla', 'Sla gem rauw'],
  ];
  for (const [name, q, want] of cases) {
    const m = matchItem(item(name, q), find());
    assert.equal(m.source, 'nevo', name);
    assert.equal(m.food.name, want, `${name} (${q})`);
    assert.ok(!m.alternatives.some((f) => f.id === m.food.id), 'gekozen product niet ook als alternatief');
    assert.ok(m.alternatives.some((f) => f.id.startsWith('ai:')), 'AI-schatting blijft kiesbaar');
  }
});

test('geen poeder of light als je dat niet ziet', () => {
  assert.doesNotMatch(matchItem(item('Koffie', 'koffie'), find()).food.name, /poeder/);
  assert.doesNotMatch(matchItem(item('Cola', 'frisdrank cola'), find()).food.name, /light/);
});

test('eigen product met dezelfde naam gaat voor', () => {
  const own: Food = { id: 'eigen:kip', name: 'Kipfilet', per: { kcal: 110, e: 24, k: 0, v: 1.5 }, source: 'eigen' };
  const m = matchItem(item('Kipfilet', 'kipfilet bereid'), find([own]));
  assert.equal(m.source, 'mine');
  assert.equal(m.food.id, 'eigen:kip');
  assert.equal(m.alternatives[0].name, 'Kipfilet bereid');
});

test('niets gevonden: AI-schatting', () => {
  const m = matchItem(item('Zwrbl taart', 'zwrbl'), find());
  assert.equal(m.source, 'ai');
  assert.equal(m.food.id, 'ai:zwrbl-taart');
  assert.equal(m.food.per.kcal, 120);
  assert.equal(m.grams, 150);
  assert.ok(aiFood(item('Crème brûlée', 'x')).id === 'ai:creme-brulee');
});

test('photoTotals en foutmeldingen', () => {
  const f: Food = { id: 'x', name: 'x', per: { kcal: 200, e: 10, k: 20, v: 5 }, source: 'eigen' };
  assert.deepEqual(photoTotals([{ food: f, grams: 50 }, { food: f, grams: 150 }]), { kcal: 400, e: 20, k: 40, v: 10 });
  assert.equal(photoError(429, { message: 'Limiet' }), 'Limiet');
  assert.match(photoError(401, null), /uitgelogd/);
  assert.match(photoError(500, 'x'), /500/);
  // Opnieuw proberen: wel bij drukte of geen verbinding, niet bij een volle daglimiet of als je uitgelogd bent.
  assert.equal(canRetryPhoto('ai'), true);
  assert.equal(canRetryPhoto(undefined), true);
  assert.equal(canRetryPhoto('limit'), false);
  assert.equal(canRetryPhoto('not_signed_in'), false);
});

test('beschrijving: kiwi, banaan en andere stuks koppelen aan NEVO', () => {
  const cases: [string, string, string][] = [
    ['Kiwi', 'kiwi', 'Kiwi gem'],
    ['Banaan', 'banaan', 'Banaan'],
    ['Appel', 'appel', 'Appel m schil gem'],
    ['Gekookt ei', 'ei gekookt', 'Ei kippen- gekookt gem'],
    ['Beschuit', 'beschuit', 'Beschuit naturel'],
    ['Cola', 'frisdrank cola', ''],
  ];
  for (const [name, q, want] of cases) {
    const m = matchItem(item(name, q, 150), find());
    assert.equal(m.source, 'nevo', name);
    if (want) assert.equal(m.food.name, want, name);
    assert.equal(m.grams, 150);
  }
});

test('parsePhotoResult houdt een lange lijst (all-you-can-eat) vast', () => {
  const onderdelen = Array.from({ length: 35 }, (_, i) => ({ naam: `Ding ${i}`, zoekterm: `ding ${i}`, gram: 50, eenheid: 'g', zekerheid: 'midden', kcal: 100, eiwit: 1, koolhydraten: 10, vet: 2 }));
  const r = parsePhotoResult({ titel: 'Buffet', onderdelen, verborgen_vet: false, opmerking: '' });
  assert.equal(r.items.length, 35);
});

// Screenshot uit een bezorgapp: alleen waarden voor het hele gerecht, "Serving Size" leeg.
const SCREENSHOT = {
  titel: 'Maaltijd van screenshot',
  onderdelen: [
    {
      naam: 'Product van etiket', zoekterm: 'maaltijd', gram: 0, portie: '1 portie', eenheid: 'g', zekerheid: 'hoog',
      kcal: 1118, eiwit: 47.9, koolhydraten: 104, vet: 56, vezels: 8.4, verzadigd_vet: 13, suikers: 10, zout: 4.03,
      etiket: true, per_portie: true,
    },
  ],
  verborgen_vet: false,
  opmerking: 'Er staat geen productnaam bij; pas de naam aan.',
};

test('etiket per portie zonder gewicht: alleen in porties, waarden precies overgenomen', () => {
  const r = parsePhotoResult(SCREENSHOT);
  assert.equal(r.items.length, 1);
  const it = r.items[0];
  assert.equal(it.label, true);
  assert.equal(it.servingOnly, true);
  assert.equal(it.grams, 100);
  assert.deepEqual(it.per, { kcal: 1118, e: 47.9, k: 104, v: 56, fiber: 8.4, satFat: 13, sugar: 10, salt: 4.03 });
  const m = matchItem(it, find());
  assert.equal(m.source, 'label');
  assert.equal(m.food.servingOnly, true);
  assert.equal(m.food.servingG, 100);
  assert.equal(m.food.servingLabel, '1 portie');
  assert.equal(m.food.id, 'label:product-van-etiket-1118');
  assert.equal(Math.round(photoTotals([{ food: m.food, grams: m.grams }]).kcal), 1118);
  // de AI-schatting staat niet dubbel tussen de keuzes
  assert.ok(!m.alternatives.some((f) => f.id.startsWith('ai:') || f.id.startsWith('label:')));
  const named = renameLabel(m.food, 'Pizza Margherita');
  assert.equal(named.name, 'Pizza Margherita');
  assert.equal(named.id, 'label:pizza-margherita-1118');
  assert.equal(named.servingOnly, true);
});

test('etiket per portie met gewicht: omgerekend naar per 100 g', () => {
  const r = parsePhotoResult({
    titel: 'Pizza',
    onderdelen: [{ naam: 'Pizza salami', zoekterm: 'pizza salami', gram: 400, portie: '1 pizza', eenheid: 'g', zekerheid: 'hoog', kcal: 1000, eiwit: 40, koolhydraten: 120, vet: 40, zout: 4, etiket: true, per_portie: true }],
    verborgen_vet: false,
    opmerking: '',
  });
  const it = r.items[0];
  assert.equal(it.servingOnly, undefined);
  assert.equal(it.grams, 400);
  assert.deepEqual(it.per, { kcal: 250, e: 10, k: 30, v: 10, salt: 1 });
  const f = labelFood(it);
  assert.equal(f.servingG, 400);
  assert.equal(f.servingLabel, '1 pizza');
  assert.equal(f.servingOnly, undefined);
});

test('etiket per 100 g: waarden blijven, gram = wat je at; onmogelijke waarden gelden als portie', () => {
  const r = parsePhotoResult({
    titel: 'Koekjes',
    onderdelen: [
      { naam: 'Speculaas', zoekterm: 'speculaas', gram: 30, portie: '2 koekjes', eenheid: 'g', zekerheid: 'hoog', kcal: 470, eiwit: 6, koolhydraten: 70, vet: 18, suikers: 35, etiket: true, per_portie: false },
      // AI vergat per_portie, maar 650 kcal bij 0 g kan alleen een portie zijn
      { naam: 'Burger menu', zoekterm: 'hamburger', gram: 0, portie: '', eenheid: 'g', zekerheid: 'hoog', kcal: 950, eiwit: 35, koolhydraten: 110, vet: 40, etiket: true },
      // zonder kcal: uit de macro's berekend
      { naam: 'Reep', zoekterm: 'reep', gram: 0, eenheid: 'g', zekerheid: 'hoog', eiwit: 20, koolhydraten: 40, vet: 10, etiket: true },
      // zonder enige waarde: weg
      { naam: 'Leeg', zoekterm: 'leeg', gram: 50, eenheid: 'g', zekerheid: 'hoog', etiket: true },
    ],
    verborgen_vet: false,
    opmerking: '',
  });
  assert.equal(r.items.length, 3);
  const [koek, menu, reep] = r.items;
  assert.equal(koek.grams, 30);
  assert.deepEqual(koek.per, { kcal: 470, e: 6, k: 70, v: 18, sugar: 35 });
  assert.equal(labelFood(koek).servingG, undefined); // "2 koekjes" is geen portie van 1
  assert.equal(menu.servingOnly, true);
  assert.equal(menu.per.kcal, 950);
  assert.equal(labelFood(menu).servingLabel, '1 portie');
  assert.equal(reep.per.kcal, 330);
  assert.equal(reep.grams, 100);
});

test('merkproduct (Big Mac): eigen product met opgezochte waarden in plaats van "Hamburger rauw"', () => {
  const r = parsePhotoResult({
    titel: 'Big Macs',
    onderdelen: [
      {
        naam: 'Big Mac', zoekterm: 'hamburger', gram: 438, portie: '2 stuks', eenheid: 'g', zekerheid: 'midden',
        kcal: 231, eiwit: 11.6, koolhydraten: 19.3, vet: 11.7, verzadigd_vet: 4.6, zout: 0.95,
        merk: "McDonald's", aantal: 2, opgezocht: true, bron: 'mcdonalds.nl', portie_gram: 219,
      },
      // niet opgezocht: de schatting van de AI, maar nog steeds geen NEVO
      { naam: 'McKroket', zoekterm: 'kroket', gram: 103, portie: '1 stuk', eenheid: 'g', zekerheid: 'midden', kcal: 260, eiwit: 9, koolhydraten: 28, vet: 12, merk: "McDonald's", aantal: 1 },
      // gewone hamburger zonder merk: NEVO zoals altijd
      { naam: 'Hamburger', zoekterm: 'hamburger bereid', gram: 100, eenheid: 'g', zekerheid: 'midden', kcal: 250, eiwit: 20, koolhydraten: 1, vet: 18, merk: '' },
    ],
    verborgen_vet: false,
    opmerking: '',
  });
  const [mac, kroket, burger] = r.items;
  assert.equal(mac.brand, "McDonald's");
  assert.equal(mac.web, true);
  assert.equal(mac.webSource, 'mcdonalds.nl');
  assert.equal(mac.grams, 438);
  assert.equal(mac.portionG, 219);
  assert.equal(mac.per.satFat, 4.6);
  assert.equal(mac.per.salt, 0.95);

  const m = matchItem(mac, find());
  assert.equal(m.source, 'merk');
  assert.equal(m.food.id, 'merk:mcdonald-s-big-mac');
  assert.equal(m.food.name, 'Big Mac');
  assert.equal(m.food.brand, "McDonald's");
  assert.equal(m.food.per.kcal, 231);
  assert.equal(m.food.servingG, 219);
  assert.equal(m.food.servingLabel, '1 stuk');
  assert.match(m.food.note ?? '', /opgezocht.*mcdonalds\.nl/);
  assert.equal(Math.round(photoTotals([{ food: m.food, grams: m.grams }]).kcal), 1012);
  // NEVO blijft als keuze
  assert.ok(m.alternatives.some((f) => f.name === 'Hamburger rauw' || f.source === 'nevo'));

  const k = matchItem(kroket, find());
  assert.equal(k.source, 'merk');
  assert.equal(k.food.per.kcal, 260);
  assert.equal(k.food.servingG, undefined);
  assert.match(k.food.note ?? '', /Schatting/);

  assert.equal(burger.brand, undefined);
  assert.equal(matchItem(burger, find()).source, 'nevo');

  // niet opgezocht, wel stuksgewicht en verzadigd vet van de AI: precieze grammen, verzadigd vet gaat mee
  const tasty = parsePhotoResult({
    titel: 'Mac',
    onderdelen: [{ naam: 'Single Big Tasty', zoekterm: 'hamburger', gram: 286, eenheid: 'g', zekerheid: 'midden', kcal: 234, eiwit: 12.6, koolhydraten: 13.3, vet: 14.3, verzadigd_vet: 6.1, merk: "McDonald's", aantal: 1, portie_gram: 286 }],
    verborgen_vet: false,
    opmerking: '',
  }).items[0];
  assert.equal(tasty.grams, 286);
  assert.equal(tasty.web, undefined);
  const t = matchItem(tasty, find());
  assert.equal(t.food.per.satFat, 6.1);
  assert.equal(t.food.servingG, 286);
  assert.match(t.food.note ?? '', /Schatting/);
  // een oude schatting zonder verzadigd vet (recent gebruikt, niet aangepast) wint niet van het nieuwe antwoord
  const old = { ...t.food, per: { kcal: 250, e: 13, k: 15, v: 15 } };
  const again = matchItem(tasty, find([old]));
  assert.equal(again.source, 'merk');
  assert.equal(again.food.per.satFat, 6.1);
  // zelf aangepast (bewerken haalt de notitie weg) of op internet opgezocht: die wint wel
  assert.equal(matchItem(tasty, find([{ ...old, note: undefined }])).source, 'mine');
  assert.equal(matchItem(tasty, find([{ ...old, note: 'Voedingswaarden opgezocht op internet door de AI. Kijk ze na.' }])).source, 'mine');

  // je eigen "Big Mac" (bijv. met verbeterde waarden) gaat voor
  const own = { ...brandFood(mac), id: 'eigen:bigmac', per: { kcal: 250, e: 12, k: 20, v: 12 } };
  const mine = matchItem(mac, find([own]));
  assert.equal(mine.source, 'mine');
  assert.equal(mine.food.id, 'eigen:bigmac');
});

test('merkproduct zonder bruikbare waarden valt terug op NEVO', () => {
  const r = parsePhotoResult({ titel: 'x', onderdelen: [{ naam: 'Big Mac', zoekterm: 'hamburger', gram: 220, eenheid: 'g', zekerheid: 'midden', kcal: 0, eiwit: 0, koolhydraten: 0, vet: 0, merk: "McDonald's" }], verborgen_vet: false, opmerking: '' });
  assert.equal(r.items[0].brand, undefined);
  assert.equal(matchItem(r.items[0], find()).source, 'nevo');
});

test('AI-schatting heeft altijd vezels, verzadigd vet, suikers en zout; oude schatting wint niet', () => {
  const r = parsePhotoResult({
    titel: 'Taart',
    onderdelen: [
      { naam: 'Zwrbl taart', zoekterm: 'zwrbl', gram: 120, eenheid: 'g', zekerheid: 'midden', kcal: 380, eiwit: 5, koolhydraten: 45, vet: 20, vezels: 1.5, verzadigd_vet: 11, suikers: 30, zout: 0.4 },
    ],
    verborgen_vet: false,
    opmerking: '',
  });
  const it = r.items[0];
  assert.deepEqual(it.per, { kcal: 380, e: 5, k: 45, v: 20, fiber: 1.5, satFat: 11, sugar: 30, salt: 0.4 });
  const m = matchItem(it, find());
  assert.equal(m.source, 'ai');
  assert.equal(m.food.per.satFat, 11);
  assert.equal(m.food.per.fiber, 1.5);
  // een eerdere schatting met dezelfde naam (zonder verzadigd vet, niet aangepast) wordt vervangen
  const old: Food = { ...aiFood(item('Zwrbl taart', 'zwrbl')), per: { kcal: 300, e: 4, k: 40, v: 14 } };
  const again = matchItem(it, find([old]));
  assert.equal(again.source, 'ai');
  assert.equal(again.food.per.satFat, 11);
  // zelf aangepast: die wint wel
  assert.equal(matchItem(it, find([{ ...old, note: undefined }])).source, 'mine');
});
