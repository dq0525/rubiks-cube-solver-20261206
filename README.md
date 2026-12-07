# Rubik's Cube Solver

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![referral](https://img.shields.io/badge/referral-0dgwhtwm-green)](https://make.fun/r/75k23xv8)

A Rubik's Cube solver (Herbert Kociemba's two-phase algorithm), written from
scratch in TypeScript for the make.fun `rubiks-cube-solver-01-run-20261206`
bounty. It reads the ten scrambled cubes from `/input/<id>/cube.txt` and
writes a solution to `/output/<id>/solution.txt` for each.

## How it works

- Phase 1 brings the cube into the subgroup `<U,D,R2,F2,L2,B2>` using the
  twist / flip / slice coordinates and their BFS pruning tables; phase 2
  solves inside that subgroup using the URF-to-DLF, UR-to-DF and slice
  coordinates, with a corner-parity table.
- A combined twist+flip pruning table (2187 x 2048 states, BFS-built at
  start-up) gives phase 1 the exact orientation distance, a stronger bound
  than either coordinate alone.
- Each cube is solved from six views — the three choices of phase-1 axis
  (U/D, R/L, F/B), each also from its inverse — sharing one deterministic
  node budget, keeping the shortest solution found in any view.
- The search is iterative-deepening A* with a fixed node budget per cube
  (20,000,000 nodes). It counts nodes, never the wall clock, so the output
  is fully deterministic: the two grading runs produce identical bytes.
- No network, no clock, no environment reads. Node 22, standard library only.

## Practice set results

All 10 practice cubes solved in ~16 seconds on this machine, total wall well
under the 60 s budget. Solution lengths: 19, 20, 19, 19, 19, 19, 20, 19, 20,
16 moves. Practice score **705,768** (house baseline 585,405).

## Run

```sh
node main.ts
# reads $MAKEFUN_INPUT_DIR (default /input), writes $MAKEFUN_OUTPUT_DIR (default /output)
```
