// Rubik's Cube solver — a deterministic two-phase (Kociemba-style) solver written from scratch.
//
// One program answers all 10 instances of a set: it reads /input/<id>/cube.txt (a 54-letter
// facelet string, Kociemba order, faces U R F D L B) and writes /output/<id>/solution.txt, a
// space-separated move string in the half-turn metric that solves the cube.
//
// How it works: the cube is kept in cubie form (corner/edge permutation + orientation). Phase 1
// searches for a sequence taking the cube into the subgroup H = <U, D, R2, F2, L2, B2> (all
// corners and edges oriented, slice edges in the slice). Phase 2 finishes inside H using only
// H's ten moves. Both phases are depth-first searches guided by pruning tables (BFS distances
// over small coordinates) that are built once at startup from the move definitions — no tables
// are shipped, no network, no clock. The search budget is counted in nodes, never in time, so
// two runs on the same set produce byte-identical answers.
//
// Search plan per cube: one continuous search finds a first solution of at most 22
// moves, then keeps improving it until a fixed node budget is spent, keeping the
// shortest solution seen. Every solution is replayed on the cube and only written out
// if it really solves it.
//
// Run: node main.ts   (env MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override /input / /output)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// The cubie model
//
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11). A cube is cp/co (corner permutation/orientation) and ep/eo.
// A quarter turn of a face is a fixed permutation + orientation change of the cubies;
// the six are listed here in face order U R F D L B.

const FACES = 'URFDLB';

// [cp, co, ep, eo] for one clockwise quarter turn of each face, as seen looking at it.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet positions (0-based into the 54-letter string) of each cubie, in the order the
// cubie's colours are listed in CORNER_COLOR / EDGE_COLOR below.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** Move number m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter). */
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

export class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  cornerMultiply(m) {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }

  edgeMultiply(m) {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }

  /** Applies move number m (face x 3 + power). */
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }

  apply(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }

  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }

  /** The cube a facelet string names, or null when it names no reachable cube. */
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ---------------------------------------------------------------------------
// Coordinates
//
// Phase 1 tracks three coordinates: corner twist (3^7 = 2187), edge flip (2^11 = 2048)
// and the slice (which 4 of the 12 edge positions hold the slice edges FR FL BL BR:
// C(12,4) = 495). Phase 2 tracks the permutation of corners URF..DLF (20160), of edges
// UR..DF (20160), the slice permutation (24) and the corner parity. Each coordinate has
// a get (cube -> index) and a set (index -> cube with only that coordinate placed), from
// which the move tables are built by applying the six face turns.

