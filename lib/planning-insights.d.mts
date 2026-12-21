type WorkSet = {
  date: string; kg: number | null; reps: number; rir: number | null; rpe: number | null;
};
type WeightWindow = { from: string; to: string; weightDays: number; averageKg: number | null };
type EnergyWindow = WeightWindow & {
  intakeDays: number; averageKcal: number | null; estimatedDays: number;
  excluded: { noRecord: number; incomplete: number; missingKcal: number };
  stepsDays: number; averageSteps: number | null; activeKcalDays: number; averageActiveKcal: number | null;
};
export type PlanningInsights = {
  available: true; targetDate: string; asOf: string; healthRevision: number; inventoryRevision: number | null;
  strength: {
    windowDays: number; omittedCount: number;
    comparisons: {
      name: string; equipment: string; loadBasis: string; trend: 'up' | 'down' | 'mixed' | 'steady';
      previous: WorkSet; latest: WorkSet;
    }[];
  };
  recovery: {
    status: 'review' | 'insufficient' | 'no_flag'; consecutiveDays: number;
    lastTrainingDate: string | null; sleepMinutes: number | null; sleepDate: string | null;
    baselineSleepMinutes: number | null; baselineDays: number; signals: string[];
  };
  energy: {
    available: boolean; status: 'insufficient' | 'stable' | 'review'; basis: 'reported_food_only';
    asOfDate: string; intakeDays: number | null; averageKcal: number | null; weightChangeKg: number | null;
    weightPeriodDays: 14 | 7 | null; intakeChangeKcal: number | null; stepsChange: number | null;
    activeKcalChange: number | null; signals: string[]; current: EnergyWindow | null; previous: EnergyWindow | null;
    weightComparison: { previous: WeightWindow; current: WeightWindow } | null;
  };
  guidance: {
    trainingStatus: 'completed' | 'planned' | 'none'; trainingTime: string | null;
    meal: 'training' | 'recovery' | 'routine' | 'insufficient'; training: 'review' | 'compare' | 'baseline';
    mealAdvice: string; trainingAdvice: string; energyAdvice: string;
    goal?: {
      weightGoal: 'maintain' | 'lose' | 'gain' | null; direction: 'no_clear_shift' | 'same_direction' | 'review' | null;
      foodKcalRange: [number, number] | null; food: 'below' | 'within' | 'above' | null;
    };
  };
};
export function planningInsights(inventory: unknown, health: unknown, options?: {
  targetDate?: unknown; today?: string; exercise?: unknown; trainingTime?: unknown;
  weightGoal?: unknown; foodKcalRange?: unknown;
}): PlanningInsights | { available: false; targetDate: string; asOf: string; reason: string };
