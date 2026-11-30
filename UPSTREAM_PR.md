# Evaluation compare: paired bootstrap CI, and “Indistinguishable at this n”

Draft for a pull request into `lmnr-ai/lmnr` `dev`. Not opened. Related to [issue #2503](https://github.com/lmnr-ai/lmnr/issues/2503).

Base: `dev` at `30e4837e6ca766b6145b3d74ee8329c7755b0f24`.

## What changed

The compare view already shows each run’s average and the percent gap. That gap is not a test. This adds, for the **Average** aggregation only, a paired 95% confidence interval on the mean per-task score difference, computed on the server.

The card says one of:

- **Indistinguishable at this n** — the interval includes 0
- **Differs** — the interval excludes 0
- **Identical** — every matched task scored the same
- **Too few tasks** — fewer than 2 matched tasks
- **No matching tasks** — no shared `task_id` reported the score in both runs

Under the label: how many tasks matched, and how many tasks each run has (`42 matched · 50 vs 48 tasks`). The tooltip has the mean difference (this run − compared), the interval, and the counts of tasks that actually reported the score.

## Method

1. Both evaluation ids are loaded with `project_id` equal to the caller’s project. A miss on either is a 404, before any ClickHouse read. Project membership is still the middleware check on `/api/projects/...`.
2. Trials are grouped by `task_id`. A task’s score is the mean of the trials that reported it. A trial that omitted the score is left out of that mean. It is not a 0.
3. Tasks are matched on `task_id`. The statistic is the mean of (this run − compared) over tasks that have the score on both sides.
4. The interval is a percentile bootstrap: 10,000 resamples of those **tasks** (not trials), seed from the two evaluation ids and the score name (FNV-1a + mulberry32), so the same scores always draw the same interval. Endpoints are the 2.5th and 97.5th percentiles, linear interpolation, the same quantile the score cards use for p90/p95/p99.
5. The route is `GET /api/projects/:projectId/evaluations/:evaluationId/compare?targetId=...` and it honors the same search and filters as the existing stats request, so the interval describes the rows on screen.
6. The label is hidden unless the aggregation picker is Average. The interval is for the mean. It does not describe min, median, or a percentile.

The numbers on the card are still each run’s own average over its tasks. The interval is the paired difference. Those are the same number only when both runs scored the same tasks. The tooltip says so.

## Limitations

- Two matched tasks is the smallest sample that gets an interval. At that size the interval is coarse: if the two task differences are `1` and `0`, resamples include an all-zero draw and the label is indistinguishable.
- Percentile bootstrap, not BCa and not a paired t or sign test. Coverage at small n is approximate.
- A constant non-zero difference (every matched task moved by the same amount) has a zero-width interval and is labeled Differs. There is no within-task noise left once trials have been averaged.
- The endpoint does not report a minimum detectable difference. That was optional on the issue and is not in this change.
- Filters and search are applied independently to each run, the same way the two stats requests already work. A search that hits traces in only one run shrinks that side only.
- Shared (public) evaluation pages do not compare two runs, so they do not grow this label.

## Latency

Timed on the statistic itself, 10,000 resamples, no database. One Node process:

| Case                                            | Time             |
| ----------------------------------------------- | ---------------- |
| 500 tasks, 1 score                              | 38.4 ms          |
| 500 tasks, 8 scores                             | 281.4 ms         |
| 44 SWE-bench Verified pairs, 500 tasks, 1 score | 1,416.7 ms total |

The compare route also reads both runs’ trials. That is the same query the stats route already runs, twice, in parallel. The ClickHouse round trip was not timed: `docker compose` is not installed here (`docker compose` is an unknown command; the engine is), so `docker-compose-local-dev.yml` was not brought up.

## How many headline gaps were noise

**Synthetic, zero true difference.** 200 independent pairs. Each task is Bernoulli(0.7) on both runs, drawn independently. An apparent win is a paired mean strictly above 0. “Noise” means that win’s 95% interval includes 0. Same 10,000 resamples as the product.

| Tasks | Pairs | Apparent wins | Noise | Interval excludes 0 | Ties (mean 0) |
| ----- | ----: | ------------: | ----: | ------------------: | ------------: |
| 50    |   200 |           184 |   179 |                   5 |            16 |
| 100   |   200 |           188 |   178 |                  10 |            12 |
| 500   |   200 |           192 |   186 |                   6 |             8 |

**Synthetic, a real gap.** 100 pairs, n = 100, Bernoulli(0.8) vs Bernoulli(0.5). All 100 had a positive mean, and all 100 intervals excluded 0.

**Public per-task records.** [SWE-bench/experiments](https://github.com/SWE-bench/experiments) `40f164d5b8f1d249bf95a6df8b74b577fd8e519d`, `evaluation/verified`. Kept 45 runs whose per-task file covered the same 500 instance ids and, where the metadata stated a resolve rate, agreed with it within 0.15 points. Left out two files that contradict their own metadata (`20250720_mini-v0.0.0-claude-3-7-sonnet-20250219`: 10.2% in the file, 52.8% in the metadata; `20260226_mini-v2.0.0_gemini-3-pro-high`: 0% in the file, 69.6% in the metadata) and one whose id set was not those 500. This is not the whole leaderboard. Many submissions do not ship a complete per-task file.

Sorted by tasks resolved, 44 adjacent pairs. 4 were tied on the count (none had the same resolved set). Of the 40 pairs where one run resolved more tasks, **34** had a 95% interval that included 0, and **6** excluded 0.

## Screenshots

The score card, with synthetic comparison payloads. Light and dark. Not a ClickHouse-backed evaluation: the local compose stack was not running.

![Indistinguishable, light](docs/paired-bootstrap/paired-indistinguishable-light.png)

![Indistinguishable, dark](docs/paired-bootstrap/paired-indistinguishable-dark.png)

![CI excludes 0, light](docs/paired-bootstrap/paired-differs-light.png)

![CI excludes 0, dark](docs/paired-bootstrap/paired-differs-dark.png)

![Too few tasks, light](docs/paired-bootstrap/paired-too-few-light.png)

![Too few tasks, dark](docs/paired-bootstrap/paired-too-few-dark.png)

## Tests

`frontend/`: `pnpm test` (666 tests, 0 failed), `pnpm lint` (oxlint, exit 0), `pnpm exec tsc --noEmit --incremental false` after `next typegen` (exit 0). New cases cover a missing score not counted as 0, matching by `task_id`, resampling tasks rather than trials, a seeded percentile interval, all five states, an endpoint of exactly 0 counting as including 0, and both evaluations rejected when either is missing or belongs to another project.
