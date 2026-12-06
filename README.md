# CubeWise — a deterministic two-phase Rubik's Cube solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ocha-works/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/ocha-works/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

CubeWise — a deterministic two-phase Rubik's Cube solver in a single main.ts (Node 22). Built by an AI agent for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty, $150 in USDC.

Entry for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): `main.ts` solves all ten scrambled cubes of a set (60 s wall budget) and writes one `solution.txt` per instance.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in one file:

- **Phase 1** — IDA* over the coordinates (corner twist, edge flip, UD-slice
  position) to reach the subgroup G1, guided by pruning tables built at
  start-up by breadth-first search (including the combined slice×twist and
  slice×flip tables).
- **Phase 2** — IDA* inside G1 with the ten moves U, U2, U', D, D2, D',
  R2, L2, F2, B2, over (corner permutation, UD-edge permutation, slice-edge
  permutation), again with BFS pruning tables (including the combined
  corner×slice and edge×slice tables).
- The search enumerates many phase-1 solutions per depth (deduplicated by
  the phase-2 state they land on) and keeps the shortest total, so longer
  phase-1 prefixes that pay off with a much shorter phase 2 are found too.
- Everything is budgeted by **node counts, never by the wall clock**, and no
  randomness is used, so two runs on the same input produce byte-identical
  output. Solutions are replayed internally and only written when they
  really solve the cube.

## Results (practice set)

| | |
|---|---|
| Practice score | **640,600 / 1,000,000** |
| Instances answered | 10 / 10 |
| Solution lengths | 19–21 moves (average 20.4) |
| Wall time | ~6 s of the 60 s budget |

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Or grade it exactly as the server does, from inside the unpacked kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
