// Google antwoordt soms minutenlang niet (geen fout, gewoon stilte). Zonder grens wacht de functie dan tot Supabase hem na
// 150 s afkapt en komt het volgende model nooit aan de beurt. Daarom: geeft een model een fout, dan meteen het volgende;
// blijft het stil, dan start na `staggerMs` het volgende model ernaast en wint het eerste bruikbare antwoord.
// Pure hulpfunctie (zonder Deno), getest met node (race.test.ts).

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; message: string };
export type RaceResult<T> = { ok: true; value: T; model: string } | { ok: false; status: number; message: string };

export const SILENT = 'Google reageert nu niet. Probeer het over een paar minuten opnieuw; zoeken en scannen werken gewoon.';

/** Welke fout de gebruiker te zien krijgt als alles mislukt: de meest zeggende, niet toevallig de laatste. */
function rank(status: number): number {
  return status === 500 ? 4 : status === 429 ? 3 : status === 503 ? 2 : 1;
}

export function firstGood<T>(
  models: string[],
  ask: (model: string, signal: AbortSignal) => Promise<Outcome<T>>,
  opts: { staggerMs: number; deadlineMs: number },
): Promise<RaceResult<T>> {
  return new Promise((resolve) => {
    const aborts: AbortController[] = [];
    let next = 0;
    let running = 0;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let worst: { status: number; message: string } | null = null;

    const finish = (r: RaceResult<T>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      for (const a of aborts) a.abort();
      resolve(r);
    };
    const fail = () => finish({ ok: false, ...(worst ?? { status: 502, message: 'Geen model beschikbaar.' }) });
    const note = (status: number, message: string) => {
      if (!worst || rank(status) > rank(worst.status)) worst = { status, message };
    };

    const start = () => {
      clearTimeout(timer);
      if (done) return;
      if (next >= models.length) {
        if (!running) fail();
        return;
      }
      const model = models[next++];
      const abort = new AbortController();
      aborts.push(abort);
      running++;
      if (next < models.length) timer = setTimeout(start, opts.staggerMs);
      ask(model, abort.signal)
        .catch((): Outcome<T> => ({ ok: false, status: 503, message: SILENT }))
        .then((r) => {
          running--;
          if (done) return;
          if (r.ok) return finish({ ok: true, value: r.value, model });
          note(r.status, r.message);
          start();
        });
    };

    const deadline = setTimeout(() => {
      note(503, SILENT);
      fail();
    }, opts.deadlineMs);
    start();
  });
}
