import { type NextRequest } from "next/server";
import { prettifyError } from "zod/v4";

import { parseUrlParams } from "@/lib/actions/common/utils";
import { getEvaluationComparison, GetEvaluationComparisonSchema } from "@/lib/actions/evaluation/compare";
import { apiHandler } from "@/lib/api/api-handler";

// Paired bootstrap for the compare view. `targetId` is the run on the left of
// the header (the one this run is compared against). Both ids are checked
// against the project before scores are read; see getEvaluationComparison.
export const GET = apiHandler<{ projectId: string; evaluationId: string }>(async (req: NextRequest, ctx) => {
  const { projectId, evaluationId } = await ctx.params;

  const parseResult = parseUrlParams(
    req.nextUrl.searchParams,
    GetEvaluationComparisonSchema.omit({ evaluationId: true, projectId: true })
  );

  if (!parseResult.success) {
    return Response.json({ error: prettifyError(parseResult.error) }, { status: 400 });
  }

  const result = await getEvaluationComparison({
    ...parseResult.data,
    projectId,
    evaluationId,
  });

  return Response.json(result);
});
