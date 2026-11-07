import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BEGIN, applyFrom, currentSince, plainGoals, recordChange, settingsFor, weightOn } from './goalhistory.ts';
import type { Goals, Profile } from './calc.ts';

const prof: Profile = { sex: 'man', age: 30, heightCm: 180, activity: 1.375 };
const g0: Goals = { targetWeight: 75, mode: 'kcal', paceKgPerWeek: 0.5, kcalPerDay: 2500, planId: 'bal', custom: { e: 30, k: 40, v: 30 }, fiberGoal: 30 };

const kcalOn = (day: string, g: Goals) => settingsFor(day, prof, g).goals.kcalPerDay;
const withKcal = (g: Goals, kcal: number) => ({ ...plainGoals(g), kcalPerDay: kcal });

test('zonder geschiedenis gelden de doelen voor alle dagen', () => {
  assert.equal(kcalOn('2026-01-01', g0), 2500);
  assert.equal(currentSince(g0), null);
});

test('een wijziging geldt pas vanaf vandaag', () => {
  const g1 = recordChange(prof, g0, prof, withKcal(g0, 2200), '2026-11-07');
  assert.equal(g1.since, '2026-11-07');
  assert.equal(currentSince(g1), '2026-11-07');
  assert.equal(kcalOn('2026-11-06', g1), 2500);
  assert.equal(kcalOn('2026-11-07', g1), 2200);
  assert.equal(kcalOn('2026-11-09', g1), 2200); // geplande dagen
  assert.equal(kcalOn('2020-01-01', g1), 2500);
});

test('meerdere wijzigingen op dezelfde dag geven één periode', () => {
  let g = recordChange(prof, g0, prof, withKcal(g0, 2), '2026-11-07');
  g = recordChange(prof, g, prof, withKcal(g, 22), '2026-11-07');
  g = recordChange(prof, g, prof, withKcal(g, 2200), '2026-11-07');
  assert.equal(g.history?.length, 1);
  assert.equal(kcalOn('2026-11-06', g), 2500);
  assert.equal(kcalOn('2026-11-07', g), 2200);
});

test('wijzigingen op verschillende dagen houden elke periode', () => {
  let g = recordChange(prof, g0, prof, withKcal(g0, 2400), '2026-11-01');
  g = recordChange(prof, g, prof, withKcal(g, 2300), '2026-11-05');
  g = recordChange(prof, g, prof, withKcal(g, 2200), '2026-11-07');
  assert.equal(kcalOn('2026-10-31', g), 2500);
  assert.equal(kcalOn('2026-11-01', g), 2400);
  assert.equal(kcalOn('2026-11-04', g), 2400);
  assert.equal(kcalOn('2026-11-05', g), 2300);
  assert.equal(kcalOn('2026-11-06', g), 2300);
  assert.equal(kcalOn('2026-11-07', g), 2200);
});

test('niets veranderd: geen nieuwe periode', () => {
  const g = recordChange(prof, g0, prof, plainGoals(g0), '2026-11-07');
  assert.equal(g.history, undefined);
  assert.equal(g.since, undefined);
});

test('profielwijziging (activiteit) geldt ook pas vanaf vandaag', () => {
  const busy = { ...prof, activity: 1.55 };
  const g = recordChange(prof, g0, busy, plainGoals(g0), '2026-11-07');
  assert.equal(settingsFor('2026-11-06', busy, g).profile.activity, 1.375);
  assert.equal(settingsFor('2026-11-07', busy, g).profile.activity, 1.55);
});

test('onboarding (nog geen profiel) bewaart geen geschiedenis', () => {
  const g = recordChange(null, g0, prof, withKcal(g0, 2000), '2026-11-07');
  assert.equal(g.history, undefined);
  assert.equal(g.kcalPerDay, 2000);
});

test('met terugwerkende kracht: huidige doelen eerder laten ingaan', () => {
  let g = recordChange(prof, g0, prof, withKcal(g0, 2400), '2026-11-01');
  g = recordChange(prof, g, prof, withKcal(g, 2200), '2026-11-07');
  const r = applyFrom(g, '2026-11-03');
  assert.equal(r.since, '2026-11-03');
  assert.equal(kcalOn('2026-10-31', r), 2500);
  assert.equal(kcalOn('2026-11-02', r), 2400);
  assert.equal(kcalOn('2026-11-03', r), 2200);
  // nog eerder: het allereerste doel blijft gelden voor de dagen daarvoor
  const early = applyFrom(g, '2026-10-01');
  assert.equal(kcalOn('2026-09-30', early), 2500);
  assert.equal(kcalOn('2026-10-31', early), 2200);
  assert.deepEqual(applyFrom(g, BEGIN), plainGoals(g));
});

test('later laten ingaan: tussenliggende dagen houden het vorige doel', () => {
  const g = recordChange(prof, g0, prof, withKcal(g0, 2200), '2026-11-01');
  const r = applyFrom(g, '2026-11-04');
  assert.equal(kcalOn('2026-11-03', r), 2500);
  assert.equal(kcalOn('2026-11-04', r), 2200);
});

test('oud doel herstellen: eerst oud doel vanaf het begin, dan nieuw doel vanaf een datum', () => {
  // Joshua had 2500 tot 20 okt en daarna 2200, maar er was nog geen geschiedenis.
  let g: Goals = { ...g0, kcalPerDay: 2200 };
  g = recordChange(prof, g, prof, withKcal(g, 2500), '2026-11-07');
  g = applyFrom(g, BEGIN); // 2500 voor alle dagen
  g = recordChange(prof, g, prof, withKcal(g, 2200), '2026-11-07');
  g = applyFrom(g, '2026-10-20');
  assert.equal(kcalOn('2026-10-19', g), 2500);
  assert.equal(kcalOn('2026-10-20', g), 2200);
  assert.equal(kcalOn('2026-11-07', g), 2200);
});

test('gewicht op een dag', () => {
  const w = [
    { date: '2026-11-01', kg: 80 },
    { date: '2026-11-05', kg: 79 },
    { date: '2026-11-05', kg: 78.8 },
  ];
  assert.equal(weightOn(w, '2026-10-01'), 80); // vóór de eerste meting: eerste meting
  assert.equal(weightOn(w, '2026-11-03'), 80);
  assert.equal(weightOn(w, '2026-11-05'), 78.8);
  assert.equal(weightOn(w, '2026-11-09'), 78.8);
  assert.equal(weightOn([], '2026-11-09'), null);
});
