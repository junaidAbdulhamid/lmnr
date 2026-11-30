import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NotFoundError } from "@/lib/api/errors";
import { linearQuantile } from "@/lib/evaluation/aggregation";
import { assertBothEvaluationsInProject } from "@/lib/evaluation/authorize-evaluation-pair";
import {
  bootstrapMeanCi,
  classifyPairedDifference,
  compareTaskScores,
  MIN_PAIRED_TASKS,
  PAIRED_BOOTSTRAP_REPLICATES,
  pairedBootstrapSeed,
  pairedComparisonLabel,
} from "@/lib/evaluation/paired-bootstrap";
import { perTaskScoreMeans } from "@/lib/evaluation/task-groups";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

const tasks = (rows: Record<string, Record<string, number>>): Map<string, Record<string, number>> =>
  new Map(Object.entries(rows));

describe("linearQuantile", () => {
  it("interpolates like the score-card percentiles", () => {
    // pos = (2 - 1) * 0.025 = 0.025 → 0 + 0.025 * 10
    assert.equal(linearQuantile([0, 10], 0.025), 0.25);
    assert.equal(linearQuantile([1, 2, 3, 4], 0.5), 2.5);
  });
});

describe("perTaskScoreMeans", () => {
  it("averages only the trials that reported the score", () => {
    const means = perTaskScoreMeans([
      { task_id: "a", scores: { acc: 1 } },
      { task_id: "a", scores: { acc: 0, quality: 0.5 } },
      { task_id: "a", scores: {} },
      { task_id: "b", scores: { acc: "n/a", quality: null } },
    ]);

    assert.equal(means.get("a")?.acc, 0.5);
    // The trial that omitted quality does not count as 0.
    assert.equal(means.get("a")?.quality, 0.5);
    // A task with no numeric scores still counts toward the run's size.
    assert.deepEqual(means.get("b"), {});
    assert.equal(means.size, 2);
  });
});

