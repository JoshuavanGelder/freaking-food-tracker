// AI-herkenning (foto of beschrijving): het antwoord van de Edge Function `food-photo` controleren en elk onderdeel koppelen
// aan een product uit NEVO of je eigen producten. De AI levert alleen naam, zoekterm en grammen;
// de voedingswaarden komen uit NEVO (of je eigen product). Vindt de app niets, dan gebruiken we de
// schatting van de AI, duidelijk gemarkeerd.
// Uitzondering: een foto van een etiket of een screenshot met voedingswaarden. Dan neemt de AI de getallen over
// (`etiket: true`) en gebruikt de app precies die waarden (product `label:…`), per 100 g of per portie.
// Tweede uitzondering: een merkproduct of gerecht van een keten (`merk`, bijv. Big Mac). NEVO heeft dat niet (en "Hamburger
// rauw" klopt totaal niet), dus de app maakt een eigen product (`merk:…`) met de waarden die de server op internet
// heeft opgezocht (`opgezocht`), of anders met de schatting van de AI.
// Geen runtime-imports uit andere logic-bestanden (zie CLAUDE.md): zoekfuncties worden meegegeven.

import type { Food, Unit } from './off';

export type Confidence = 'hoog' | 'midden' | 'laag';

export type PhotoItem = {
  name: string;
  query: string;
  grams: number;
  unit: Unit;
  confidence: Confidence;
  /** Hoeveelheid in gewone woorden, bijv. "2 stuks" of "1 glas" (kan leeg zijn). */
  portion: string;
  /** Schatting van de AI per 100 g/ml, alleen als reserve. Bij een etiket: de waarden van het etiket. */
  per: PhotoPer;
  /** Waarden overgenomen van een etiket of screenshot (niet geschat). */
  label?: boolean;
  /** Etiket zonder portiegewicht: `per` bevat de waarden van één portie en `grams` is een rekengewicht van 100. */
  servingOnly?: boolean;
  /** Merk of keten (bijv. "McDonald's"): eigen product i.p.v. NEVO. */
  brand?: string;
  /** Waarden van een merkproduct zijn op internet opgezocht (anders: schatting van de AI). */
  web?: boolean;
  /** Website waar de waarden vandaan komen. */
  webSource?: string;
  /** Gewicht van één stuk of portie van een merkproduct. */
  portionG?: number;
};

export type PhotoPer = { kcal: number; e: number; k: number; v: number; fiber?: number; satFat?: number; sugar?: number; salt?: number };

export type PhotoResult = { title: string; items: PhotoItem[]; hiddenFat: boolean; note: string };

const MAX_ITEMS = 40; // genoeg voor een hele reeks borden (all-you-can-eat); de AI-functie stuurt zelf minder

