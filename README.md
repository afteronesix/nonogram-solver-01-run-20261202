# nonogram-solver-01

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/afteronesix/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/afteronesix/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A nonogram solver for the make.fun [nonogram-solver-01](https://make.fun/bounty/nonogram-solver-01-run-20261202) bounty ($150): one program answers 10 drawn puzzles (15×15 up to 70×70) inside a single 60-second wall.

## Approach

- **Exact line solving** — a bit-parallel DP over block placements computes, for each row and column, the cells that are filled or empty in *every* arrangement consistent with the clue and the known cells (forward/backward reachability over placement boundaries, computed with BigInt masks and doubling tricks).
- **Propagation** — a worklist over dual row/column bitmasks keeps both views in sync incrementally; line results are cached by (line, filled-mask, empty-mask).
- **Probing search** — at each node, unknown cells are probed both ways (most-constrained first): a value that contradicts is ruled out, cells both trials agree on are fixed, and the best remaining cell becomes the branch point. Luby restarts with work budgets diversify the search.
- **Determinism** — the PRNG is seeded from the puzzle text and every budget is counted in work units, never wall-clock time, so two runs produce byte-identical output.
- **Budgeting** — work caps by size class under one global cap keep the whole set well inside the 60s wall; every instance always gets a valid-format `solution.txt`.

## Run

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `<input-dir>/<id>/puzzle.txt`, writes `<output-dir>/<id>/solution.txt` (`#` filled, `.` empty, one line per row). Node 22, no dependencies.
