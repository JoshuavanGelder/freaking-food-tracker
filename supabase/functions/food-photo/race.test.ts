import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstGood, SILENT, type Outcome } from './race.ts';

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('abort')); });
  });
const good = (v: string): Outcome<string> => ({ ok: true, value: v });
const bad = (status: number, message = `fout ${status}`): Outcome<string> => ({ ok: false, status, message });
const opts = { staggerMs: 40, deadlineMs: 300 };

test('snel antwoord: alleen het eerste model wordt gevraagd', async () => {
  const asked: string[] = [];
  const r = await firstGood(['a', 'b'], async (m) => { asked.push(m); return good(m); }, opts);
  await wait(60);
  assert.deepEqual(r, { ok: true, value: 'a', model: 'a' });
  assert.deepEqual(asked, ['a']);
});

test('eerste model blijft stil: het tweede start ernaast en wint, het eerste wordt afgebroken', async () => {
  let aborted = false;
  const r = await firstGood(['a', 'b'], async (m, s) => {
    if (m === 'a') { s.addEventListener('abort', () => { aborted = true; }); await wait(10_000, s); }
    return good(m);
  }, opts);
  assert.equal(r.ok && r.model, 'b');
  assert.equal(aborted, true);
});

test('traag maar eerder klaar dan het tweede: het eerste (beste) model wint toch', async () => {
  const r = await firstGood(['a', 'b'], async (m, s) => { await wait(m === 'a' ? 70 : 100, s); return good(m); }, opts);
  assert.equal(r.ok && r.model, 'a');
});

test('fout: meteen het volgende model, niet wachten', async () => {
  const t = Date.now();
  const r = await firstGood(['a', 'b'], async (m) => (m === 'a' ? bad(503) : good(m)), { staggerMs: 5000, deadlineMs: 9000 });
  assert.equal(r.ok && r.model, 'b');
  assert.ok(Date.now() - t < 500);
});

test('alles stil: nette melding op de eindtijd', async () => {
  const t = Date.now();
  const r = await firstGood(['a', 'b', 'c'], async (_m, s) => { await wait(10_000, s); return good('x'); }, opts);
  assert.deepEqual(r, { ok: false, status: 503, message: SILENT });
  assert.ok(Date.now() - t < 600);
});

test('alles fout: de meest zeggende fout blijft staan; netwerkfout crasht niet', async () => {
  const r = await firstGood(['a', 'b', 'c'], async (m) => {
    if (m === 'b') throw new Error('netwerk');
    return m === 'a' ? bad(429, 'limiet') : bad(502);
  }, opts);
  assert.deepEqual(r, { ok: false, status: 429, message: 'limiet' });
  assert.equal((await firstGood([], async () => good('x'), opts)).ok, false);
});
