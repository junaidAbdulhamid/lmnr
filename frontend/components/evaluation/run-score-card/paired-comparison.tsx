"use client";

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { type PairedScoreComparison, pairedComparisonLabel } from "@/lib/evaluation/paired-bootstrap";
import { cn } from "@/lib/utils";

export type PairedComparisonStatus = "loading" | "error" | "ready";

interface PairedComparisonNoteProps {
  status: PairedComparisonStatus;
  comparison: PairedScoreComparison | undefined;
  nCurrentTasks: number | undefined;
  nComparedTasks: number | undefined;
  replicates: number | undefined;
  level: number | undefined;
}

const STATE_CLASS: Record<PairedScoreComparison["state"], string> = {
  indistinguishable: "text-amber-600 dark:text-amber-500",
  differs: "text-foreground",
  identical: "text-muted-foreground",
  too_few: "text-muted-foreground",
  no_match: "text-muted-foreground",
};

function formatBound(value: number): string {
  const abs = Math.abs(value);
  const digits = abs === 0 ? 0 : abs < 0.01 ? 4 : abs < 10 ? 3 : 2;
  const text = value.toFixed(digits);
  return Number(text) === 0 ? "0" : text;
}

function sizeLine(
  comparison: PairedScoreComparison,
  nCurrentTasks: number | undefined,
  nComparedTasks: number | undefined
): string {
  const current = nCurrentTasks ?? comparison.nCurrent;
  const compared = nComparedTasks ?? comparison.nCompared;
  return `${comparison.nMatched} matched · ${current} vs ${compared} tasks`;
}

function explanation(state: PairedScoreComparison["state"], nMatched: number): string {
  switch (state) {
    case "indistinguishable":
      return "The 95% interval includes 0. The gap above can still look like a win; at this n it is not distinguishable from noise.";
    case "differs":
      return "The 95% interval excludes 0, so the paired mean difference is larger than the resampled noise at this n.";
    case "identical":
      return "Every matched task scored the same in both runs, so the difference is 0.";
    case "too_few":
      return `A 95% interval needs at least 2 matched tasks. This score has ${nMatched}.`;
    case "no_match":
      return "No task id has this score in both runs, so there is nothing to pair.";
  }
}

// Shown under a score only while the aggregation is Average. The interval is
// for the mean of paired task differences; it does not describe min, median, or a percentile.
export default function PairedComparisonNote({
  status,
  comparison,
  nCurrentTasks,
  nComparedTasks,
  replicates,
  level,
}: PairedComparisonNoteProps) {
  if (status === "loading") {
    return <p className="text-[11px] leading-tight text-muted-foreground">Comparing…</p>;
  }
  if (status === "error") {
    return <p className="text-[11px] leading-tight text-muted-foreground">Comparison unavailable</p>;
  }

  const resolved: PairedScoreComparison = comparison ?? {
    state: "no_match",
    nMatched: 0,
    nCurrent: 0,
    nCompared: 0,
    meanDifference: null,
    ciLow: null,
    ciHigh: null,
  };
  const label = pairedComparisonLabel(resolved.state);
  const percent = Math.round((level ?? 0.95) * 100);
  const draws = replicates ?? 0;

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-paired-state={resolved.state}
            className="mt-0.5 flex flex-col items-start gap-0.5 text-left"
          >
            <span
              className={cn("whitespace-nowrap text-[11px] font-medium leading-tight", STATE_CLASS[resolved.state])}
            >
              {label}
            </span>
            <span className="whitespace-nowrap text-[11px] leading-tight tabular-nums text-muted-foreground">
              {sizeLine(resolved, nCurrentTasks, nComparedTasks)}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-xs space-y-1.5 text-left font-normal">
          <p>{explanation(resolved.state, resolved.nMatched)}</p>
          <p>
            Each task is the mean of the trials that reported this score. A trial that left it out is skipped, not
            scored as 0. Tasks are matched by task id, and the interval resamples those tasks ({draws.toLocaleString()}{" "}
            draws, seeded). The numbers above are each run&apos;s own average. This is the paired difference on shared
            tasks, so it is not that gap when the two runs cover different tasks.
          </p>
          <p className="tabular-nums">
            {resolved.nMatched} matched · {resolved.nCurrent} vs {resolved.nCompared} reported this score
            {nCurrentTasks != null && nComparedTasks != null
              ? ` · ${nCurrentTasks} vs ${nComparedTasks} tasks in the runs`
              : ""}
          </p>
          {resolved.meanDifference != null && (
            <p className="tabular-nums">Mean difference {formatBound(resolved.meanDifference)} (this run − compared)</p>
          )}
          {resolved.ciLow != null && resolved.ciHigh != null && (
            <p className="tabular-nums">
              {percent}% CI [{formatBound(resolved.ciLow)}, {formatBound(resolved.ciHigh)}]
            </p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
