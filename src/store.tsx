import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_GOALS, Goals, Profile, WeightEntry, dailyWeights, dateKey } from './logic/calc';
import type { Food } from './logic/off';
import type { ImportEntry } from './logic/importer';
import { BackupState, mergeBackup } from './logic/backup';
import type { SyncState } from './logic/sync';
import { applyFrom, plainGoals, recordChange } from './logic/goalhistory';
import { DefaultItem, WeekdayDefaults, defaultFromDay, markDone, weekdayOf } from './logic/dayplan';
import { BarcodeMap, linkCode, moveLinks, unlinkCode } from './logic/barcodes';

export type MealId = 'ontbijt' | 'lunch' | 'diner' | 'snacks';

export const MEALS: { id: MealId; label: string }[] = [
  { id: 'ontbijt', label: 'Ontbijt' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'diner', label: 'Diner' },
  { id: 'snacks', label: 'Snacks' },
];

export function mealLabel(id: MealId): string {
  return MEALS.find((m) => m.id === id)?.label ?? id;
}

/** Welke maaltijd past bij het tijdstip, voor de grote +-knop. */
export function mealForNow(d = new Date()): MealId {
  const h = d.getHours() + d.getMinutes() / 60;
  if (h < 10.5) return 'ontbijt';
  if (h < 15) return 'lunch';
  if (h < 20.5) return 'diner';
  return 'snacks';
}

export type LogEntry = { id: string; date: string; meal: MealId; food: Food; grams: number };
export type FavMealItem = { food: Food; grams: number };
export type FavMeal = { id: string; name: string; items: FavMealItem[] };

export type AppState = {
  version: 1;
  profile: Profile | null;
  goals: Goals;
  log: LogEntry[];
  weights: WeightEntry[];
  foods: Record<string, Food>;
  favorites: string[];
  recent: string[];
  lastPortion: Record<string, number>;
  favMeals: FavMeal[];
  imports: string[];
  /** Standaard per weekdag ('0' = zondag) en de dagen waarvoor je het voorstel al hebt beantwoord. */
  weekdayDefaults: WeekdayDefaults;
  defaultsDone: string[];
  /** Eigen barcode-koppelingen: barcode → product-id ('' = losgekoppeld). Zie logic/barcodes.ts. */
  barcodes: BarcodeMap;
};

const EMPTY: AppState = {
  version: 1,
  profile: null,
  goals: DEFAULT_GOALS,
  log: [],
  weights: [],
  foods: {},
  favorites: [],
  recent: [],
  lastPortion: {},
  favMeals: [],
  imports: [],
  weekdayDefaults: {},
  defaultsDone: [],
  barcodes: {},
};

const KEY = 'fft-state-v1';

function rememberFood(s: AppState, food: Food, grams?: number): AppState {
  return {
    ...s,
    foods: { ...s.foods, [food.id]: food },
    recent: [food.id, ...s.recent.filter((id) => id !== food.id)].slice(0, 40),
    lastPortion: grams != null ? { ...s.lastPortion, [food.id]: grams } : s.lastPortion,
  };
}

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** Sleutel om te herkennen of een favoriete maaltijd precies deze producten bevat. */
export function itemsKey(items: FavMealItem[]): string {
  return items
    .map((i) => `${i.food.id}@${Math.round(i.grams * 10) / 10}`)
    .sort()
    .join('|');
}