const fact = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const cnk = (n, k) => {
  if (k < 0 || n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const rotLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

/** Corner twist: base-3 number over co[0..6]; co[7] follows from the twist sum. */
const twistCoord = {
  get(cube) {
    let v = 0;
    for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
    return v;
  },
  set(cube, v) {
    let parity = 0;
    for (let i = 6; i >= 0; i--) {
      const ori = v % 3;
      v = (v / 3) | 0;
      cube.co[i] = ori;
      parity += ori;
    }
    cube.co[7] = (3 - (parity % 3)) % 3;
    return cube;
  },
};

/** Edge flip: base-2 number over eo[0..10]; eo[11] follows from the flip sum. */
const flipCoord = {
  get(cube) {
    let v = 0;
    for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
    return v;
  },
  set(cube, v) {
    let parity = 0;
    for (let i = 10; i >= 0; i--) {
      const ori = v % 2;
      v = (v / 2) | 0;
      cube.eo[i] = ori;
      parity += ori;
    }
    cube.eo[11] = (2 - (parity % 2)) % 2;
    return cube;
  },
};

/**
 * A permutation coordinate for a subset of cubies (corners `start..end` or edges
 * `start..end`): index = a * (subset)! + b, where `a` picks which positions hold the
 * subset (a combination index) and `b` is the Lehmer code of the subset's order there.
 * `fromEnd` counts the combination from the far end of the position list (used for the
 * slice edges, whose solved combination then has index 0).
 */
function permCoord(isCorner, start, end, fromEnd) {
  const nOur = end - start; // last subset index; subset size is nOur + 1
  const size = nOur + 1;
  const maxPos = isCorner ? 7 : 11;
  const maxB = fact(size);
  const key = isCorner ? 'cp' : 'ep';
  return {
    size: 0, // filled in by the caller once the combination range is known
    get(cube) {
      const perm = cube[key];
      const our = new Array(size).fill(-1);
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxPos; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += cnk(maxPos - j, x + 1);
            our[size - 1 - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxPos; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = size - 1; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
    set(cube, index) {
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const our = new Array(size);
      for (let i = 0; i < size; i++) our[i] = i + start;
      const perm = cube[key];
      for (let i = 0; i <= maxPos; i++) perm[i] = -1;
      for (let j = 1; j <= nOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotRight(our, 0, j);
          k--;
        }
      }
      let x = nOur;
      if (fromEnd) {
        for (let j = 0; j <= maxPos; j++) {
          const c = cnk(maxPos - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[size - 1 - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxPos; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
  };
}

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE1 = 495; // which 4 edge positions hold slice edges
const N_SLICE2 = 24; // permutation of the 4 slice edges
const N_FRTOBR = N_SLICE1 * N_SLICE2; // 11880
const N_URFTODLF = 20160; // corners URF..DLF: C(8,6) * 6!
const N_URTODF = 20160; // edges UR..DF within the 8 UD positions: C(8,6) * 6!
const N_URTOUL = 1320; // edges UR..UL: C(12,3) * 3!
const N_UBTODF = 1320; // edges UB..DF: C(12,3) * 3!

const COORD = {
  twist: twistCoord,
  flip: flipCoord,
  FRtoBR: permCoord(false, 8, 11, true),
  URFtoDLF: permCoord(true, 0, 5, false),
  URtoDF: permCoord(false, 0, 5, false),
  URtoUL: permCoord(false, 0, 2, false),
  UBtoDF: permCoord(false, 3, 5, false),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// Parity flips on a quarter turn of U, R, F, D, L, B (index [parity][move]).
const PARITY_NEXT = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// ---------------------------------------------------------------------------
// Tables, built once at startup
//
// Move tables: for each coordinate value and each of the 18 moves, the coordinate after
// the move. Pruning tables: BFS distances to the solved coordinate over combined
// coordinates — a lower bound on the moves still needed, used to cut the search.

/** Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/**
 * Moves allowed after a move of face `last` (6 = none yet): never the same face twice
 * running, and opposite faces only in the order U-then-D, R-then-L, F-then-B, which
 * drops the duplicate paths that commuting opposite turns would otherwise create.
 */
function allowedAfter(last, moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
  }
  return Int8Array.from(out);
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => allowedAfter(last, Array.from({ length: 18 }, (_, m) => m)));
const NEXT2 = Array.from({ length: 7 }, (_, last) => allowedAfter(last, MOVES2));

function buildMoveTable(isCorner, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const multiply = isCorner ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        cube[multiply](BASIC[f]);
        table[i * 18 + f * 3 + p] = coord.get(cube);
      }
      cube[multiply](BASIC[f]); // fourth turn restores the coordinate
    }
  }
  return table;
}

/** BFS over `size` states from state 0, following `moves` with transition `step`. */
function buildPruneTable(size, moves, step) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    for (let k = 0; k < moves.length; k++) {
      const nxt = step(cur, moves[k]);
      if (dist[nxt] === -1) {
        dist[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);

/** Builds every move and pruning table. */
export function buildTables() {
  const T = {};
  T.twist = buildMoveTable(true, COORD.twist, N_TWIST);
  T.flip = buildMoveTable(false, COORD.flip, N_FLIP);
  T.FRtoBR = buildMoveTable(false, COORD.FRtoBR, N_FRTOBR);
  T.URFtoDLF = buildMoveTable(true, COORD.URFtoDLF, N_URFTODLF);
  T.URtoDF = buildMoveTable(false, COORD.URtoDF, N_URTODF);
  T.URtoUL = buildMoveTable(false, COORD.URtoUL, N_URTOUL);
  T.UBtoDF = buildMoveTable(false, COORD.UBtoDF, N_UBTODF);
  // Merging the two 3-edge coordinates gives the 6-edge URtoDF coordinate: table of
  // 336 x 336 entries (each coordinate holds one of C(12,3)=220 position choices, but
  // only 336 combos are disjoint; -1 where the two choices overlap).
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : COORD.URtoDF.get(b);
    }
  }
  // Slice-only transition (the slice coordinate after a move does not depend on the
  // slice permutation), precomputed so the pruning BFS stays cheap.
  const sliceNext = new Int16Array(N_SLICE1 * 18);
  for (let s = 0; s < N_SLICE1; s++) {
    for (let m = 0; m < 18; m++) sliceNext[s * 18 + m] = (T.FRtoBR[s * N_SLICE2 * 18 + m] / N_SLICE2) | 0;
  }
  // Phase 1: (slice, twist) and (slice, flip) distances, indexed slice + 495 * coord.
  T.sliceTwist = buildPruneTable(N_SLICE1 * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + sliceNext[slice * 18 + m];
  });
  T.sliceFlip = buildPruneTable(N_SLICE1 * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + sliceNext[slice * 18 + m];
  });
  // Phase 2: (corner perm, slice perm, parity) and (edge perm, slice perm, parity).
  // Indexed ((24 * perm + slicePerm) * 2 + parity); the slice permutation here is the
  // FRtoBR coordinate itself, which is 0..23 once phase 1 has put the slice right.
  T.sliceURFtoDLFParity = buildPruneTable(N_SLICE2 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_NEXT[parity][m];
  });
  T.sliceURtoDFParity = buildPruneTable(N_SLICE2 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_NEXT[parity][m];
  });
  return T;
}

// ---------------------------------------------------------------------------
// The search
//
// Phase 1 walks the cube toward H by iterative deepening over the phase-1 depth d1,
// pruning with max(sliceFlip, sliceTwist). Every phase-1 path that lands in H is handed
// to phase 2, which searches inside H's ten moves for the shortest completion, pruning
// with max(sliceURtoDFParity, sliceURFtoDLFParity). The search counts nodes, never the
// clock, so it is deterministic: the same cube and node budget always give the same
// answer. `first` stops at the first solution found; otherwise the search keeps going
// until the node budget is spent, remembering the shortest solution seen.

export function makeSearcher(T) {
  const path = new Int8Array(64);
  let used = 0;
  let limit = Infinity;
  let best = null;
  let bestLen = 0;
  let stopped = false;
  let wantFirst = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]);
  const dist2 = (urToDf, urfToDlf, frToBr, parity) =>
    Math.max(
      T.sliceURtoDFParity[(N_SLICE2 * urToDf + frToBr) * 2 + parity],
      T.sliceURFtoDLFParity[(N_SLICE2 * urfToDlf + frToBr) * 2 + parity],
    );

  function phase2(depth, togo, urToDf, urfToDlf, frToBr, parity, lastFace) {
    if (++used > limit) {
      stopped = true;
      return false;
    }
    if (togo === 0) return dist2(urToDf, urfToDlf, frToBr, parity) === 0;
    if (dist2(urToDf, urfToDlf, frToBr, parity) > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.URtoDF[urToDf * 18 + m],
          T.URFtoDLF[urfToDlf * 18 + m],
          T.FRtoBR[frToBr * 18 + m],
          PARITY_NEXT[parity][m],
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stopped) return false;
    }
    return false;
  }

  function startPhase2(d1, urfToDlf0, frToBr0, parity0, urToUl0, ubToDf0) {
    let urfToDlf = urfToDlf0;
    let frToBr = frToBr0;
    let parity = parity0;
    let urToUl = urToUl0;
    let ubToDf = ubToDf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urfToDlf = T.URFtoDLF[urfToDlf * 18 + m];
      frToBr = T.FRtoBR[frToBr * 18 + m];
      parity = PARITY_NEXT[parity][m];
      urToUl = T.URtoUL[urToUl * 18 + m];
      ubToDf = T.UBtoDF[ubToDf * 18 + m];
    }
    const urToDf = T.merge[urToUl * 336 + ubToDf];
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urToDf, urfToDlf, frToBr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urToDf, urfToDlf, frToBr, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (wantFirst) stopped = true;
        return;
      }
      if (stopped) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, lastFace, start) {
    if (++used > limit) {
      stopped = true;
      return;
    }
    if (togo === 0) {
      // In H only if twist, flip and slice are all solved; skip the path when its last
      // move already belongs to phase 2 (the same solution turns up with a shorter
      // phase 1 instead).
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        startPhase2(depth, start.urfToDlf, start.frToBr, start.parity, start.urToUl, start.ubToDf);
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flip[flip * 18 + m],
        T.twist[twist * 18 + m],
        (T.FRtoBR[slice * N_SLICE2 * 18 + m] / N_SLICE2) | 0,
        (m / 3) | 0,
        start,
      );
      if (stopped) return;
    }
  }

  /**
   * Searches `cube` for a solution of at most `maxLen` moves. Returns the shortest
   * solution found within `nodes` search nodes (or the first one, with `first`), and
   * the nodes spent. `moves` is null when the budget ran out before any solution.
   */
  function solve(cube, { maxLen = 22, nodes = Infinity, first = false } = {}) {
    used = 0;
    limit = nodes;
    best = null;
    bestLen = maxLen + 1;
    stopped = false;
    wantFirst = first;
    const start = {
      flip: COORD.flip.get(cube),
      twist: COORD.twist.get(cube),
      frToBr: COORD.FRtoBR.get(cube),
      parity: cornerParity(cube),
      urfToDlf: COORD.URFtoDLF.get(cube),
      urToUl: COORD.URtoUL.get(cube),
      ubToDf: COORD.UBtoDF.get(cube),
    };
    const slice0 = (start.frToBr / N_SLICE2) | 0;
    for (let d1 = 0; d1 < bestLen && !stopped; d1++) {
      phase1(0, d1, start.flip, start.twist, slice0, 6, start);
    }
    return { moves: best, nodes: Math.min(used, nodes) };
  }

  return { solve };
}

