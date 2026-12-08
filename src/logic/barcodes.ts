// Eigen barcode-koppelingen: jij bepaalt welk product bij een barcode hoort.
//
// Eén barcode hoort bij precies één product, maar één product kan meerdere barcodes hebben (bijv. spinazie van
// drie merken die allemaal naar NEVO "Spinazie rauw" wijzen). Opslag: `AppState.barcodes`, barcode → product-id.
// Een lege tekst ('') betekent "bewust losgekoppeld": zo blijft dat ook na samenvoegen met de cloud of een
// reservekopie zo, en valt de scanner niet terug op een oudere koppeling.
//
// Oudere manier (blijft werken): een eigen product met id `eigen:<barcode>` of een gescand product `off:<barcode>`.
// Een koppeling hier gaat daar altijd voor.
//
// Pure functies zonder runtime-imports uit andere logic-bestanden (alleen types), zie CLAUDE.md.

import type { Food } from './off';

export type BarcodeMap = Record<string, string>;

/** Een barcode zoals de scanner hem doorgeeft (genormaliseerd: alleen cijfers, 6 tot 14 lang). */
export function isBarcodeKey(code: string): boolean {
  return /^\d{6,14}$/.test(code);
}

/** Koppelt een barcode aan een product. Een eerdere koppeling van die barcode wordt vervangen. */
export function linkCode(map: BarcodeMap, code: string, foodId: string): BarcodeMap {
  if (!isBarcodeKey(code) || !foodId || map[code] === foodId) return map;
  return { ...map, [code]: foodId };
}

/** Koppelt een barcode los (blijft als "losgekoppeld" bewaard, zie boven). */
export function unlinkCode(map: BarcodeMap, code: string): BarcodeMap {
  if (!isBarcodeKey(code) || map[code] === '') return map;
  return { ...map, [code]: '' };
}

/** Na "waarden aanpassen" krijgt een product een nieuw id: de barcodes verhuizen mee. */
export function moveLinks(map: BarcodeMap, fromId: string, toId: string): BarcodeMap {
  if (!fromId || !toId || fromId === toId) return map;
  let out: BarcodeMap | null = null;
  for (const [code, id] of Object.entries(map)) {
    if (id !== fromId) continue;
    if (!out) out = { ...map };
    out[code] = toId;
  }
  return out ?? map;
}

export type BarcodeMatch = {
  food: Food;
  /** true = door jou gekoppeld (hier), false = oudere manier (eigen:/off:-product met deze barcode). */
  linked: boolean;
};

/**
 * Welk product hoort bij deze barcode, zonder internet? Eerst je eigen koppeling, dan de oudere manier.
 * null = onbekend (dan zoekt de scanner in Open Food Facts).
 */
export function resolveBarcode(map: BarcodeMap | undefined, foods: Record<string, Food>, code: string): BarcodeMatch | null {
  const m = map ?? {};
  if (Object.prototype.hasOwnProperty.call(m, code)) {
    const id = m[code];
    if (id === '') return null; // bewust losgekoppeld
    const f = foods[id];
    if (f) return { food: f, linked: true };
    // product (nog) niet op deze telefoon: dan de oudere manier proberen
  }
  const known = foods['eigen:' + code] ?? foods['off:' + code];
  // Gescande producten uit een oudere app-versie (zonder barcode-veld) halen we opnieuw op.
  if (known && (known.source === 'eigen' || known.barcode)) return { food: known, linked: false };
  return null;
}

export type ProductCode = {
  code: string;
  /** Mag je hem loskoppelen? Niet bij de eigen barcode van een product uit Open Food Facts. */
  removable: boolean;
};

/**
 * De barcodes die de scanner naar dit product laten gaan: je koppelingen, plus de barcode van het product zelf
 * (oudere manier) als die nergens anders heen is gekoppeld.
 */
export function codesFor(map: BarcodeMap | undefined, food: Food): ProductCode[] {
  const m = map ?? {};
  const out: ProductCode[] = Object.keys(m)
    .filter((c) => m[c] === food.id)
    .map((code) => ({ code, removable: true }));
  const own = food.barcode;
  if (own && !Object.prototype.hasOwnProperty.call(m, own) && (food.id === 'eigen:' + own || food.id === 'off:' + own)) {
    out.push({ code: own, removable: food.source !== 'off' });
  }
  return out.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/** Controleert wat uit een reservekopie of de cloud komt. Onbekende of kapotte regels vallen weg. */
export function parseBarcodes(raw: unknown): BarcodeMap {
  const out: BarcodeMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [code, id] of Object.entries(raw as Record<string, unknown>)) {
    if (isBarcodeKey(code) && typeof id === 'string' && id.length <= 200) out[code] = id;
  }
  return out;
}

/** Samenvoegen: per barcode wint `mine` (ook een losgekoppelde), wat daar ontbreekt komt uit `other`. */
export function mergeBarcodes(mine: BarcodeMap | undefined, other: BarcodeMap | undefined): BarcodeMap {
  return { ...(other ?? {}), ...(mine ?? {}) };
}

/** Leeg = weglaten, zodat bestaande hashes en bestanden niet veranderen zolang je niets koppelt. */
export function orUndefined(map: BarcodeMap | undefined): BarcodeMap | undefined {
  return map && Object.keys(map).length ? map : undefined;
}

/** Barcode in groepjes, makkelijker te lezen: 8 710400 123456. */
export function prettyCode(code: string): string {
  if (code.length === 13) return `${code.slice(0, 1)} ${code.slice(1, 7)} ${code.slice(7)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}