type Actions = {
  setProfile: (p: Profile, targetWeight?: number, startWeight?: number) => void;
  setGoals: (patch: Partial<Goals>) => void;
  /** Laat de huidige doelen ingaan op deze datum (ook in het verleden); eerdere dagen houden hun oude doel. */
  setGoalsFrom: (date: string) => void;
  addEntry: (date: string, meal: MealId, food: Food, grams: number) => void;
  updateEntry: (id: string, grams: number) => void;
  removeEntry: (id: string) => void;
  /** Verplaatst een gelogd product naar een andere maaltijd (zelfde dag, zelfde hoeveelheid). */
  moveEntry: (id: string, meal: MealId) => void;
  toggleFavorite: (food: Food) => void;
  /** Bewaart een product. `replacesId`: het product dat hiermee wordt vervangen (de favoriet verhuist mee). */
  saveFood: (food: Food, replacesId?: string) => void;
  /** Koppelt een barcode aan dit product (een eerdere koppeling van die barcode vervalt) en bewaart het product. */
  linkBarcode: (code: string, food: Food) => void;
  unlinkBarcode: (code: string) => void;
  addWeight: (date: string, kg: number) => void;
  removeWeight: (date: string) => void;
  toggleFavMeal: (name: string, items: FavMealItem[]) => void;
  removeFavMeal: (id: string) => void;
  renameFavMeal: (id: string, name: string) => void;
  /** Nieuwe, nog lege favoriete maaltijd; geeft het id terug. */
  createFavMeal: (name: string) => string;
  addFavMealItem: (id: string, food: Food, grams: number) => void;
  updateFavMealItem: (id: string, index: number, grams: number) => void;
  removeFavMealItem: (id: string, index: number) => void;
  addFavMealTo: (fav: FavMeal, date: string, meal: MealId) => void;
  /** Bewaart de huidige inhoud van deze dag als standaard voor die weekdag (vervangt een bestaande standaard). */
  setWeekdayDefault: (day: string) => void;
  clearWeekdayDefault: (weekday: number) => void;
  /** Neemt de voorgestelde producten over in deze dag (alleen lege maaltijden) en onthoudt dat je gekozen hebt. */
  acceptDayOffer: (day: string, items: DefaultItem[]) => void;
  /** Slaat het voorstel voor deze dag over; er wordt niets toegevoegd. */
  skipDayOffer: (day: string) => void;
  importData: (id: string, entries: ImportEntry[], favMeals: { name: string; meal: MealId }[]) => void;
  /** Reservekopie terugzetten (samenvoegen, bestaande gegevens blijven staan). */
  restoreBackup: (backup: BackupState, withProfile: boolean) => void;
  /** Voor de cloud-sync: functionele update op de nieuwste state, met een resultaat terug. */
  syncApply: <R>(f: (s: SyncState) => { state: SyncState; result: R }) => Promise<R>;
  /** Voor de cloud-sync: de nieuwste state (ook als die nog niet getekend is). */
  readState: () => Promise<AppState>;
};

type Ctx = { state: AppState; loaded: boolean; actions: Actions };

