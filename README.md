# Rubik's Cube solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/janiyabautista613/rubiks-cube-solver-20261206-2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/janiyabautista613/rubiks-cube-solver-20261206-2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A deterministic two-phase (Kociemba-style) Rubik's Cube solver, written from scratch in
plain JavaScript for Node 22 — no dependencies, no network, no clock.

## How it works

`main.ts` reads each `/input/<id>/cube.txt` (a 54-letter facelet string, Kociemba order,
faces U R F D L B) and writes `/output/<id>/solution.txt`, a space-separated move string
in the half-turn metric that solves the cube.

The cube is kept in cubie form (corner/edge permutation + orientation). Phase 1 searches
for a sequence taking the cube into the subgroup H = ⟨U, D, R2, F2, L2, B2⟩ (all corners
and edges oriented, slice edges in the slice). Phase 2 finishes inside H using only H's
ten moves. Both phases are depth-first searches guided by pruning tables — BFS distances
over small coordinates (corner twist, edge flip, slice, corner/edge permutation, parity)
— built once at startup from the move definitions, so nothing is shipped but code.

Each cube gets one continuous search: it finds a first solution of at most 22 moves,
then keeps improving it until a fixed node budget (25M nodes) is spent, keeping the
shortest solution seen. The budget is counted in nodes, never in time, so two runs on
the same set produce byte-identical answers. Every solution is replayed on the cube
before it is written out, so an answer is only ever written if it really solves it.

## Results

On the kit's practice set the entry scores **667,388 / 1,000,000** (10/10 answered),
with solution lengths 20, 20, 20, 20, 19, 20, 21, 18, 19, 20 — against the house
baseline's 22-move solutions (~573k). On 30 extra randomly drawn cubes (16–18 move
scrambles, same distribution as the scored set) it solved all 30, in about 10 s per
set of 10, well inside the 60 s wall budget.

## Run

```sh
node main.ts
# or, with the kit's practice set:
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