describe("compareTaskScores", () => {
  it("pairs by task id and does not treat a missing score as 0", () => {
    const current = perTaskScoreMeans([
      { task_id: "a", scores: { acc: 1 } },
      { task_id: "a", scores: {} },
      { task_id: "only-here", scores: { acc: 0 } },
    ]);
    const compared = perTaskScoreMeans([
      { task_id: "a", scores: { acc: 0 } },
      { task_id: "only-there", scores: { acc: 1 } },
    ]);

    const result = compareTaskScores(current, compared, { seed: 1, replicates: 200 });
    const acc = result.scores.acc;

    // Task a is 1 (the blank trial is skipped), not 0.5. only-here / only-there drop out.
    assert.equal(acc.meanDifference, 1);
    assert.equal(acc.nMatched, 1);
    assert.equal(acc.state, "too_few");
    assert.equal(acc.ciLow, null);
    assert.equal(result.nCurrentTasks, 2);
    assert.equal(result.nComparedTasks, 2);
    assert.equal(acc.nCurrent, 2);
    assert.equal(acc.nCompared, 2);
  });

  it("resamples tasks, so a task with many trials counts once", () => {
    const current = perTaskScoreMeans([
      { task_id: "a", scores: { acc: 1 } },
      { task_id: "a", scores: { acc: 1 } },
      { task_id: "a", scores: { acc: 1 } },
      { task_id: "b", scores: { acc: 0 } },
    ]);
    const compared = perTaskScoreMeans([
      { task_id: "a", scores: { acc: 0 } },
      { task_id: "b", scores: { acc: 0 } },
    ]);

    const acc = compareTaskScores(current, compared, { seed: 1, replicates: 500 }).scores.acc;
    // Trial-weighted mean would be (1+1+1+0)/4 − 0 = 0.75. Task-weighted is (1+0)/2.
    assert.equal(acc.meanDifference, 0.5);
    assert.equal(acc.nMatched, 2);
    // The two tasks are +1 and 0, so resamples include an all-zero draw and the
    // interval covers 0. Repeating task a three times must not change that.
    assert.equal(acc.state, "indistinguishable");
    assert.ok(acc.ciLow != null && acc.ciLow <= 0);
    assert.ok(acc.ciHigh != null && acc.ciHigh >= 0.5);
  });

  it("is identical when every matched task agrees, including a run compared with itself", () => {
    const run = tasks({ a: { acc: 0.2 }, b: { acc: 0.8 }, c: { acc: 1 } });
    const acc = compareTaskScores(run, run, { seed: 7 }).scores.acc;
    assert.equal(acc.state, "identical");
    assert.equal(acc.meanDifference, 0);
    assert.equal(acc.ciLow, 0);
    assert.equal(acc.ciHigh, 0);
    assert.equal(acc.nMatched, 3);
  });

  it("says indistinguishable when the interval includes 0, and differs when it excludes 0", () => {
    const noise = tasks(
      Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(i), { acc: i % 2 === 0 ? 1 : 0 }]))
    );
    const flat = tasks(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(i), { acc: 0.5 }])));
    const noisy = compareTaskScores(noise, flat, { seed: 3, replicates: 1000 }).scores.acc;
    assert.equal(noisy.meanDifference, 0);
    assert.equal(noisy.state, "indistinguishable");
    assert.ok(noisy.ciLow != null && noisy.ciLow <= 0 && noisy.ciHigh != null && noisy.ciHigh >= 0);

    const ahead = tasks(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i), { acc: 1 }])));
    const behind = tasks(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i), { acc: 0 }])));
    const gap = compareTaskScores(ahead, behind, { seed: 3, replicates: 200 }).scores.acc;
    assert.equal(gap.state, "differs");
    assert.equal(gap.ciLow, 1);
    assert.equal(gap.ciHigh, 1);
  });

  it("treats an endpoint of 0 as including 0", () => {
    assert.equal(classifyPairedDifference([0.2, -0.1], { low: 0, high: 0.2 }), "indistinguishable");
    assert.equal(classifyPairedDifference([0.2, -0.1], { low: -0.2, high: 0 }), "indistinguishable");
    assert.equal(classifyPairedDifference([0.2, 0.4], { low: 0.01, high: 0.5 }), "differs");
    assert.equal(classifyPairedDifference([0.2], null), "too_few");
    assert.equal(classifyPairedDifference([], null), "no_match");
    assert.equal(classifyPairedDifference([0, 0], { low: 0, high: 0 }), "identical");
  });

  it("reports no match when the runs share no task, and too few for a single shared task", () => {
    const none = compareTaskScores(tasks({ a: { acc: 1 } }), tasks({ b: { acc: 0 } }), { seed: 1 });
    assert.equal(none.scores.acc.state, "no_match");
    assert.equal(none.scores.acc.nMatched, 0);
    assert.equal(none.scores.acc.meanDifference, null);
    assert.equal(none.nCurrentTasks, 1);
    assert.equal(none.nComparedTasks, 1);

    const one = compareTaskScores(tasks({ a: { acc: 1 } }), tasks({ a: { acc: 0.25 } }), { seed: 1 });
    assert.equal(one.scores.acc.state, "too_few");
    assert.equal(one.scores.acc.nMatched, 1);
    assert.equal(one.scores.acc.meanDifference, 0.75);
    assert.equal(one.scores.acc.ciLow, null);
    assert.ok(MIN_PAIRED_TASKS > 1);
  });

  it("does not pair a score that only one run reported", () => {
    const result = compareTaskScores(
      tasks({ a: { acc: 1, extra: 0.2 }, b: { acc: 1, extra: 0.4 } }),
      tasks({ a: { acc: 0 }, b: { acc: 0 } }),
      { seed: 1, replicates: 20 }
    );
    assert.equal(result.scores.acc.state, "differs");
    assert.equal(result.scores.extra.state, "no_match");
    assert.equal(result.scores.extra.nCurrent, 2);
    assert.equal(result.scores.extra.nCompared, 0);
  });

  it("draws the same interval for the same seed and a different one for another seed", () => {
    const current = tasks(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [String(i), { acc: (i % 5) / 5 }])));
    const compared = tasks(
      Object.fromEntries(Array.from({ length: 25 }, (_, i) => [String(i), { acc: ((i + 2) % 5) / 5 }]))
    );
    const once = compareTaskScores(current, compared, { seed: 11, replicates: 800 }).scores.acc;
    const twice = compareTaskScores(current, compared, { seed: 11, replicates: 800 }).scores.acc;
    const other = compareTaskScores(current, compared, { seed: 12, replicates: 800 }).scores.acc;
    assert.deepEqual(once, twice);
    assert.notDeepEqual([once.ciLow, once.ciHigh], [other.ciLow, other.ciHigh]);
  });

  it("does not depend on row order", () => {
    const forward = tasks({ b: { acc: 0.2 }, a: { acc: 1 }, c: { acc: 0 } });
    const backward = tasks({ c: { acc: 0 }, a: { acc: 1 }, b: { acc: 0.2 } });
    const other = tasks({ a: { acc: 0 }, c: { acc: 0.5 }, b: { acc: 0.2 } });
    const left = compareTaskScores(forward, other, { seed: 4, replicates: 300 }).scores.acc;
    const right = compareTaskScores(backward, other, { seed: 4, replicates: 300 }).scores.acc;
    assert.deepEqual(left, right);
  });

  it("uses a percentile interval, which is not symmetric on a skewed sample", () => {
    const differences = [100, ...Array.from({ length: 40 }, () => 0)];
    const ci = bootstrapMeanCi(differences, 5, 2000, 0.95);
    const mean = differences.reduce((sum, value) => sum + value, 0) / differences.length;
    assert.ok(ci.low <= mean && mean <= ci.high);
    assert.ok(ci.high - mean > mean - ci.low);
  });

  it("keeps the seed stable and separates parts", () => {
    assert.equal(pairedBootstrapSeed(["ab", "c"]), pairedBootstrapSeed(["ab", "c"]));
    assert.notEqual(pairedBootstrapSeed(["ab", "c"]), pairedBootstrapSeed(["a", "bc"]));
    assert.equal(pairedBootstrapSeed(["eval", "target", "acc"]) >>> 0, pairedBootstrapSeed(["eval", "target", "acc"]));
  });

  it("labels each state, with the explicit indistinguishable wording", () => {
    assert.equal(pairedComparisonLabel("indistinguishable"), "Indistinguishable at this n");
    assert.equal(pairedComparisonLabel("differs"), "Differs");
    assert.equal(pairedComparisonLabel("identical"), "Identical");
    assert.equal(pairedComparisonLabel("too_few"), "Too few tasks");
    assert.equal(pairedComparisonLabel("no_match"), "No matching tasks");
  });

  it("finishes a 500-task interval within two seconds", () => {
    const current = tasks(
      Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`t${i}`, { acc: i % 3 === 0 ? 1 : 0 }]))
    );
    const compared = tasks(
      Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`t${i}`, { acc: i % 3 === 1 ? 1 : 0 }]))
    );
    const started = performance.now();
    const acc = compareTaskScores(current, compared, { seed: 9, replicates: PAIRED_BOOTSTRAP_REPLICATES }).scores.acc;
    const elapsedMs = performance.now() - started;
    assert.equal(acc.nMatched, 500);
    assert.ok(acc.ciLow != null && acc.ciHigh != null);
    assert.ok(elapsedMs < 2000, `bootstrap took ${elapsedMs.toFixed(1)} ms`);
  });
});

