import { linearQuantile } from "@/lib/evaluation/aggregation";

// Paired comparison of two eval runs (issue #2503).
//
// The score cards already show each run's average. That gap is not a test:
// with a few dozen or a few hundred tasks it is often smaller than the noise.
// This estimates the mean of (this run − compared) on tasks both runs scored,
// and a seeded percentile 95% CI from resampling those tasks.
//
// Trials are collapsed first. A task's score is the mean of the trials that
// reported it (a missing score is not 0). The bootstrap redraws tasks, never
// trials, so a task that was run three times counts once.

export const PAIRED_BOOTSTRAP_REPLICATES = 10_000;
export const PAIRED_BOOTSTRAP_LEVEL = 0.95;
/** Two matched tasks is the smallest n whose resample can move. One task cannot. */
export const MIN_PAIRED_TASKS = 2;

export type PairedDifferenceState = "indistinguishable" | "differs" | "identical" | "too_few" | "no_match";

export type PairedScoreComparison = {
  state: PairedDifferenceState;
  /** Tasks that reported this score in both runs. */
  nMatched: number;
  /** Tasks in this run that reported this score. */
  nCurrent: number;
  /** Tasks in the compared run that reported this score. */
  nCompared: number;
  /** Mean of (this run − compared) over matched tasks. Null when nothing paired. */
  meanDifference: number | null;
  /** Percentile CI bounds. Null when no interval was computed. */
  ciLow: number | null;
  ciHigh: number | null;
};

export type PairedBootstrapComparison = {
  /** Distinct tasks in each run, whether or not they reported a given score. */
  nCurrentTasks: number;
  nComparedTasks: number;
  replicates: number;
  /** Two-sided level. 0.95 uses the 2.5th and 97.5th percentiles. */
  level: number;
  scores: Record<string, PairedScoreComparison>;
};

export type CompareTaskScoresOptions = {
  replicates?: number;
  level?: number;
  /** Used for every score when `seedFor` is omitted. */
  seed?: number;
  seedFor?: (scoreName: string) => number;
};

const DEFAULT_SEED = 0x2503c1;

/** FNV-1a over UTF-16 code units. A 0xFF byte separates parts so ["ab","c"] ≠ ["a","bc"]. */
export function pairedBootstrapSeed(parts: readonly string[]): number {
  let hash = 0x811c9dc5;
  for (const part of parts) {
    hash ^= 0xff;
    hash = Math.imul(hash, 0x01000193);
    for (let i = 0; i < part.length; i++) {
      hash ^= part.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return hash >>> 0;
}

// mulberry32. Returns a float in [0, 1).
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function meanOf(values: number[]): number {
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

/** Percentile CI of the sample mean. `values` is the paired per-task differences. */
export function bootstrapMeanCi(
  values: number[],
  seed: number,
  replicates: number,
  level: number
): { low: number; high: number } {
  const n = values.length;
  const rng = mulberry32(seed);
  const means = Array.from({ length: replicates }, () => 0);
  for (let b = 0; b < replicates; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[(rng() * n) | 0];
    means[b] = sum / n;
  }
  means.sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  return { low: linearQuantile(means, tail), high: linearQuantile(means, 1 - tail) };
}

function countWithScore(tasks: Map<string, Record<string, number>>, scoreName: string): number {
  let n = 0;
  for (const scores of tasks.values()) if (Object.prototype.hasOwnProperty.call(scores, scoreName)) n++;
  return n;
}

function matchedDifferences(
  current: Map<string, Record<string, number>>,
  compared: Map<string, Record<string, number>>,
  scoreName: string
): number[] {
  const ids: string[] = [];
  for (const id of current.keys()) {
    const left = current.get(id);
    const right = compared.get(id);
    if (!left || !right) continue;
    if (!Object.prototype.hasOwnProperty.call(left, scoreName)) continue;
    if (!Object.prototype.hasOwnProperty.call(right, scoreName)) continue;
    ids.push(id);
  }
  // Code-unit order, not locale order, so the resample is the same on every machine.
  ids.sort();
  const differences: number[] = [];
  for (const id of ids) {
    const left = current.get(id)?.[scoreName];
    const right = compared.get(id)?.[scoreName];
    if (left === undefined || right === undefined) continue;
    differences.push(left - right);
  }
  return differences;
}

export function classifyPairedDifference(
  differences: number[],
  ci: { low: number; high: number } | null
): PairedDifferenceState {
  if (differences.length === 0) return "no_match";
  if (differences.length < MIN_PAIRED_TASKS) return "too_few";
  // Exact equality is not "noise": every paired task agreed.
  if (differences.every((d) => d === 0)) return "identical";
  // No interval (shouldn't happen once n is large enough) is not a claim that the gap is noise.
  if (!ci) return "too_few";
  if (ci.low <= 0 && ci.high >= 0) return "indistinguishable";
  return "differs";
}

export function pairedComparisonLabel(state: PairedDifferenceState): string {
  switch (state) {
    case "indistinguishable":
      return "Indistinguishable at this n";
    case "differs":
      return "Differs";
    case "identical":
      return "Identical";
    case "too_few":
      return "Too few tasks";
    case "no_match":
      return "No matching tasks";
  }
}

function compareOneScore(
  current: Map<string, Record<string, number>>,
  compared: Map<string, Record<string, number>>,
  scoreName: string,
  options: { replicates: number; level: number; seed: number }
): PairedScoreComparison {
  const differences = matchedDifferences(current, compared, scoreName);
  const nMatched = differences.length;
  const base = {
    nMatched,
    nCurrent: countWithScore(current, scoreName),
    nCompared: countWithScore(compared, scoreName),
  };

  if (nMatched === 0) {
    return { ...base, state: "no_match", meanDifference: null, ciLow: null, ciHigh: null };
  }

  const meanDifference = meanOf(differences);
  if (nMatched < MIN_PAIRED_TASKS) {
    return { ...base, state: "too_few", meanDifference, ciLow: null, ciHigh: null };
  }
  if (differences.every((d) => d === 0)) {
    return { ...base, state: "identical", meanDifference: 0, ciLow: 0, ciHigh: 0 };
  }

  const ci = bootstrapMeanCi(differences, options.seed, options.replicates, options.level);
  return {
    ...base,
    state: classifyPairedDifference(differences, ci),
    meanDifference,
    ciLow: ci.low,
    ciHigh: ci.high,
  };
}

/** Pair `current` and `compared` (task id → score name → task mean) and CI every shared score. */
export function compareTaskScores(
  current: Map<string, Record<string, number>>,
  compared: Map<string, Record<string, number>>,
  options: CompareTaskScoresOptions = {}
): PairedBootstrapComparison {
  const replicates = options.replicates ?? PAIRED_BOOTSTRAP_REPLICATES;
  const level = options.level ?? PAIRED_BOOTSTRAP_LEVEL;
  const names = new Set<string>();
  for (const scores of current.values()) for (const name of Object.keys(scores)) names.add(name);
  for (const scores of compared.values()) for (const name of Object.keys(scores)) names.add(name);

  const scores: Record<string, PairedScoreComparison> = {};
  for (const name of [...names].sort()) {
    const seed = options.seedFor?.(name) ?? options.seed ?? DEFAULT_SEED;
    scores[name] = compareOneScore(current, compared, name, { replicates, level, seed });
  }

  return {
    nCurrentTasks: current.size,
    nComparedTasks: compared.size,
    replicates,
    level,
    scores,
  };
}