const AppCtx = createContext<Ctx | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((raw) => {
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<AppState>;
          setState({ ...EMPTY, ...parsed, goals: { ...DEFAULT_GOALS, ...(parsed.goals ?? {}) } });
        }
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    if (!loaded) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      AsyncStorage.setItem(KEY, JSON.stringify(state)).catch(() => {});
    }, 300);
  }, [state, loaded]);

  const addEntry = useCallback((date: string, meal: MealId, food: Food, grams: number) => {
    setState((s) => ({ ...rememberFood(s, food, grams), log: [...s.log, { id: uid(), date, meal, food, grams }] }));
  }, []);

  const actions: Actions = useMemo(
    () => ({
      setProfile: (p, targetWeight, startWeight) =>
        setState((s) => {
          let weights = s.weights;
          if (startWeight != null) {
            const today = dateKey(new Date());
            weights = [...s.weights.filter((w) => w.date !== today), { date: today, kg: startWeight }];
          }
          const next = targetWeight != null ? { ...plainGoals(s.goals), targetWeight } : plainGoals(s.goals);
          return {
            ...s,
            profile: p,
            weights,
            goals: recordChange(s.profile, s.goals, p, next, dateKey(new Date())),
          };
        }),
      setGoals: (patch) =>
        setState((s) => {
          const { since: _s, history: _h, ...plainPatch } = patch;
          const next = { ...plainGoals(s.goals), ...plainPatch };
          return { ...s, goals: recordChange(s.profile, s.goals, s.profile, next, dateKey(new Date())) };
        }),
      setGoalsFrom: (date) => setState((s) => ({ ...s, goals: applyFrom(s.goals, date) })),
      addEntry,
      updateEntry: (id, grams) =>
        setState((s) => {
          const e = s.log.find((x) => x.id === id);
          return {
            ...s,
            log: s.log.map((x) => (x.id === id ? { ...x, grams } : x)),
            lastPortion: e ? { ...s.lastPortion, [e.food.id]: grams } : s.lastPortion,
          };
        }),
      removeEntry: (id) => setState((s) => ({ ...s, log: s.log.filter((x) => x.id !== id) })),
      moveEntry: (id, meal) => setState((s) => ({ ...s, log: s.log.map((x) => (x.id === id && x.meal !== meal ? { ...x, meal } : x)) })),
      toggleFavorite: (food) =>
        setState((s) => {
          const on = s.favorites.includes(food.id);
          return {
            ...s,
            foods: { ...s.foods, [food.id]: food },
            favorites: on ? s.favorites.filter((id) => id !== food.id) : [food.id, ...s.favorites],
          };
        }),
      saveFood: (food, replacesId) =>
        setState((s) => {
          const next = { ...s, foods: { ...s.foods, [food.id]: food } };
          // Barcodes van het oude product horen voortaan bij de aangepaste versie.
          if (replacesId) next.barcodes = moveLinks(s.barcodes ?? {}, replacesId, food.id);
          if (replacesId && replacesId !== food.id && s.favorites.includes(replacesId)) {
            // Een aangepaste favoriet blijft op dezelfde plek in de lijst staan.
            const favs = s.favorites.filter((id) => id !== food.id);
            next.favorites = favs.map((id) => (id === replacesId ? food.id : id));
          }
          return next;
        }),
      linkBarcode: (code, food) =>
        setState((s) => ({
          ...s,
          // Een al bewaarde versie (bijv. met jouw portiegrootte) blijft staan.
          foods: s.foods[food.id] ? s.foods : { ...s.foods, [food.id]: food },
          barcodes: linkCode(s.barcodes ?? {}, code, food.id),
        })),
      unlinkBarcode: (code) => setState((s) => ({ ...s, barcodes: unlinkCode(s.barcodes ?? {}, code) })),
      addWeight: (date, kg) =>
        setState((s) => ({ ...s, weights: [...s.weights.filter((w) => w.date !== date), { date, kg }] })),
      removeWeight: (date) => setState((s) => ({ ...s, weights: s.weights.filter((w) => w.date !== date) })),
      toggleFavMeal: (name, items) =>
        setState((s) => {
          const key = itemsKey(items);
          const existing = s.favMeals.find((f) => itemsKey(f.items) === key);
          if (existing) return { ...s, favMeals: s.favMeals.filter((f) => f.id !== existing.id) };
          return { ...s, favMeals: [{ id: uid(), name, items }, ...s.favMeals] };
        }),
      removeFavMeal: (id) => setState((s) => ({ ...s, favMeals: s.favMeals.filter((f) => f.id !== id) })),
      renameFavMeal: (id, name) =>
        setState((s) => {
          const clean = name.trim().slice(0, 60);
          if (!clean) return s;
          return { ...s, favMeals: s.favMeals.map((f) => (f.id === id ? { ...f, name: clean } : f)) };
        }),
      createFavMeal: (name) => {
        const id = uid();
        const clean = name.trim().slice(0, 60) || 'Nieuwe maaltijd';
        setState((s) => ({ ...s, favMeals: [{ id, name: clean, items: [] }, ...s.favMeals] }));
        return id;
      },
      addFavMealItem: (id, food, grams) =>
        setState((s) => ({
          ...s,
          foods: { ...s.foods, [food.id]: food },
          favMeals: s.favMeals.map((f) => (f.id === id ? { ...f, items: [...f.items, { food, grams }] } : f)),
        })),
      updateFavMealItem: (id, index, grams) =>
        setState((s) => ({
          ...s,
          favMeals: s.favMeals.map((f) =>
            f.id === id ? { ...f, items: f.items.map((it, i) => (i === index ? { ...it, grams } : it)) } : f,
          ),
        })),
      removeFavMealItem: (id, index) =>
        setState((s) => ({
          ...s,
          favMeals: s.favMeals.map((f) => (f.id === id ? { ...f, items: f.items.filter((_, i) => i !== index) } : f)),
        })),
      addFavMealTo: (fav, date, meal) =>
        setState((s) => {
          let next = s;
          for (const it of fav.items) next = rememberFood(next, it.food, it.grams);
          return {
            ...next,
            log: [...next.log, ...fav.items.map((it) => ({ id: uid(), date, meal, food: it.food, grams: it.grams }))],
          };
        }),
      setWeekdayDefault: (day) =>
        setState((s) => {
          const items = defaultFromDay(day, s.log);
          if (!items.length) return s;
          return { ...s, weekdayDefaults: { ...s.weekdayDefaults, [String(weekdayOf(day))]: items } };
        }),
      clearWeekdayDefault: (weekday) =>
        setState((s) => {
          const next = { ...s.weekdayDefaults };
          delete next[String(weekday)];
          return { ...s, weekdayDefaults: next };
        }),
      acceptDayOffer: (day, items) =>
        setState((s) => {
          // alleen maaltijden die nog leeg zijn, ook als de dag intussen veranderd is
          const filled = new Set(s.log.filter((e) => e.date === day).map((e) => e.meal));
          const add = items.filter((i) => !filled.has(i.meal));
          let next = s;
          for (const it of add) next = rememberFood(next, it.food, it.grams);
          return {
            ...next,
            log: [...next.log, ...add.map((it) => ({ id: uid(), date: day, meal: it.meal, food: it.food, grams: it.grams }))],
            defaultsDone: markDone(s.defaultsDone, day, dateKey(new Date())),
          };
        }),
      skipDayOffer: (day) => setState((s) => ({ ...s, defaultsDone: markDone(s.defaultsDone, day, dateKey(new Date())) })),
      importData: (id, entries, favMeals) =>
        setState((s) => {
          let next = s;
          for (const e of entries) if (!e.summary) next = rememberFood(next, e.food, e.grams);
          const newFavs: FavMeal[] = favMeals
            .map((fm) => ({
              id: uid(),
              name: fm.name,
              items: entries.filter((e) => e.meal === fm.meal).map((e) => ({ food: e.food, grams: e.grams })),
            }))
            .filter((fm) => fm.items.length > 0 && !s.favMeals.some((x) => itemsKey(x.items) === itemsKey(fm.items)));
          return {
            ...next,
            log: [...next.log, ...entries.map((e) => ({ id: uid(), date: e.date, meal: e.meal, food: e.food, grams: e.grams }))],
            favMeals: [...newFavs, ...next.favMeals],
            imports: [...next.imports, id],
          };
        }),
      restoreBackup: (backup, withProfile) => setState((s) => mergeBackup(s, backup, withProfile).state),
      syncApply: <R,>(f: (s: SyncState) => { state: SyncState; result: R }) =>
        new Promise<R>((resolve) =>
          setState((s) => {
            const r = f(s);
            resolve(r.result);
            return r.state === s ? s : ({ ...s, ...r.state } as AppState);
          }),
        ),
      readState: () =>
        new Promise<AppState>((resolve) =>
          setState((s) => {
            resolve(s);
            return s;
          }),
        ),
    }),
    [addEntry],
  );

  const value = useMemo(() => ({ state, loaded, actions }), [state, loaded, actions]);
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function useApp(): Ctx {
  const c = useContext(AppCtx);
  if (!c) throw new Error('useApp buiten AppProvider');
  return c;
}

export function latestWeight(state: AppState): number | null {
  const days = dailyWeights(state.weights);
  return days.length ? days[days.length - 1].kg : null;
}
