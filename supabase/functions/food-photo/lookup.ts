// Merkproducten en gerechten van een keten (Big Mac, Snickers, McKroket …) staan niet in NEVO. De eerste AI-stap
// markeert ze met `merk` en geeft de waarden en het stuksgewicht zoals de AI ze kent (`tidyItems` maakt dat netjes);
// met een betaalde zoeksleutel zoekt Gemini daarna met Google Search de officiële voedingswaarden op. Hier staan de pure
// hulpfuncties (zonder Deno), zodat ze ook met node getest kunnen worden (lookup.test.ts).

export type Lookup = { nr: number; naam: string; merk: string; portie: string };

export type Found = {
  kcal: number;
  eiwit: number;
  koolhydraten: number;
  vet: number;
  vezels?: number;
  verzadigd_vet?: number;
  suikers?: number;
  zout?: number;
  /** Gewicht van één stuk of portie in g (of ml), als dat bekend is. */
  portie_gram?: number;
  /** Website of bron, bijv. "mcdonalds.nl". */
  bron?: string;
};

/** Hoeveel producten we per keer opzoeken (één zoekaanvraag voor allemaal). */
export const MAX_LOOKUP = 8;

type Obj = Record<string, unknown>;

function num(x: unknown, min: number, max: number): number | null {
  const n = typeof x === 'number' ? x : typeof x === 'string' ? Number(x.replace(',', '.').replace(/[^\d.\-]/g, '')) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function str(x: unknown, max: number): string {
  return typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Welke onderdelen opgezocht moeten worden: met een merk of keten, niet al van een etiket overgenomen. */
export function toLookup(result: unknown): Lookup[] {
  const r = (result && typeof result === 'object' ? result : {}) as Obj;
  const list = Array.isArray(r.onderdelen) ? r.onderdelen : [];
  const out: Lookup[] = [];
  list.forEach((x, nr) => {
    if (!x || typeof x !== 'object') return;
    const o = x as Obj;
    const merk = str(o.merk, 40);
    const naam = str(o.naam, 60);
    if (!merk || !naam || o.etiket === true) return;
    if (out.length < MAX_LOOKUP) out.push({ nr, naam, merk, portie: str(o.portie, 30) });
  });
  return out;
}

export function lookupPrompt(items: Lookup[]): string {
  const list = items.map((i) => `${i.nr}. ${i.merk} – ${i.naam}${i.portie ? ` (${i.portie})` : ''}`).join('\n');
  return `Je bent de voedingsassistent van een Nederlandse calorie-app. Zoek met Google de officiële voedingswaarden op van deze
producten. Gebruik bij voorkeur de website van het merk of de keten zelf, en de Nederlandse of Europese versie van het product.

${list}

Geef voor elk product de waarden per 100 g (dranken per 100 ml). Staan er alleen waarden per stuk of portie, reken dan om met het
gewicht van die portie. Energie in kcal, niet in kJ. Geef ook het gewicht van één stuk of portie in gram (portie_gram) als dat bekend is.
Vind je een product niet betrouwbaar, zet dan "gevonden": false. Verzin geen getallen.

Antwoord ALLEEN met JSON, zonder uitleg, in precies deze vorm:
[{"nr": 0, "gevonden": true, "kcal": 0, "eiwit": 0, "koolhydraten": 0, "vet": 0, "vezels": 0, "verzadigd_vet": 0,
  "suikers": 0, "zout": 0, "portie_gram": 0, "bron": "website"}]
Laat een waarde weg als je hem niet vindt (behalve kcal, eiwit, koolhydraten en vet).`;
}

/** Klopt het ongeveer? kcal moet passen bij eiwit, koolhydraten en vet (4/4/9), met wat ruimte voor vezels en afronding. */
export function plausible(f: Found): boolean {
  const calc = 4 * f.eiwit + 4 * f.koolhydraten + 9 * f.vet;
  return Math.abs(calc - f.kcal) <= Math.max(40, f.kcal * 0.2);
}

/** Leest het antwoord van de zoekstap (JSON in gewone tekst, soms met ```json eromheen). */
export function parseLookup(text: string, sources: string[] = []): Map<number, Found> {
  const out = new Map<number, Found>();
  const t = text.replace(/```(?:json)?/gi, '');
  const a = t.indexOf('[');
  const b = t.lastIndexOf(']');
  if (a < 0 || b <= a) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(t.slice(a, b + 1));
  } catch {
    return out;
  }
  if (!Array.isArray(raw)) return out;
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Obj;
    const nr = num(o.nr, 0, 1000);
    if (nr == null || o.gevonden === false) continue;
    const kcal = num(o.kcal, 0, 900);
    const eiwit = num(o.eiwit, 0, 100);
    const koolhydraten = num(o.koolhydraten, 0, 100);
    const vet = num(o.vet, 0, 100);
    if (kcal == null || eiwit == null || koolhydraten == null || vet == null) continue;
    const f: Found = { kcal, eiwit, koolhydraten, vet };
    for (const k of ['vezels', 'verzadigd_vet', 'suikers', 'zout'] as const) {
      const n = num(o[k], 0, 100);
      if (n != null) f[k] = n;
    }
    // Verzadigd vet kan niet meer zijn dan vet, suikers niet meer dan koolhydraten.
    if (f.verzadigd_vet != null && f.verzadigd_vet > vet + 0.5) delete f.verzadigd_vet;
    if (f.suikers != null && f.suikers > koolhydraten + 0.5) delete f.suikers;
    const pg = num(o.portie_gram, 1, 3000);
    if (pg != null) f.portie_gram = pg;
    const bron = str(o.bron, 60) || sources[0] || '';
    if (bron) f.bron = bron;
    if (!plausible(f)) continue;
    out.set(Math.round(nr), f);
  }
  return out;
}

/**
 * Het antwoord van de eerste stap netjes maken. Bij elk onderdeel zonder etiket: extra waarden buiten 0–100 vallen weg,
 * verzadigd vet wordt hooguit het vet en suikers hooguit de koolhydraten. Bij een merkproduct met stuksgewicht wordt de
 * hoeveelheid aantal × stuksgewicht.
 */
export function tidyItems(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const r = result as Obj;
  if (!Array.isArray(r.onderdelen)) return result;
  const onderdelen = r.onderdelen.map((x) => {
    if (!x || typeof x !== 'object') return x;
    const o = { ...(x as Obj) };
    if (o.etiket === true) {
      delete o.portie_gram;
      return o;
    }
    const vet = num(o.vet, 0, 100) ?? 0;
    const kh = num(o.koolhydraten, 0, 100) ?? 0;
    for (const k of ['vezels', 'verzadigd_vet', 'suikers', 'zout'] as const) {
      if (o[k] != null && num(o[k], 0, 100) == null) delete o[k];
    }
    // Meer verzadigd vet dan vet (of suikers dan koolhydraten) kan niet: begrenzen, niet weggooien (er moet altijd iets staan).
    if (o.verzadigd_vet != null && num(o.verzadigd_vet, 0, 100)! > vet) o.verzadigd_vet = vet;
    if (o.suikers != null && num(o.suikers, 0, 100)! > kh) o.suikers = kh;
    const pg = str(o.merk, 40) ? num(o.portie_gram, 1, 3000) : null;
    if (pg == null) {
      delete o.portie_gram;
      return o;
    }
    o.portie_gram = Math.round(pg);
    const aantal = num(o.aantal, 0.25, 50);
    if (aantal != null) o.gram = Math.round(aantal * pg);
    return o;
  });
  return { ...r, onderdelen };
}

/**
 * Zet de opgezochte waarden in het resultaat van de eerste stap. Het aantal stuks blijft van de eerste stap
 * ("2 Big Macs"); met een bekend stuksgewicht wordt de hoeveelheid aantal × stuksgewicht.
 */
export function mergeLookup(result: unknown, found: Map<number, Found>): unknown {
  if (!found.size || !result || typeof result !== 'object') return result;
  const r = result as Obj;
  if (!Array.isArray(r.onderdelen)) return result;
  const onderdelen = r.onderdelen.map((x, nr) => {
    const f = found.get(nr);
    if (!f || !x || typeof x !== 'object') return x;
    const o = { ...(x as Obj) };
    o.kcal = f.kcal;
    o.eiwit = f.eiwit;
    o.koolhydraten = f.koolhydraten;
    o.vet = f.vet;
    for (const k of ['vezels', 'verzadigd_vet', 'suikers', 'zout'] as const) {
      // Niet gevonden: de schatting van de eerste stap blijft staan (liever een schatting dan niets).
      if (f[k] != null) o[k] = f[k];
    }
    o.opgezocht = true;
    if (f.bron) o.bron = f.bron;
    if (f.portie_gram) {
      o.portie_gram = f.portie_gram;
      const aantal = num(o.aantal, 0.25, 50);
      if (aantal != null) o.gram = Math.round(aantal * f.portie_gram);
    }
    return o;
  });
  return { ...r, onderdelen };
}

/** Websites uit de zoekresultaten van Gemini (groundingMetadata), als reserve voor `bron`. */
export function sourcesOf(body: unknown): string[] {
  const b = (body && typeof body === 'object' ? body : {}) as Obj;
  const cand = Array.isArray(b.candidates) ? (b.candidates[0] as Obj | undefined) : undefined;
  const meta = (cand?.groundingMetadata ?? {}) as Obj;
  const chunks = Array.isArray(meta.groundingChunks) ? meta.groundingChunks : [];
  const out: string[] = [];
  for (const c of chunks) {
    const web = ((c as Obj)?.web ?? {}) as Obj;
    const title = str(web.title, 60);
    if (title && !out.includes(title)) out.push(title);
  }
  return out;
}

/** De tekst van een Gemini-antwoord. */
export function textOf(body: unknown): string {
  const b = (body && typeof body === 'object' ? body : {}) as Obj;
  const cand = Array.isArray(b.candidates) ? (b.candidates[0] as Obj | undefined) : undefined;
  const parts = ((cand?.content as Obj | undefined)?.parts ?? []) as { text?: string }[];
  return Array.isArray(parts) ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
}
