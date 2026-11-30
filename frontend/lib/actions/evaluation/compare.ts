import { and, eq, inArray } from "drizzle-orm";
import { compact } from "lodash";
import { z } from "zod/v4";

import { GetEvaluationStatisticsSchema } from "@/lib/actions/evaluation";
import { buildEvalStatsQuery, type EvalQueryColumn } from "@/lib/actions/evaluation/query-builder";
import { getSearchTraceIds } from "@/lib/actions/evaluation/search";
import { executeQuery } from "@/lib/actions/sql";
import { db } from "@/lib/db/drizzle";
import { evaluations } from "@/lib/db/migrations/schema";
import { assertBothEvaluationsInProject } from "@/lib/evaluation/authorize-evaluation-pair";
import {
  pairedBootstrapSeed,
  type PairedBootstrapComparison,
  compareTaskScores,
} from "@/lib/evaluation/paired-bootstrap";
import { perTaskScoreMeans, type TrialScoreRow } from "@/lib/evaluation/task-groups";

export const GetEvaluationComparisonSchema = GetEvaluationStatisticsSchema.extend({
  targetId: z.guid(),
});

type ComparisonInput = z.infer<typeof GetEvaluationComparisonSchema>;

async function loadTrialScores(
  input: ComparisonInput,
  evaluationId: string,
  createdAt: string
): Promise<TrialScoreRow[]> {
  const searchTraceIds = await getSearchTraceIds(input.projectId, input.search, input.searchIn, createdAt);
  // Same short-circuit as the single-run stats: a search that hit nothing
  // must not fall through to the unfiltered run.
  if (input.search && searchTraceIds.length === 0) return [];

  let columns: EvalQueryColumn[] = [];
  if (input.columns) {
    try {
      columns = JSON.parse(input.columns) as EvalQueryColumn[];
    } catch {
      columns = [];
    }
  }

  const { query, parameters } = buildEvalStatsQuery({
    evaluationId,
    traceIds: searchTraceIds,
    filters: compact(input.filter),
    columns,
  });

  return executeQuery<TrialScoreRow>({ query, parameters, projectId: input.projectId });
}

/**
 * Paired bootstrap of the mean per-task score difference between this run and
 * `targetId`. Computed here, not in the browser: both runs' trials have to be
 * read, and the caller must be allowed to see both.
 */
export const getEvaluationComparison = async (input: ComparisonInput): Promise<PairedBootstrapComparison> => {
  const { projectId, evaluationId, targetId } = input;

  const owned = await db.query.evaluations.findMany({
    where: and(eq(evaluations.projectId, projectId), inArray(evaluations.id, [evaluationId, targetId])),
    columns: { id: true, projectId: true, createdAt: true },
  });
  const currentRow = owned.find((row) => row.id === evaluationId);
  const comparedRow = owned.find((row) => row.id === targetId);
  // Throws before either ClickHouse read. A target in another project is not
  // in `owned`, so it fails this check the same way a missing id does.
  const { current, compared } = assertBothEvaluationsInProject(projectId, currentRow, comparedRow);

  const [currentRows, comparedRows] = await Promise.all([
    loadTrialScores(input, evaluationId, current.createdAt),
    loadTrialScores(input, targetId, compared.createdAt),
  ]);

  return compareTaskScores(perTaskScoreMeans(currentRows), perTaskScoreMeans(comparedRows), {
    // The ids and the score name fix the resample. Same scores → same interval
    // on every refresh; a different pair does not share a stream.
    seedFor: (scoreName) => pairedBootstrapSeed([evaluationId, targetId, scoreName]),
  });
};
