import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_SNAPSHOT, afterPush, applyPull, deletesLookUnsafe, entryHash, hashText, isEmptyPlan, planPush, stableStringify } from './sync.ts';
import type { Remote, SyncState } from './sync.ts';
import type { Food } from './off.ts';

const kwark: Food = { id: 'off:1', name: 'Magere kwark', per: { kcal: 52, e: 9, k: 4, v: 0.2 }, source: 'off' };
const brood: Food = { id: 'nevo:2', name: 'Volkorenbrood', per: { kcal: 220, e: 9, k: 38, v: 2 }, source: 'nevo' };
const goals = { targetWeight: 80, mode: 'tempo', paceKgPerWeek: 0.5, kcalPerDay: 2000, planId: 'eiwit', custom: { e: 30, k: 40, v: 30 }, fiberGoal: 30 } as any;
const profile = { sex: 'man', age: 30, heightCm: 180, activity: 1.375 } as any;

function st(over: Partial<SyncState> = {}): SyncState {
  return { profile, goals, log: [], weights: [], foods: {}, favorites: [], recent: [], lastPortion: {}, favMeals: [], imports: [], ...over };
}
const none: Remote = { entries: [], weights: [], meta: null, library: null };

const phone = st({
  log: [
    { id: 'a', date: '2026-10-01', meal: 'ontbijt', food: kwark, grams: 250 },
    { id: 'b', date: '2026-10-02', meal: 'lunch', food: brood, grams: 80 },
  ],
  weights: [{ date: '2026-10-01', kg: 90.5 }],
  foods: { [kwark.id]: kwark, [brood.id]: brood },
  favorites: [kwark.id],
});

test('stableStringify negeert de volgorde van sleutels', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [1, { f: 1, e: 2 }] } }), stableStringify({ a: { c: [1, { e: 2, f: 1 }], d: 2 }, b: 1 }));
  assert.notEqual(hashText('abc'), hashText('abd'));
});

test('eerste push stuurt alles van de telefoon omhoog', () => {
  const p = planPush(phone, EMPTY_SNAPSHOT, 'Joshua', 1000);
  assert.equal(p.upsertEntries.length, 2);
  assert.equal(p.upsertWeights.length, 1);
  assert.ok(p.meta && p.meta.name === 'Joshua');
  assert.ok(p.library && p.library.favorites[0] === kwark.id);
  const snap = afterPush(EMPTY_SNAPSHOT, p);
  assert.ok(isEmptyPlan(planPush(phone, snap, 'Joshua', 2000)), 'daarna is er niets meer te sturen');
});

test('wijzigen en verwijderen worden herkend', () => {
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(phone, EMPTY_SNAPSHOT, '', 1000));
  const changed = { ...phone, log: [{ ...phone.log[0], grams: 200 }], weights: [] };
  const p = planPush(changed, snap, '', 2000);
  assert.deepEqual(p.upsertEntries.map((e) => [e.id, e.grams]), [['a', 200]]);
  assert.deepEqual(p.deleteEntries, ['b']);
  assert.deepEqual(p.deleteWeights, ['2026-10-01']);
  assert.equal(p.meta, null);
  const after = afterPush(snap, p);
  assert.equal(after.entries.b, undefined);
  assert.ok(isEmptyPlan(planPush(changed, after, '', 3000)));
});

test('zonder profiel (onboarding) gaat er geen meta omhoog', () => {
  const p = planPush(st({ profile: null }), EMPTY_SNAPSHOT, '', 1000);
  assert.equal(p.meta, null);
});

