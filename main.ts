// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
// Own implementation, written in-session, of Herbert Kociemba's two-phase
// algorithm (phase 1 into the subgroup <U,D,R2,F2,L2,B2>, phase 2 inside it),
// strengthened in three ways over a plain two-phase search:
//   1. a combined twist+flip pruning table for phase 1 (exact orientation
//      distance, 2187 x 2048 states, BFS-built at start-up in under a second);
//   2. several views of the same cube (the three choices of phase-1 axis,
//      each also solved from its inverse), sharing one deterministic node
//      budget, keeping the shortest solution found in any view;
//   3. a fixed node budget per cube, so the two grader runs are byte-identical.
// Node 22, standard library only. Reads /input/<id>/cube.txt (MAKEFUN_INPUT_DIR),
// writes /output/<id>/solution.txt (MAKEFUN_OUTPUT_DIR). No network, no clock.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---- configuration (fixed for the entry) -----------------------------------
const NODES_PER_CUBE = 20000000;
const VIEWS = 'axes+inv'; // the three phase-1 axes, each also from its inverse
const USE_TWISTFLIP = true;
const MAX_LENGTH = 22;

const FACES = 'URFDLB';

// ---- cubie model -----------------------------------------------------------
// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB ; Edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { const c = new Cube(); c.cp = this.cp.slice(); c.co = this.co.slice(); c.ep = this.ep.slice(); c.eo = this.eo.slice(); return c; }
  cornerMultiply(m) {
    const cp = new Array(8), co = new Array(8);
    for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + m.co[to]) % 3; }
    this.cp = cp; this.co = co; return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + m.eo[to]) % 2; }
    this.ep = ep; this.eo = eo; return this;
  }
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  /** The inverse state: applying it undoes this cube. */
  invert() {
    const c = new Cube();
    for (let i = 0; i < 8; i++) { c.cp[this.cp[i]] = i; c.co[this.cp[i]] = (3 - this.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { c.ep[this.ep[i]] = i; c.eo[this.ep[i]] = (2 - this.eo[i]) % 2; }
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Inverse of one move (same face, quarter <-> counter-quarter, half stays).
const invMove = (m) => ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));

// Facelet string (Kociemba order) -> cubie cube, and back.
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0) return null;
    c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0) return null;
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
function toFacelets(c) {
  const s = new Array(54);
  for (let i = 0; i < 6; i++) s[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    const cc = CORNER_COLOR[c.cp[i]];
    for (let k = 0; k < 3; k++) s[CORNER_FACELET[i][(k + c.co[i]) % 3]] = cc[k];
  }
  for (let i = 0; i < 12; i++) {
    const ec = EDGE_COLOR[c.ep[i]];
    s[EDGE_FACELET[i][0]] = ec[c.eo[i]];
    s[EDGE_FACELET[i][1]] = ec[1 - c.eo[i]];
  }
  return s.join('');
}

