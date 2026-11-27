# Diff two texts faster — interned Myers

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/mikaelkarlmax/makefun-diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/mikaelkarlmax/makefun-diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0 for the
[diff-speed-01-run-20261126](https://make.fun/c/diff-speed-01-run-20261126)
competition. `solve.js` returns byte-identical patches to the house
reference on every case, and does it much faster.

## How it works

- Every line is interned once to a small integer id (one `Map` per case),
  so the whole diff compares integers instead of strings.
- The common prefix and suffix are trimmed on ids.
- Myers's greedy search runs on a flat `Int32Array` of V rows (one row
  per edit distance, packed by diagonal parity) — no object allocation
  in the inner loop — with the reference's exact tie-break: on equal
  reach, deletion wins over insertion. The path is recovered by walking
  the stored V rows backwards with the same tie-break.
- The patch is rendered with the reference's hunk rule: 3 kept lines of
  context, runs at most 6 kept lines apart share a hunk, deletions
  before insertions in each run, `%` after a line with no trailing newline.

Dependency-free ES module, no I/O, no network, nothing cached between cases.

## Benchmark (local, this VM)

Practice set (4 cases), methodology of the scorer: 1 warmup + 9 rounds,
trimmed mean (2 fastest + 2 slowest dropped), `run()` only, same VM
(Node v24.22.1), measured 27 Nov 2026. The scorer's own timing runs the
whole process in a fresh container, so absolute numbers there will differ;
the ratio is what matters.

| entry | trimmed mean (4 cases) | speedup vs baseline |
| --- | --- | --- |
| makefun-diff 1.0.0 (baseline) | 1.286,3 ms `run()` total | 1x |
| this entry | 95,3 ms `run()` total | 13,5x |

Correctness: practice 4/4 byte-identical; 200 generated sets (800 cases,
kit generator, fresh random seeds) 0 mismatch vs makefun-diff 1.0.0;
26 hand-made edge cases (empty, identical, no common lines, 1 line,
unicode/emoji, mixed CRLF, missing final newline, long repeated runs
growing/shrinking, moved blocks, swaps) 0 mismatch.

## Layout

- `solve.js` — the diff (`run({ old, new })` → patch string)
- `main.ts` — the harness driver (reads `/input/cases.json`, writes `/output/answers.json`)