// Node budget for one cube's search. The whole set (10 cubes) then costs roughly
// table-building (~1.5 s) plus ten searches — about 10 s on this machine, well inside
// the 60 s wall even on a slower one. Calibration on the practice set: 15M nodes gives
// a mean of ~650k, 20M and 25M both saturate at ~667k, so 25M buys headroom for a
// harder drawn set at little extra cost.
const NODES_PER_CUBE = 25000000;

/**
 * Solves one cube with a single continuous search: it finds a first solution of at
 * most 22 moves, then keeps improving it until the node budget is spent, remembering
 * the shortest solution seen. (One continuous search beats a stop-and-restart: the
 * restart re-walks the small phase-1 depths and changes the exploration order, and
 * measured worse on the practice set.) Returns { first, best }: `best` is the shortest
 * solution found, `first` the first one — the driver verifies and falls back to it.
 * Either is null only if the budget ran out before any solution, which the escalating
 * retry below makes near-impossible for a valid cube.
 */
export function solveCube(cube, searcher) {
  const r = searcher.solve(cube, { maxLen: 22, nodes: NODES_PER_CUBE });
  if (r.moves) return { first: r.moves, best: r.moves };
  let first = null;
  for (const maxLen of [22, 24, 26]) {
    const retry = searcher.solve(cube, { maxLen, first: true });
    if (retry.moves) {
      first = retry.moves;
      break;
    }
  }
  return { first, best: first };
}

// ---------------------------------------------------------------------------
// Driver

export function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const T = buildTables();
  const searcher = makeSearcher(T);
  for (const id of readdirSync(inputDir).sort()) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = Cube.fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const { first, best } = solveCube(cube, searcher);
    // Verify by replaying on a fresh cube; only a solution that really solves the
    // cube is written out. (The search itself is exact, so this is a safety net.)
    let moves = null;
    for (const cand of [best, first]) {
      if (cand && Cube.fromFacelets(facelets).apply(cand).isSolved()) {
        moves = cand;
        break;
      }
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