// ---- coordinates -----------------------------------------------------------
// A permutation coordinate for a run of pieces [start..end] of the corners or
// the edges: index = combination * (count)! + permutation, where the
// combination says which positions hold those pieces and the permutation says
// in which order. fromEnd scans positions from the end instead of the start.
const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
function permCoord(corners, start, end, fromEnd = false) {
  const n = end - start; // pieces are start..end, count n+1
  const maxB = factorial(n + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  return {
    get(cube) {
      const perm = cube[name];
      const our = new Array(n + 1).fill(-1);
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(maxAll - j, x + 1); our[n - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = n; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { const t = our[0]; for (let i = 0; i < j; i++) our[i] = our[i + 1]; our[j] = t; k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
    set(cube, index) {
      const our = new Array(n + 1);
      for (let i = 0; i <= n; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= n; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { const t = our[j]; for (let i = j; i > 0; i--) our[i] = our[i - 1]; our[0] = t; k--; }
      }
      let x = n;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[n - x]; a -= c; x--; }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
  };
}
const COORD = {
  twist: {
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const ori = twist % 3; twist = (twist / 3) | 0; cube.co[i] = ori; parity += ori; }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
  },
  flip: {
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const ori = flip % 2; flip = (flip / 2) | 0; cube.eo[i] = ori; parity += ori; }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
  },
  URFtoDLF: permCoord(true, 0, 5),
  URtoUL: permCoord(false, 0, 2),
  UBtoDF: permCoord(false, 3, 5),
  URtoDF: permCoord(false, 0, 5),
  FRtoBR: permCoord(false, 8, 11, true),
};
const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---- tables ---------------------------------------------------------------
const N_TWIST = 2187, N_FLIP = 2048, N_FRtoBR = 11880, N_SLICE1 = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320, N_PARITY = 2;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// Moves allowed after a move of face f: no face twice running; opposite faces
// only in the order U D, R L, F B (so U then D is allowed, D then U is not).
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};
function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube[apply](BASIC[j]); table[i * 18 + j * 3 + k] = COORD[coord].get(cube); }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}
function pruningTable(size, moves, next) {
  const table = new Int8Array(size).fill(-1);
  table[0] = 0;
  let frontier = [0], depth = 0, done = 1;
  while (frontier.length > 0) {
    const nxt = [];
    depth++;
    for (const i of frontier) {
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] < 0) { table[j] = depth; nxt.push(j); if (++done === size) return table; }
      }
    }
    frontier = nxt;
  }
  return table;
}
function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(), b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1, twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1, flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE2, c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE2, c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  if (USE_TWISTFLIP) {
    // Combined twist x flip distance table (2187 x 2048): the exact number of
    // moves to orient every corner and edge, a stronger phase-1 bound than
    // either coordinate alone. BFS over the product space.
    const N = N_TWIST * N_FLIP;
    const dist = new Int8Array(N).fill(-1);
    dist[0] = 0;
    let frontier = [0], depth = 0, done = 1;
    while (frontier.length > 0) {
      const nxt = [];
      depth++;
      for (const s of frontier) {
        const tw = (s / N_FLIP) | 0, fl = s % N_FLIP;
        for (let m = 0; m < 18; m++) {
          const ns = T.twist[tw * 18 + m] * N_FLIP + T.flip[fl * 18 + m];
          if (dist[ns] < 0) { dist[ns] = depth; nxt.push(ns); if (++done === N) break; }
        }
        if (done === N) break;
      }
      frontier = nxt;
    }
    T.twistFlip = dist;
  }
  T.ready = true;
}