function num(x: unknown, min: number, max: number): number | null {
  const n = typeof x === 'number' ? x : typeof x === 'string' ? Number(x.replace(',', '.')) : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

function str(x: unknown, max = 80): string {
  return typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Rondt grammen af zoals je ze zelf zou intypen: < 20 op 1, < 100 op 5, anders op 10. */
export function roundGrams(g: number): number {
  if (!Number.isFinite(g) || g <= 0) return 1;
  if (g < 20) return Math.max(1, Math.round(g));
  if (g < 100) return Math.round(g / 5) * 5;
  return Math.round(g / 10) * 10;
}

/** Controleert wat de AI teruggeeft; alles wat niet klopt valt weg of krijgt een veilige waarde. */
export function parsePhotoResult(raw: unknown): PhotoResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(r.onderdelen) ? r.onderdelen : [];
  const items: PhotoItem[] = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    if (o.etiket === true) {
      const it = labelItem(o);
      if (it) items.push(it);
      if (items.length >= MAX_ITEMS) break;
      continue;
    }
    const name = str(o.naam, 60);
    const grams = num(o.gram, 1, 2000);
    if (!name || grams == null) continue;
    const query = str(o.zoekterm, 60) || name;
    const conf = o.zekerheid === 'hoog' || o.zekerheid === 'laag' ? o.zekerheid : 'midden';
    const item: PhotoItem = {
      name: name.charAt(0).toUpperCase() + name.slice(1),
      query,
      grams: roundGrams(grams),
      unit: o.eenheid === 'ml' ? 'ml' : 'g',
      confidence: conf,
      portion: str(o.portie, 30),
      per: {
        kcal: num(o.kcal, 0, 900) ?? 0,
        e: num(o.eiwit, 0, 100) ?? 0,
        k: num(o.koolhydraten, 0, 100) ?? 0,
        v: num(o.vet, 0, 100) ?? 0,
      },
    };
    // Vezels, verzadigd vet, suikers en zout van de AI (schatting, of de waarden van een merkproduct): altijd meenemen,
    // zodat ook een AI-schatting (`aiFood`) en een merkproduct ze hebben. Bij NEVO gelden de NEVO-waarden.
    const extra: [keyof PhotoPer, unknown][] = [
      ['fiber', o.vezels],
      ['satFat', o.verzadigd_vet],
      ['sugar', o.suikers],
      ['salt', o.zout],
    ];
    for (const [key, val] of extra) {
      const n = num(val, 0, 100);
      if (n != null && typeof val !== 'undefined' && val !== null) item.per[key] = n;
    }
    const brand = str(o.merk, 40);
    // Een merkproduct zonder bruikbare waarden heeft niets aan een eigen product: dan gewoon NEVO.
    if (brand && item.per.kcal > 0) {
      item.brand = brand;
      if (o.opgezocht === true) {
        item.web = true;
        const src = str(o.bron, 60);
        if (src) item.webSource = src;
        // Opgezochte hoeveelheid (aantal × stuksgewicht) precies houden, niet afronden op 10 g.
        item.grams = Math.round(grams);
      }
      const pg = num(o.portie_gram, 0, 3000);
      if (pg && pg > 0) {
        item.portionG = pg;
        // Hoeveelheid = aantal × stuksgewicht van het merk: precies houden (286 g, niet 290 g).
        item.grams = Math.round(grams);
      }
    }
    items.push(item);
    if (items.length >= MAX_ITEMS) break;
  }
  return {
    title: str(r.titel, 60) || (items.length ? items.map((i) => i.name).slice(0, 3).join(', ') : 'Maaltijd van foto'),
    items,
    hiddenFat: r.verborgen_vet === true,
    note: str(r.opmerking, 200),
  };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Een onderdeel met waarden van een etiket of screenshot. Per 100 g: zo overnemen. Per portie met gewicht:
 * omrekenen naar per 100 g. Per portie zonder gewicht (of met een gewicht dat niet kan kloppen): "alleen in porties".
 */
function labelItem(o: Record<string, unknown>): PhotoItem | null {
  const name = str(o.naam, 60) || 'Product van etiket';
  const g = num(o.gram, 0, 5000) ?? 0;
  const e = num(o.eiwit, 0, 5000) ?? 0;
  const k = num(o.koolhydraten, 0, 5000) ?? 0;
  const v = num(o.vet, 0, 5000) ?? 0;
  const kcal = num(o.kcal, 0, 20000) ?? Math.round(4 * e + 4 * k + 9 * v);
  if (!(kcal > 0) && !(e + k + v > 0)) return null;
  const raw: PhotoPer = { kcal, e, k, v };
  const extra: [keyof PhotoPer, unknown][] = [
    ['fiber', o.vezels],
    ['satFat', o.verzadigd_vet],
    ['sugar', o.suikers],
    ['salt', o.zout],
  ];
  for (const [key, val] of extra) {
    const n = num(val, 0, 5000);
    if (n != null) raw[key] = n;
  }
  const scale = (f: number): PhotoPer => {
    const out = { ...raw };
    for (const key of Object.keys(out) as (keyof PhotoPer)[]) out[key] = Math.round((out[key] as number) * f * 100) / 100;
    return out;
  };
  const base = {
    name: capital(name),
    query: str(o.zoekterm, 60) || name,
    unit: (o.eenheid === 'ml' ? 'ml' : 'g') as Unit,
    confidence: 'hoog' as Confidence,
    portion: str(o.portie, 30),
    label: true,
  };
  // Meer dan 900 kcal of 100 g eiwit/koolhydraten/vet per 100 g kan niet: dan zijn het waarden per portie.
  if (o.per_portie === true || kcal > 900 || e > 100 || k > 100 || v > 100) {
    // Meer dan 900 kcal per 100 g kan niet (puur vet): dan klopt het gewicht niet en tellen we in porties.
    if (g > 0 && (kcal * 100) / g <= 900) return { ...base, grams: round1(g), per: scale(100 / g) };
    return { ...base, portion: base.portion || '1 portie', grams: 100, per: raw, servingOnly: true };
  }
  return { ...base, grams: g > 0 ? round1(g) : 100, per: raw };
}

function slug(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

/**
 * Product dat de AI eerder alleen schatte (merkproduct niet opgezocht, of `ai:`-schatting) en dat je daarna niet zelf
 * hebt aangepast (bewerken haalt de notitie weg). Zo'n oude schatting wint niet van een nieuw antwoord.
 */
export function isStaleAiFood(f: Food): boolean {
  return (f.id.startsWith('merk:') || f.id.startsWith('ai:')) && /^Schatting door de AI/.test(f.note ?? '');
}

/** Product met de schatting van de AI, voor als NEVO en je eigen producten niets opleveren. */
export function aiFood(item: PhotoItem): Food {
  return {
    id: 'ai:' + (slug(item.name) || 'onbekend'),
    name: item.name,
    per: { ...item.per },
    unit: item.unit,
    note: 'Schatting door de AI op basis van een foto. Pas de waarden aan als je ze weet.',
    source: 'eigen',
  };
}

/** Eigen product voor een merkproduct of gerecht van een keten (bijv. Big Mac van McDonald's). */
export function brandFood(item: PhotoItem): Food {
  const f: Food = {
    id: 'merk:' + (slug(`${item.brand ?? ''} ${item.name}`) || 'product'),
    name: item.name,
    brand: item.brand,
    per: { ...item.per },
    unit: item.unit,
    note: item.web
      ? `Voedingswaarden opgezocht op internet door de AI${item.webSource ? ` (bron: ${item.webSource})` : ''}. Kijk ze na.`
      : 'Schatting door de AI: de waarden zoals de AI ze kent, niet op internet opgezocht. Pas ze aan als je ze weet.',
    source: 'eigen',
  };
  if (item.portionG) {
    f.servingG = item.portionG;
    f.servingLabel = /^1\s/.test(item.portion) ? item.portion : item.unit === 'ml' ? '1 portie' : '1 stuk';
  }
  return f;
}

/** Id van een product van een etiket: naam plus kcal, zodat twee naamloze etiketten elkaar niet overschrijven. */
export function labelId(name: string, kcal: number): string {
  return `label:${slug(name) || 'product'}-${Math.round(kcal)}`;
}

/** Product met precies de waarden van het etiket of de screenshot. */
export function labelFood(item: PhotoItem): Food {
  const f: Food = {
    id: labelId(item.name, item.per.kcal),
    name: item.name,
    per: { ...item.per },
    unit: item.unit,
    note: 'Waarden overgenomen van een etiket of screenshot door de AI. Kijk ze na.',
    source: 'eigen',
  };
  if (item.servingOnly) {
    f.servingG = 100;
    f.servingLabel = /^1\s/.test(item.portion) ? item.portion : '1 portie';
    f.servingOnly = true;
  } else if (/^1\s/.test(item.portion) && item.grams > 0) {
    f.servingG = item.grams;
    f.servingLabel = item.portion;
  }
  return f;
}

/** Andere naam voor een product van een etiket (de AI zag er geen, of een verkeerde). */
export function renameLabel(food: Food, name: string): Food {
  return { ...food, name, id: labelId(name.trim() || 'product', food.per.kcal) };
}

export type MatchSource = 'nevo' | 'mine' | 'ai' | 'label' | 'merk';

export type Match = {
  item: PhotoItem;
  food: Food;
  grams: number;
  source: MatchSource;
  /** Andere passende producten om uit te kiezen. */
  alternatives: Food[];
};

export type Finders = {
  nevo: (query: string) => Food[];
  mine: (query: string) => Food[];
};

/** Zoektermen van specifiek naar algemeen: "rijst wit gekookt" → "rijst wit" → "rijst", daarna de naam. */
export function queriesFor(item: PhotoItem): string[] {
  const out: string[] = [];
  const add = (q: string) => {
    const t = q.trim();
    if (t.length >= 2 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  const words = item.query.split(/\s+/).filter(Boolean);
  for (let n = words.length; n >= 1; n--) {
    // Het laatste losse woord alleen als het lang genoeg is ("kip" is te vaag, "broccoli" niet).
    if (n === 1 && words.length > 1 && words[0].length < 5) break;
    add(words.slice(0, n).join(' '));
  }
  add(item.name);
  return out;
}

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();
}

const PREP = /\b(gekookt|gebakken|bereid|gegrild|gestoofd|gesmoord|gefrituurd|gezet|geroosterd)\b/;
const RAW = /\b(rauw|onbereid)\b/;
/** Vormen die je bijna nooit zo eet: poeder, concentraat, droog product. */
const NOT_EATEN = /\b(poeder|geconcentreerd|droog|onbereid|concentraat)\b/;
const LIGHT = /\b(light|zero|zoetstof)\b/;

/**
 * Hoe goed past een NEVO-product bij wat de AI zag (lager is beter). Begint bij de plek in de
 * zoekresultaten en weegt mee: woorden uit naam en zoekterm, bereid of rauw, en vormen die je niet eet.
 */
export function fitScore(food: Food, item: PhotoItem, rank: number): number {
  const name = norm(food.name);
  const words = name.split(' ');
  const want = norm(`${item.query} ${item.name}`);
  let score = rank * 2;
  const seen = new Set<string>();
  for (const w of want.split(' ')) {
    if (!w || seen.has(w)) continue;
    seen.add(w);
    // Korte woorden ("ei") alleen als heel woord, anders vindt "ei" ook "prei".
    if (w.length < 3) {
      if (words.some((n) => n.replace(/-$/, '') === w)) score -= 10;
      continue;
    }
    // "witte rijst" ↔ "rijst witte", "volkorenbrood" ↔ "tarwebrood volkoren": ook stammen en samenstellingen tellen.
    const stem = w.length > 5 ? w.slice(0, -1) : w;
    if (words.some((n) => n.startsWith(stem) || (n.length >= 4 && w.includes(n.replace(/-$/, ''))))) score -= 10;
  }
  if (PREP.test(want)) {
    if (PREP.test(name)) score -= 15;
    if (RAW.test(name)) score += 20;
  }
  if (NOT_EATEN.test(name) && !NOT_EATEN.test(want)) score += 25;
  // Light/zero zie je niet op een foto: alleen als de AI of je hint het noemt.
  if (LIGHT.test(name) && !LIGHT.test(want)) score += 12;
  // Gemiddelde of naturel variant als standaard ("Kiwi gem", "Beschuit naturel").
  if (/\b(gem|naturel)\b/.test(name)) score -= 4;
  return score + words.length;
}

/** Koppelt één onderdeel aan het best passende product. Eigen producten met dezelfde naam gaan voor. */
export function matchItem(item: PhotoItem, find: Finders): Match {
  // Je eigen product dat precies zo heet (bijv. een favoriete "Kipfilet" van de slager) wint.
  const lower = item.name.toLowerCase();
  // Een oude, niet aangepaste schatting van de AI telt niet mee: het nieuwe antwoord vervangt hem (zelfde id).
  const mine = find.mine(item.name).filter((f) => !isStaleAiFood(f));
  const own = mine.find((f) => f.name.toLowerCase() === lower);

  // Kandidaten uit NEVO voor alle zoektermen; specifiekere zoektermen tellen iets zwaarder.
  const cand = new Map<string, { food: Food; score: number }>();
  queriesFor(item).forEach((q, qi) => {
    find.nevo(q).slice(0, 10).forEach((f, i) => {
      const score = fitScore(f, item, i) + qi * 3;
      const prev = cand.get(f.id);
      if (!prev || score < prev.score) cand.set(f.id, { food: f, score });
    });
  });
  const ranked = [...cand.values()].sort((a, b) => a.score - b.score).map((c) => c.food);
  const best = ranked[0] ?? null;

  // Etiket of screenshot: de getallen van de foto winnen; NEVO en je eigen producten blijven als keuze.
  if (item.label) {
    const food = labelFood(item);
    const alts: Food[] = [];
    const seen = new Set<string>([food.id]);
    for (const f of [...(own ? [own] : []), ...ranked.slice(0, 5), ...mine.slice(0, 3)]) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      alts.push(f);
    }
    return { item, food, grams: item.grams, source: 'label', alternatives: alts.slice(0, 8) };
  }

  // Merkproduct: je eigen product met dezelfde naam wint (misschien heb je de waarden verbeterd), anders een eigen
  // product met de opgezochte waarden. NEVO staat erbij als keuze. Een eerdere schatting van de AI die je niet zelf hebt
  // aangepast (bewerken haalt de notitie weg) wint niet: het nieuwe antwoord vervangt hem (zelfde id).
  if (item.brand && !own) {
    const food = brandFood(item);
    const alts: Food[] = [];
    const seen = new Set<string>([food.id]);
    for (const f of [...ranked.slice(0, 5), ...mine.slice(0, 3)]) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      alts.push(f);
    }
    return { item, food, grams: item.grams, source: 'merk', alternatives: alts.slice(0, 8) };
  }

  const ai = aiFood(item);
  const food = own ?? best ?? ai;
  const source: MatchSource = own ? 'mine' : best ? 'nevo' : 'ai';
  const alts: Food[] = [];
  const seen = new Set<string>([food.id]);
  for (const f of [...ranked.slice(0, 5), ...mine.slice(0, 3), ai]) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    alts.push(f);
  }
  return { item, food, grams: item.grams, source, alternatives: alts.slice(0, 8) };
}