test('nieuwe telefoon: alles komt van de server, profiel inbegrepen', () => {
  const fresh = st({ profile: null });
  const remote: Remote = {
    entries: phone.log.map((e) => ({ ...e, deleted: false, updated_ms: 1000 })),
    weights: [{ date: '2026-10-01', kg: 90.5, deleted: false, updated_ms: 1000 }],
    meta: { profile, goals, prefs: { recent: ['nevo:2'], lastPortion: { 'off:1': 250 } }, name: 'Joshua', updated_ms: 1000 },
    library: { data: { foods: phone.foods, favorites: phone.favorites, favMeals: [], imports: [] }, updated_ms: 1000 },
  };
  const r = applyPull(fresh, EMPTY_SNAPSHOT, remote, '');
  assert.ok(r.changed);
  assert.equal(r.state.log.length, 2);
  assert.deepEqual(r.state.weights, [{ date: '2026-10-01', kg: 90.5 }]);
  assert.deepEqual(r.state.profile, profile);
  assert.equal(r.name, 'Joshua');
  assert.deepEqual(r.state.favorites, [kwark.id]);
  // Wat van de server kwam, hoeft niet terug (behalve de samengevoegde bibliotheek bij de eerste keer).
  const p = planPush(r.state, r.snap, r.name, 2000);
  assert.equal(p.upsertEntries.length, 0);
  assert.equal(p.upsertWeights.length, 0);
  assert.equal(p.meta, null);
});

test('jsonb met andere sleutelvolgorde geeft geen valse wijziging', () => {
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(phone, EMPTY_SNAPSHOT, '', 1000));
  const shuffled = { ...phone.log[0], food: { source: kwark.source, per: { v: 0.2, k: 4, e: 9, kcal: 52 }, name: kwark.name, id: kwark.id } as Food };
  assert.equal(entryHash(shuffled), snap.entries.a);
  const r = applyPull(phone, snap, { ...none, entries: [{ ...shuffled, deleted: false, updated_ms: 1500 }] }, '');
  assert.equal(r.changed, false);
});

test('lokale wijziging wint van de server; zonder lokale wijziging volgt de app de server', () => {
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(phone, EMPTY_SNAPSHOT, '', 1000));
  const remote: Remote = {
    ...none,
    entries: [
      { ...phone.log[0], grams: 999, deleted: false, updated_ms: 2000 },
      { id: 'b', date: '2026-10-02', meal: 'lunch', food: null, grams: null, deleted: true, updated_ms: 2000 },
      { id: 'c', date: '2026-10-03', meal: 'diner', food: brood, grams: 120, deleted: false, updated_ms: 2000 },
    ],
  };
  // a is lokaal aangepast → blijft 200
  const local = { ...phone, log: [{ ...phone.log[0], grams: 200 }, phone.log[1]] };
  const r = applyPull(local, snap, remote, '');
  assert.deepEqual(
    r.state.log.map((e) => [e.id, e.grams]),
    [
      ['a', 200],
      ['c', 120],
    ],
  );
  assert.equal(r.snap.entries.b, undefined);
  // a staat nog als gewijzigd, c niet
  const p = planPush(r.state, r.snap, '', 3000);
  assert.deepEqual(p.upsertEntries.map((e) => e.id), ['a']);
  assert.deepEqual(p.deleteEntries, []);
});

test('een lokaal verwijderde regel komt niet terug van de server', () => {
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(phone, EMPTY_SNAPSHOT, '', 1000));
  const local = { ...phone, log: [phone.log[1]] }; // a verwijderd, nog niet verstuurd
  const r = applyPull(local, snap, { ...none, entries: [{ ...phone.log[0], deleted: false, updated_ms: 1000 }] }, '');
  assert.equal(r.state.log.length, 1);
  assert.deepEqual(planPush(r.state, r.snap, '', 2000).deleteEntries, ['a']);
});

test('eerste sync op een telefoon met eigen gegevens: bibliotheek samengevoegd, profiel van de server', () => {
  const remote: Remote = {
    ...none,
    meta: { profile: { ...profile, age: 31 }, goals, prefs: null, name: 'Joshua', updated_ms: 500 },
    library: { data: { foods: { [brood.id]: brood }, favorites: [brood.id], favMeals: [{ id: 'm1', name: 'Lunch', items: [] }], imports: ['x'] }, updated_ms: 500 },
  };
  const local = st({ foods: { [kwark.id]: kwark }, favorites: [kwark.id] });
  const r = applyPull(local, EMPTY_SNAPSHOT, remote, '');
  assert.equal((r.state.profile as any).age, 31);
  assert.deepEqual(Object.keys(r.state.foods).sort(), [brood.id, kwark.id].sort());
  assert.deepEqual(r.state.favorites, [kwark.id, brood.id]);
  assert.equal(r.state.favMeals.length, 1);
  const p = planPush(r.state, r.snap, r.name, 1000);
  assert.ok(p.library, 'samengevoegde bibliotheek gaat omhoog');
  assert.equal(p.meta, null);
});