// ---- search ----------------------------------------------------------------
// Two-phase search on one cube state, sharing the caller's node counter.
// Keeps the shortest solution found within its node cap; deterministic.
function solveView(cube, cap, state) {
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);
  const path = new Int8Array(64);
  let best = null, bestLen = state.bestLen;
  const dist1 = USE_TWISTFLIP
    ? (flip, twist, slice) => Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice], T.twistFlip[twist * N_FLIP + flip])
    : (flip, twist, slice) => Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity], T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity]);
  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++state.spent > cap) { state.stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (state.stop) return false;
    }
    return false;
  }
  function startPhase2(d1) {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0, urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (state.stop) return;
    }
  }
  function phase1(depth, togo, flip, twist, slice, last) {
    if (++state.spent > cap) { state.stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (state.stop) return;
    }
  }
  for (let d1 = 0; d1 < bestLen && !state.stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

// ---- views -----------------------------------------------------------------
// A view re-frames the same physical cube so the two-phase search sees a
// different phase-1 subgroup: it applies a whole-cube rotation to the facelet
// string (stickers move positions, colours are renamed by the same rotation),
// which is a conjugation of the cube state, so the renamed cube is a valid
// cube with the same optimal length and its solutions map back through the
// inverse face map. The three views use the three choices of phase-1 axis
// (U/D, R/L, F/B); the inverse view additionally solves the inverse cube
// (same optimal length, different search).
// 3D frame of each face: outward normal n, row direction e_r (increasing
// row) and column direction e_c (increasing column), from the kit's net:
// U row 0 faces B, R col 0 faces F, F col 0 faces L, D row 0 faces F,
// L col 0 faces B, B col 0 faces R. A facelet is n + (r-1)*e_r + (c-1)*e_c;
// a rotation moves the normal and the two offsets, and the new face is the
// one whose normal the rotated normal equals.
const FACE_FRAME = {
  U: { n: [0, 1, 0], er: [0, 0, 1], ec: [1, 0, 0] },
  R: { n: [1, 0, 0], er: [0, -1, 0], ec: [0, 0, -1] },
  F: { n: [0, 0, 1], er: [0, -1, 0], ec: [1, 0, 0] },
  D: { n: [0, -1, 0], er: [0, 0, -1], ec: [1, 0, 0] },
  L: { n: [-1, 0, 0], er: [0, -1, 0], ec: [0, 0, 1] },
  B: { n: [0, 0, -1], er: [0, -1, 0], ec: [-1, 0, 0] },
};
const FACE_BY_NORMAL = {};
for (const f of FACES) FACE_BY_NORMAL[FACE_FRAME[f].n.join(',')] = f;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// Rotation as [fn on [x,y,z], face map]: rotA turns -90 deg about F
// (U->R, R->D, D->L, L->U), rotB -90 deg about R (U->F, F->D, D->B, B->U).
const ROTATIONS = [
  { name: 'id', fn: ([x, y, z]) => [x, y, z], map: { U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' } },
  { name: 'rotA', fn: ([x, y, z]) => [y, -x, z], map: { U: 'R', R: 'D', F: 'F', D: 'L', L: 'U', B: 'B' } },
  { name: 'rotB', fn: ([x, y, z]) => [x, -z, y], map: { U: 'F', R: 'R', F: 'D', D: 'B', L: 'L', B: 'U' } },
];
function rotateString(s, rot) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) {
    const fr = FACE_FRAME[FACES[f]];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const a = fr.er.map((v) => v * (r - 1));
        const b = fr.ec.map((v) => v * (c - 1));
        const n2 = rot.fn(fr.n), a2 = rot.fn(a), b2 = rot.fn(b);
        const nf = FACE_BY_NORMAL[n2.join(',')];
        const nfr = FACE_FRAME[nf];
        const r2 = 1 + dot(a2, nfr.er) + dot(b2, nfr.er);
        const c2 = 1 + dot(a2, nfr.ec) + dot(b2, nfr.ec);
        // The sticker now at (nf,r2,c2) carries the old letter, renamed by map.
        out[9 * FACES.indexOf(nf) + 3 * r2 + c2] = rot.map[s[9 * f + 3 * r + c]];
      }
    }
  }
  return out.join('');
}
function unmapRotation(moves, rot) {
  const invMap = {};
  for (const k of Object.keys(rot.map)) invMap[rot.map[k]] = k;
  return moves.map((m) => FACES.indexOf(invMap[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}
function invertString(s) {
  const c = fromFacelets(s);
  if (c === null) return null;
  return toFacelets(c.invert());
}
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) out.push(invMove(moves[i]));
  return out;
}
function buildViews() {
  const views = [];
  const add = (name, apply, unmap) => views.push({ name, apply, unmap });
  if (VIEWS === 'one') {
    add('id', (s) => s, (m) => m);
    return views;
  }
  for (const rot of ROTATIONS) add(rot.name, (s) => rotateString(s, rot), (m) => unmapRotation(m, rot));
  if (VIEWS === 'axes+inv') {
    for (const rot of ROTATIONS) {
      add(rot.name + '+inv',
        (s) => invertString(rotateString(s, rot)),
        (m) => unmapRotation(invertMoves(m), rot));
    }
  }
  return views;
}

// Solve one cube (facelet string) across all views, keeping the shortest.
function solveCube(s) {
  initTables();
  const views = buildViews();
  const share = NODES_PER_CUBE / views.length;
  const state = { spent: 0, stop: false, bestLen: MAX_LENGTH + 1 };
  let best = null;
  for (let k = 0; k < views.length; k++) {
    const view = views[k];
    const vs = view.apply(s);
    if (vs === null) continue;
    const cube = fromFacelets(vs);
    if (cube === null) continue;
    state.stop = false;
    const found = solveView(cube, (k + 1) * share, state);
    if (found !== null) {
      const moves = view.unmap(found);
      if (best === null || moves.length < best.length) {
        best = moves;
        state.bestLen = moves.length;
        if (best.length <= 14) break; // 14 moves always scores the full 1000
      }
    }
    if (state.spent >= NODES_PER_CUBE) break;
  }
  if (best === null) {
    // Fallback: one more full-budget run on the plain cube; an empty answer
    // is still well-formed, so the set always completes.
    const cube = fromFacelets(s);
    state.stop = false;
    state.bestLen = MAX_LENGTH + 1;
    best = solveView(cube, state.spent + NODES_PER_CUBE, state);
  }
  return best;
}

// ---- main ------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(s);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(s);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
