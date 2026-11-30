import { NotFoundError } from "@/lib/api/errors";

export type ProjectEvaluation = { id: string; projectId: string };

/**
 * Both runs have to belong to the caller's project before any score row is read.
 * A miss is a 404, same as the single-eval routes: a run in some other project
 * is not distinguishable from a run that does not exist.
 */
export function assertBothEvaluationsInProject<T extends ProjectEvaluation, U extends ProjectEvaluation>(
  projectId: string,
  current: T | undefined,
  compared: U | undefined
): { current: T; compared: U } {
  if (!current || current.projectId !== projectId) {
    throw new NotFoundError("Evaluation not found");
  }
  if (!compared || compared.projectId !== projectId) {
    throw new NotFoundError("Compared evaluation not found");
  }
  return { current, compared };
}