test('later: nieuwere bibliotheek van de server vervangt de lokale (verwijderingen komen door)', () => {
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(phone, EMPTY_SNAPSHOT, '', 1000));
  const remote: Remote = { ...none, library: { data: { foods: phone.foods, favorites: [], favMeals: [], imports: [] }, updated_ms: 2000 } };
  const r = applyPull(phone, snap, remote, '');
  assert.deepEqual(r.state.favorites, []);
  assert.equal(planPush(r.state, r.snap, '', 3000).library, null);
  // een oudere of eigen rij (zelfde ms) doet niets
  assert.equal(applyPull(phone, snap, { ...none, library: { ...remote.library!, updated_ms: 1000 } }, '').changed, false);
});

test('gewichten: server-wijziging komt door, lokale wijziging wint', () => {
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(phone, EMPTY_SNAPSHOT, '', 1000));
  const remote: Remote = {
    ...none,
    weights: [
      { date: '2026-10-01', kg: 90.1, deleted: false, updated_ms: 2000 },
      { date: '2026-10-03', kg: 89.8, deleted: false, updated_ms: 2000 },
    ],
  };
  const r = applyPull(phone, snap, remote, '');
  assert.deepEqual(r.state.weights, [
    { date: '2026-10-01', kg: 90.1 },
    { date: '2026-10-03', kg: 89.8 },
  ]);
  const local = { ...phone, weights: [{ date: '2026-10-01', kg: 91 }] };
  assert.deepEqual(applyPull(local, snap, remote, '').state.weights[0], { date: '2026-10-01', kg: 91 });
});

test('veiligheidsstop: veel zelf weggehaalde regels met een profiel zijn geen reden om te stoppen', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, date: '2026-10-09', meal: 'lunch' as const, food: kwark, grams: 100 }));
  const before = st({ log: [...many, { id: 'keep', date: '2026-10-09', meal: 'diner', food: brood, grams: 80 }] });
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(before, EMPTY_SNAPSHOT, '', 1000));
  // 30 van de 31 regels weggehaald, profiel aanwezig → gewoon doorgaan
  const after = st({ log: before.log.slice(30) });
  const plan = planPush(after, snap, '', 2000);
  assert.equal(plan.deleteEntries.length, 30);
  assert.equal(deletesLookUnsafe(plan, snap, after), false);
  // alles weg zonder profiel (app-state niet geladen) → stoppen
  const empty = st({ profile: null, log: [] });
  assert.equal(deletesLookUnsafe(planPush(empty, snap, '', 2000), snap, empty), true);
  // weinig verwijderingen → nooit stoppen
  const few = st({ profile: null, log: before.log.slice(10) });
  assert.equal(deletesLookUnsafe(planPush(few, snap, '', 2000), snap, few), false);
});

test('standaard per weekdag gaat mee omhoog en komt op een nieuwe telefoon terug', () => {
  const item = { meal: 'ontbijt' as const, food: kwark, grams: 250 };
  const s = st({ weekdayDefaults: { '1': [item] }, defaultsDone: ['2026-10-19'] });
  const plan = planPush(s, EMPTY_SNAPSHOT, 'Joshua', 1000);
  assert.deepEqual(plan.library?.weekdayDefaults, { '1': [item] });
  assert.deepEqual(plan.library?.defaultsDone, ['2026-10-19']);

  const remote: Remote = {
    ...none,
    library: { data: { foods: {}, favorites: [], favMeals: [], imports: [], weekdayDefaults: { '1': [item] }, defaultsDone: ['2026-10-19'] }, updated_ms: 500 },
  };
  const r = applyPull(st(), EMPTY_SNAPSHOT, remote, 'Joshua');
  assert.deepEqual(r.state.weekdayDefaults, { '1': [item] });
  assert.deepEqual(r.state.defaultsDone, ['2026-10-19']);
});