export function matchAll(result: PhotoResult, find: Finders): Match[] {
  return result.items.map((i) => matchItem(i, find));
}

/** Totaal kcal en macro's van de gekozen producten en hoeveelheden. */
export function photoTotals(list: { food: Food; grams: number }[]): { kcal: number; e: number; k: number; v: number } {
  const t = { kcal: 0, e: 0, k: 0, v: 0 };
  for (const { food, grams } of list) {
    t.kcal += (food.per.kcal * grams) / 100;
    t.e += (food.per.e * grams) / 100;
    t.k += (food.per.k * grams) / 100;
    t.v += (food.per.v * grams) / 100;
  }
  return t;
}

/** Nederlandse foutmelding voor een antwoord van de functie dat niet goed ging. */
/** Heeft meteen opnieuw proberen zin? Niet als je daglimiet op is of als je moet inloggen. */
export function canRetryPhoto(code: string | undefined): boolean {
  return code !== 'limit' && code !== 'not_signed_in';
}

export function photoError(status: number, body: unknown): string {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const msg = typeof b.message === 'string' ? b.message : '';
  if (msg) return msg;
  if (status === 401 || status === 403) return 'Je bent uitgelogd. Log opnieuw in.';
  if (status === 404) return 'Fotoherkenning staat nog niet op de server.';
  if (status === 413) return 'De foto is te groot. Probeer het opnieuw.';
  if (status === 429) return 'Even te veel foto’s. Probeer het straks opnieuw.';
  return `Herkennen lukte niet (${status}). Probeer het opnieuw.`;
}