describe("assertBothEvaluationsInProject", () => {
  const current = { id: "00000000-0000-4000-8000-0000000000a1", projectId: PROJECT, createdAt: "2026-01-01" };
  const compared = { id: "00000000-0000-4000-8000-0000000000b2", projectId: PROJECT, createdAt: "2026-01-02" };

  it("accepts both runs when they belong to the project", () => {
    const owned = assertBothEvaluationsInProject(PROJECT, current, compared);
    assert.equal(owned.current.createdAt, current.createdAt);
    assert.equal(owned.compared.id, compared.id);
  });

  it("rejects a missing current run", () => {
    assert.throws(
      () => assertBothEvaluationsInProject(PROJECT, undefined, compared),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundError);
        assert.equal(error.status, 404);
        assert.equal(error.message, "Evaluation not found");
        return true;
      }
    );
  });

  it("rejects a missing compared run", () => {
    assert.throws(
      () => assertBothEvaluationsInProject(PROJECT, current, undefined),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundError);
        assert.equal(error.message, "Compared evaluation not found");
        return true;
      }
    );
  });

  it("rejects a current run from another project", () => {
    assert.throws(
      () => assertBothEvaluationsInProject(PROJECT, { ...current, projectId: OTHER }, compared),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundError);
        assert.equal(error.message, "Evaluation not found");
        return true;
      }
    );
  });

  it("rejects a compared run from another project", () => {
    assert.throws(
      () => assertBothEvaluationsInProject(PROJECT, current, { ...compared, projectId: OTHER }),
      (error: unknown) => {
        assert.ok(error instanceof NotFoundError);
        assert.equal(error.message, "Compared evaluation not found");
        return true;
      }
    );
  });
});