test('ongewijzigde telefoon neemt een nieuwe standaard van de server over; een oudere serverrij laat de lokale staan', () => {
  const item = { meal: 'ontbijt' as const, food: kwark, grams: 250 };
  const other = { meal: 'diner' as const, food: brood, grams: 150 };
  const s = st({ weekdayDefaults: { '1': [item] } });
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(s, EMPTY_SNAPSHOT, 'Joshua', 1000));

  const newer: Remote = {
    ...none,
    library: { data: { foods: {}, favorites: [], favMeals: [], imports: [], weekdayDefaults: { '1': [item], '2': [other] }, defaultsDone: [] }, updated_ms: 2000 },
  };
  assert.deepEqual(Object.keys(applyPull(s, snap, newer, 'Joshua').state.weekdayDefaults ?? {}).sort(), ['1', '2']);

  // serverrij van een oudere app-versie (zonder het veld): lokale standaard blijft
  const legacy: Remote = { ...none, library: { data: { foods: {}, favorites: [], favMeals: [], imports: [] }, updated_ms: 3000 } };
  assert.deepEqual(applyPull(s, snap, legacy, 'Joshua').state.weekdayDefaults, { '1': [item] });
});

test('barcode-koppelingen: zonder koppelingen blijft de hash gelijk, met koppelingen gaan ze mee', () => {
  const plain = planPush(st(), EMPTY_SNAPSHOT, 'Joshua', 1000);
  const empty = planPush(st({ barcodes: {} }), EMPTY_SNAPSHOT, 'Joshua', 1000);
  assert.equal(plain.done.library, empty.done.library);
  assert.equal('barcodes' in (empty.library ?? {}) && empty.library!.barcodes !== undefined, false);

  const s = st({ foods: { [brood.id]: brood }, barcodes: { '8710400000001': brood.id } });
  const plan = planPush(s, EMPTY_SNAPSHOT, 'Joshua', 1000);
  assert.deepEqual(plan.library?.barcodes, { '8710400000001': brood.id });

  // nieuwe telefoon krijgt ze terug
  const remote: Remote = { ...none, library: { data: { foods: { [brood.id]: brood }, favorites: [], favMeals: [], imports: [], barcodes: { '8710400000001': brood.id } }, updated_ms: 500 } };
  assert.deepEqual(applyPull(st(), EMPTY_SNAPSHOT, remote, 'Joshua').state.barcodes, { '8710400000001': brood.id });
});

test('barcode-koppelingen: samenvoegen laat de lokale winnen; een oudere app-versie wist ze niet', () => {
  const s = st({ foods: { [brood.id]: brood, [kwark.id]: kwark }, barcodes: { '1111111111111': brood.id, '2222222222222': '' } });
  const snap = afterPush(EMPTY_SNAPSHOT, planPush(s, EMPTY_SNAPSHOT, 'Joshua', 1000));

  // lokaal gewijzigd + server nieuwer: samenvoegen
  const dirty = { ...s, barcodes: { ...s.barcodes, '3333333333333': kwark.id } };
  const server: Remote = {
    ...none,
    library: { data: { foods: {}, favorites: [], favMeals: [], imports: [], barcodes: { '2222222222222': kwark.id, '4444444444444': kwark.id } }, updated_ms: 2000 },
  };
  assert.deepEqual(applyPull(dirty, snap, server, 'Joshua').state.barcodes, {
    '1111111111111': brood.id,
    '2222222222222': '',
    '3333333333333': kwark.id,
    '4444444444444': kwark.id,
  });

  // ongewijzigd + serverrij van een oudere versie zonder het veld: lokale koppelingen blijven
  const legacy: Remote = { ...none, library: { data: { foods: {}, favorites: [], favMeals: [], imports: [] }, updated_ms: 3000 } };
  assert.deepEqual(applyPull(s, snap, legacy, 'Joshua').state.barcodes, s.barcodes);
});
