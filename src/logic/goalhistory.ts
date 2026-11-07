import type { Goals, Profile, WeightEntry } from './calc';

/**
 * Geschiedenis van het dagdoel.
 *
 * Een wijziging van doelen of profiel geldt vanaf de dag van de wijziging (`Goals.since`); eerdere dagen houden
 * de instellingen die toen golden (`Goals.history`). Met `applyFrom` kun je de huidige instellingen ook met
 * terugwerkende kracht laten ingaan op een eerdere datum.
 *
 * Alles staat in `goals` zelf, zodat het vanzelf meegaat in de cloud-sync, de export en de reservekopie.
 */

/** Doelen zonder de geschiedenis-velden. */
export type PlainGoals = Omit<Goals, 'since' | 'history'>;

/** Instellingen die golden vanaf `from` tot de volgende periode (of tot `Goals.since`). */
export type GoalPeriod = { from: string; profile: Profile; goals: PlainGoals };

/** Startdatum voor "altijd al". */
export const BEGIN = '0000-01-01';

const MAX_PERIODS = 200;

export function plainGoals(g: Goals): PlainGoals {
  const { since: _s, history: _h, ...rest } = g;
  return rest;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Welke instellingen golden op `day`. */
export function settingsFor(day: string, profile: Profile, goals: Goals): { profile: Profile; goals: PlainGoals } {
  const current = { profile, goals: plainGoals(goals) };
  const hist = goals.history ?? [];
  if (!goals.since || day >= goals.since || hist.length === 0) return current;
  let pick: GoalPeriod | null = null;
  for (const p of hist) if (p.from <= day && (!pick || p.from >= pick.from)) pick = p;
  if (!pick) pick = [...hist].sort((a, b) => (a.from < b.from ? -1 : 1))[0];
  return { profile: pick.profile, goals: { ...current.goals, ...pick.goals } };
}

/**
 * Nieuwe instellingen opslaan zodat ze pas vanaf `today` gelden.
 * Geeft de nieuwe `goals` terug (met bijgewerkte `since` en `history`).
 */
export function recordChange(
  prevProfile: Profile | null,
  prevGoals: Goals,
  nextProfile: Profile | null,
  nextPlain: PlainGoals,
  today: string,
): Goals {
  const history = prevGoals.history ?? [];
  const since = prevGoals.since;
  const base: Goals = { ...nextPlain, ...(since ? { since } : {}), ...(history.length ? { history } : {}) };
  // Nog geen profiel (onboarding): niets om te bewaren.
  if (!prevProfile || !nextProfile) return base;
  // Niets veranderd, of vandaag al eerder gewijzigd: de periode van vandaag gewoon bijwerken.
  if (sameJson(prevProfile, nextProfile) && sameJson(plainGoals(prevGoals), nextPlain)) return base;
  if (since === today) return base;
  const old: GoalPeriod = { from: since ?? BEGIN, profile: prevProfile, goals: plainGoals(prevGoals) };
  const kept = history.filter((p) => p.from < old.from);
  return { ...nextPlain, since: today, history: [...kept, old].slice(-MAX_PERIODS) };
}

/**
 * Laat de huidige instellingen ingaan op `date` (mag in het verleden liggen). Perioden die op of na die datum
 * begonnen, vervallen. Dagen vóór `date` houden hun eigen instellingen.
 */
export function applyFrom(goals: Goals, date: string): Goals {
  const plain = plainGoals(goals);
  if (date <= BEGIN) return plain;
  const history = (goals.history ?? []).filter((p) => p.from < date);
  if (history.length === 0) return plain; // geen oudere periode: geldt dan voor alle dagen
  return { ...plain, since: date, history };
}

/** Datum vanaf wanneer de huidige instellingen gelden, of null als ze voor alle dagen gelden. */
export function currentSince(goals: Goals): string | null {
  return goals.since && (goals.history ?? []).length > 0 ? goals.since : null;
}

/** Het gewicht dat op `day` bekend was (laatste meting op of vóór die dag), anders de eerste meting. */
export function weightOn(weights: WeightEntry[], day: string): number | null {
  let best: WeightEntry | null = null;
  let first: WeightEntry | null = null;
  for (const w of weights) {
    if (!first || w.date < first.date) first = w;
    if (w.date <= day && (!best || w.date >= best.date)) best = w;
  }
  return (best ?? first)?.kg ?? null;
}
