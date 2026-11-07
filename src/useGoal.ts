import { useMemo } from 'react';
import { computeGoal, macroGrams, splitFor, GoalResult, MacroSplit } from './logic/calc';
import { settingsFor, weightOn } from './logic/goalhistory';
import { latestWeight, useApp } from './store';

export type GoalInfo = {
  weight: number;
  result: GoalResult;
  split: MacroSplit;
  grams: { e: number; k: number; v: number };
  planLabel: string;
  fiber: number;
};

const PLAN_LABELS: Record<string, string> = {
  bal: 'Gebalanceerd',
  eiwit: 'Eiwitrijk',
  low: 'Low carb',
  keto: 'Keto',
  duur: 'Duursport',
  eigen: 'Eigen',
};

/**
 * Het dagdoel. Zonder `day`: de huidige instellingen en het laatste gewicht.
 * Met `day`: de instellingen en het gewicht die op die dag golden, zodat een wijziging oude dagen niet verandert.
 */
export function useGoal(day?: string): GoalInfo | null {
  const { state } = useApp();
  return useMemo(() => {
    if (!state.profile) return null;
    const s = day ? settingsFor(day, state.profile, state.goals) : { profile: state.profile, goals: state.goals };
    const weight = (day ? weightOn(state.weights, day) : latestWeight(state)) ?? 75;
    const result = computeGoal(s.profile, weight, s.goals);
    const split = splitFor(s.goals);
    return {
      weight,
      result,
      split,
      grams: macroGrams(result.goal, split),
      planLabel: PLAN_LABELS[s.goals.planId] ?? 'Eigen',
      fiber: s.goals.fiberGoal || 30,
    };
  }, [state.profile, state.goals, state.weights, day]);
}
