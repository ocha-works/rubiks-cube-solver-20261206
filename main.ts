// CubeWise — a deterministic two-phase Rubik's Cube solver.
//
// Written from scratch for make.fun's "Build the best Rubik's Cube solver,
// 6 December 2026" bounty. The algorithm is Herbert Kociemba's two-phase
// method, re-implemented here in one file:
//
//   Phase 1: reach the subgroup G1 (all corners and edges oriented, and the
//   four UD-slice edges inside the UD slice) with an IDA* search over the
//   coordinates (twist, flip, slice), guided by pruning tables built at
//   start-up by breadth-first search.
//   Phase 2: solve inside G1 with the ten moves U, U2, U', D, D2, D', R2,
//   L2, F2, B2, over the coordinates (corner permutation, UD-edge
//   permutation, slice-edge permutation), again with BFS pruning tables.
//
// Everything is budgeted by node counts, never by the wall clock, and no
// randomness is used anywhere, so two runs on the same input produce byte
// identical output. The program reads /input/<id>/cube.txt (a 54-letter
// Kociemba facelet string, faces U R F D L B) and writes
// /output/<id>/solution.txt for each of the ten instances.
//
// Node 22 runs this file as-is (plain JavaScript, erasable-syntax only).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model: cubie permutations and orientations.
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7); edges UR, UF, UL,
// UB, DR, DF, DL, DB, FR, FL, BL, BR (0..11). A state is (cp, co, ep, eo).
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
// The six clockwise quarter turns, as cubie tables (Kociemba's standard
// tables). For a turn, newCp[i] = cp[cpT[i]] and newCo[i] is co[cpT[i]]
// plus coT[i] (mod 3); likewise for the edges (mod 2).
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A move is face * 3 + power: power 0 quarter, 1 half, 2 counter-quarter.
// FACE_OF[m] is the face index, AXIS_OF[m] is 0 for U/D, 1 for R/L, 2 for F/B.
const FACE_OF = new Int8Array(18);
const AXIS_OF = new Int8Array(18);
for (let m = 0; m < 18; m++) {
  const f = (m / 3) | 0;
  FACE_OF[m] = f;
  AXIS_OF[m] = [0, 1, 2, 0, 1, 2][f];
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Full 18-move cubie tables, built by composing the quarter turns.
const MCP = new Int32Array(18 * 8);
const MCO = new Int32Array(18 * 8);
const MEP = new Int32Array(18 * 12);
const MEO = new Int32Array(18 * 12);
{
  for (let face = 0; face < 6; face++) {
    let cp = [0, 1, 2, 3, 4, 5, 6, 7];
    let co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const bcp = BASIC_CP[face];
    const bco = BASIC_CO[face];
    const bep = BASIC_EP[face];
    const beo = BASIC_EO[face];
    for (let power = 0; power < 3; power++) {
      const ncp = new Array(8);
      const nco = new Array(8);
      const nep = new Array(12);
      const neo = new Array(12);
      for (let i = 0; i < 8; i++) {
        ncp[i] = cp[bcp[i]];
        nco[i] = (co[bcp[i]] + bco[i]) % 3;
      }
      for (let i = 0; i < 12; i++) {
        nep[i] = ep[bep[i]];
        neo[i] = (eo[bep[i]] + beo[i]) % 2;
      }
      cp = ncp;
      co = nco;
      ep = nep;
      eo = neo;
      const m = face * 3 + power;
      for (let i = 0; i < 8; i++) {
        MCP[m * 8 + i] = cp[i];
        MCO[m * 8 + i] = co[i];
      }
      for (let i = 0; i < 12; i++) {
        MEP[m * 12 + i] = ep[i];
        MEO[m * 12 + i] = eo[i];
      }
    }
  }
}

// Apply move m to cubie arrays; returns fresh [cp, co, ep, eo].
function applyMove(cp, co, ep, eo, m) {
  const b8 = m * 8;
  const b12 = m * 12;
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = cp[MCP[b8 + i]];
    nco[i] = (co[MCP[b8 + i]] + MCO[b8 + i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = ep[MEP[b12 + i]];
    neo[i] = (eo[MEP[b12 + i]] + MEO[b12 + i]) % 2;
  }
  return [ncp, nco, nep, neo];
}

function applyMoves(cp, co, ep, eo, moves) {
  let s = [cp, co, ep, eo];
  for (const m of moves) s = applyMove(s[0], s[1], s[2], s[3], m);
  return s;
}

function isSolved(cp, co, ep, eo) {
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet strings: Kociemba's order, faces U R F D L B, nine facelets each,
// row by row as seen from outside with U up.
// ---------------------------------------------------------------------------
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)],
  [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)],
  [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)],
  [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)],
  [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)],
  [fidx('U', 8), fidx('F', 2)],
  [fidx('U', 4), fidx('L', 2)],
  [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)],
  [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)],
  [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)],
  [fidx('F', 4), fidx('L', 6)],
  [fidx('B', 6), fidx('L', 4)],
  [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie arrays, or null if invalid.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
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
    ep[i] = j;
    eo[i] = o;
  }
  return [cp, co, ep, eo];
}

// ---------------------------------------------------------------------------
// Coordinates. All are 0 for the solved cube.
//   twist: corner orientation, base-3 digits of co[0..6] (0..2186)
//   flip:  edge orientation, bits of eo[0..10] (0..2047)
//   slice: positions of the four UD-slice edges (FR, FL, BL, BR) among the
//          twelve edge slots, as a combinatorial number (0..494)
//   cpCoord: corner permutation, Lehmer code (0..40319)
//   epCoord: permutation of the eight UD edges in their slots (0..40319)
//   spCoord: permutation of the four slice edges in their slots (0..23)
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
function binom(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}
function coFromTwist(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] << i;
  return f;
}
function eoFromFlip(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (f >> i) & 1;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}
// Slice coordinate: p0 < p1 < p2 < p3 are the slots holding slice edges.
// With r_j = 11 - p_{3-j} the index is sum_j C(r_j, j+1) (combinadic), which
// is 0 exactly for the solved cube (slice edges in slots 8, 9, 10, 11).
function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return binom(11 - p[3], 1) + binom(11 - p[2], 2) + binom(11 - p[1], 3) + binom(11 - p[0], 4);
}
function epFromSlice(s) {
  const r = new Array(4);
  let rest = s;
  for (let j = 3; j >= 0; j--) {
    let n = j;
    while (binom(n + 1, j + 1) <= rest) n++;
    r[j] = n;
    rest -= binom(n, j + 1);
  }
  const p = [11 - r[3], 11 - r[2], 11 - r[1], 11 - r[0]];
  const ep = new Array(12);
  let u = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (k < 4 && i === p[k]) {
      ep[i] = 8 + k;
      k++;
    } else {
      ep[i] = u;
      u++;
    }
  }
  return ep;
}
function lehmer(perm) {
  const n = perm.length;
  let code = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) c++;
    code += c * FACT[n - 1 - i];
  }
  return code;
}
function unlehmer(code, n) {
  const rest = [];
  for (let i = 0; i < n; i++) rest.push(i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (code / f) | 0;
    code %= f;
    perm[i] = rest[idx];
    rest.splice(idx, 1);
  }
  return perm;
}
function cpCoordOf(cp) {
  return lehmer(cp);
}
function cpFromCoord(c) {
  return unlehmer(c, 8);
}
// The eight UD edges (values 0..7) sit in the eight non-slice slots.
function epCoordOf(ep) {
  const perm = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) perm.push(ep[i]);
  return lehmer(perm);
}
function epFromUDCoord(c) {
  const perm = unlehmer(c, 8);
  const ep = new Array(12);
  let k = 0;
  let s = 0;
  for (let i = 0; i < 12; i++) {
    if (i >= 8) {
      ep[i] = 8 + s;
      s++;
    } else {
      ep[i] = perm[k];
      k++;
    }
  }
  return ep;
}
// The four slice edges (values 8..11) in the four slice slots, minus 8.
function spCoordOf(ep) {
  const perm = [];
  for (let i = 8; i < 12; i++) perm.push(ep[i] - 8);
  return lehmer(perm);
}
function epFromSlicePerm(c) {
  const perm = unlehmer(c, 4);
  const ep = new Array(12);
  for (let i = 0; i < 8; i++) ep[i] = i;
  for (let i = 0; i < 4; i++) ep[8 + i] = 8 + perm[i];
  return ep;
}

// ---------------------------------------------------------------------------
// Coordinate move tables, built by decoding a coordinate to cubies, applying
// a move, and re-encoding. Phase-2 tables use only the ten G1 moves.
// ---------------------------------------------------------------------------
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

function buildCoordMoveTables() {
  const twistMove = new Int32Array(2187 * 18);
  const flipMove = new Int32Array(2048 * 18);
  const sliceMove = new Int32Array(495 * 18);
  const idCp = [0, 1, 2, 3, 4, 5, 6, 7];
  const idEp = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const zeroCo = [0, 0, 0, 0, 0, 0, 0, 0];
  const zeroEo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let t = 0; t < 2187; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const [, nco] = applyMove(idCp, co, idEp, zeroEo, m);
      twistMove[t * 18 + m] = twistOf(nco);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const [, , , neo] = applyMove(idCp, zeroCo, idEp, eo, m);
      flipMove[f * 18 + m] = flipOf(neo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const [, , nep] = applyMove(idCp, zeroCo, ep, zeroEo, m);
      sliceMove[s * 18 + m] = sliceOf(nep);
    }
  }
  const cpMove = new Int32Array(40320 * 10);
  const epMove = new Int32Array(40320 * 10);
  const spMove = new Int32Array(24 * 10);
  for (let c = 0; c < 40320; c++) {
    const cp = cpFromCoord(c);
    for (let pi = 0; pi < 10; pi++) {
      const [ncp] = applyMove(cp, zeroCo, idEp, zeroEo, P2_MOVES[pi]);
      cpMove[c * 10 + pi] = cpCoordOf(ncp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const ep = epFromUDCoord(e);
    for (let pi = 0; pi < 10; pi++) {
      const [, , nep] = applyMove(idCp, zeroCo, ep, zeroEo, P2_MOVES[pi]);
      epMove[e * 10 + pi] = epCoordOf(nep);
    }
  }
  for (let p = 0; p < 24; p++) {
    const ep = epFromSlicePerm(p);
    for (let pi = 0; pi < 10; pi++) {
      const [, , nep] = applyMove(idCp, zeroCo, ep, zeroEo, P2_MOVES[pi]);
      spMove[p * 10 + pi] = spCoordOf(nep);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove };
}

// ---------------------------------------------------------------------------
// Pruning tables: exact depths from the solved state, by breadth-first
// search. Unreachable entries (parity-coupled pairs) are filled with 0
// afterwards, which keeps the heuristic admissible.
// ---------------------------------------------------------------------------
function buildPrun1(size, move, nMoves) {
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  prun[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s];
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move[base + m];
      if (prun[ns] < 0) {
        prun[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  for (let i = 0; i < size; i++) if (prun[i] < 0) prun[i] = 0;
  return prun;
}

function buildPrun2(sizeA, sizeB, moveA, moveB, nMoves) {
  const size = sizeA * sizeB;
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  prun[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const ba = a * nMoves;
    const bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[ba + m] * sizeB + moveB[bb + m];
      if (prun[ns] < 0) {
        prun[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  for (let i = 0; i < size; i++) if (prun[i] < 0) prun[i] = 0;
  return prun;
}

// ---------------------------------------------------------------------------
// Tables (built once per run) and heuristics.
// ---------------------------------------------------------------------------
const TABLES = buildCoordMoveTables();
const TWIST_PRUN = buildPrun1(2187, TABLES.twistMove, 18);
const FLIP_PRUN = buildPrun1(2048, TABLES.flipMove, 18);
const SLICE_PRUN = buildPrun1(495, TABLES.sliceMove, 18);
const SLICE_TWIST_PRUN = buildPrun2(495, 2187, TABLES.sliceMove, TABLES.twistMove, 18);
const SLICE_FLIP_PRUN = buildPrun2(495, 2048, TABLES.sliceMove, TABLES.flipMove, 18);
const CP_PRUN = buildPrun1(40320, TABLES.cpMove, 10);
const EP_PRUN = buildPrun1(40320, TABLES.epMove, 10);
const SP_PRUN = buildPrun1(24, TABLES.spMove, 10);
const CP_SLICE_PRUN = buildPrun2(40320, 24, TABLES.cpMove, TABLES.spMove, 10);
const EP_SLICE_PRUN = buildPrun2(40320, 24, TABLES.epMove, TABLES.spMove, 10);

function h1(t, f, s) {
  let h = TWIST_PRUN[t];
  if (FLIP_PRUN[f] > h) h = FLIP_PRUN[f];
  if (SLICE_PRUN[s] > h) h = SLICE_PRUN[s];
  const st = SLICE_TWIST_PRUN[s * 2187 + t];
  if (st > h) h = st;
  const sf = SLICE_FLIP_PRUN[s * 2048 + f];
  if (sf > h) h = sf;
  return h;
}
function h2(cp, ep, sp) {
  let h = CP_PRUN[cp];
  if (EP_PRUN[ep] > h) h = EP_PRUN[ep];
  if (SP_PRUN[sp] > h) h = SP_PRUN[sp];
  const cs = CP_SLICE_PRUN[cp * 24 + sp];
  if (cs > h) h = cs;
  const es = EP_SLICE_PRUN[ep * 24 + sp];
  if (es > h) h = es;
  return h;
}

// ---------------------------------------------------------------------------
// Search. Both phases are depth-first IDA* with a fixed move order, so the
// result depends only on the cube, never on timing or chance. Two pruning
// rules keep the search complete for shortest solutions: no two moves on
// the same face in a row, and no third move on an axis after two moves on
// that same axis (such a triple always has a shorter or equal form).
// ---------------------------------------------------------------------------
const NODE_BUDGET_PER_CUBE = 25000000;
const ENUM_NODE_CAP = 5000000;
const ENUM_MAX_SOLS = 1500;
const P2_NODE_CAP = 750000;
const DEBUG = process.env.CUBEWISE_DEBUG === '1';

// Enumerate phase-1 solutions of exactly `depth` moves (up to maxSols, or
// until nodeCap nodes are spent). Returns { sols, nodes }.
function enumPhase1(t0, f0, s0, depth, maxSols, nodeCap) {
  const sols = [];
  let nodes = 0;
  const path = [];
  const { twistMove, flipMove, sliceMove } = TABLES;
  function dfs(t, f, s, d) {
    nodes++;
    if (nodes > nodeCap || sols.length >= maxSols) return;
    if (t === 0 && f === 0 && s === 0) {
      if (d === depth) sols.push(path.slice());
      return;
    }
    if (d >= depth) return;
    if (d + h1(t, f, s) > depth) return;
    const p1 = path.length > 0 ? path[path.length - 1] : -1;
    const p2 = path.length > 1 ? path[path.length - 2] : -1;
    const bt = t * 18;
    const bf = f * 18;
    const bs = s * 18;
    for (let m = 0; m < 18; m++) {
      if (p1 >= 0 && FACE_OF[m] === FACE_OF[p1]) continue;
      if (p1 >= 0 && p2 >= 0 && AXIS_OF[m] === AXIS_OF[p1] && AXIS_OF[m] === AXIS_OF[p2]) continue;
      // Same-axis neighbours commute (U D = D U), so keep only the
      // canonical order U before D, R before L, F before B; the other
      // order reaches the same state and only duplicates the search.
      if (p1 >= 0 && AXIS_OF[m] === AXIS_OF[p1] && FACE_OF[m] < FACE_OF[p1]) continue;
      path.push(m);
      dfs(twistMove[bt + m], flipMove[bf + m], sliceMove[bs + m], d + 1);
      path.pop();
      if (nodes > nodeCap || sols.length >= maxSols) return;
    }
  }
  dfs(t0, f0, s0, 0);
  return { sols, nodes };
}

// Phase-2 IDA* from (cp, ep, sp) up to maxDepth moves. Returns the first
// (hence shortest) solution found, or null. Returns { sol, nodes }.
function phase2Search(cp0, ep0, sp0, maxDepth, nodeCap) {
  let nodes = 0;
  const path = [];
  const { cpMove, epMove, spMove } = TABLES;
  let found = null;
  function dfs(cp, ep, sp, d, limit) {
    nodes++;
    if (found !== null || nodes > nodeCap) return;
    if (cp === 0 && ep === 0 && sp === 0) {
      found = path.slice();
      return;
    }
    if (d >= limit) return;
    if (d + h2(cp, ep, sp) > limit) return;
    const p1 = path.length > 0 ? path[path.length - 1] : -1;
    const p2 = path.length > 1 ? path[path.length - 2] : -1;
    const bc = cp * 10;
    const be = ep * 10;
    const bs = sp * 10;
    for (let pi = 0; pi < 10; pi++) {
      const m = P2_MOVES[pi];
      if (p1 >= 0 && FACE_OF[m] === FACE_OF[p1]) continue;
      if (p1 >= 0 && p2 >= 0 && AXIS_OF[m] === AXIS_OF[p1] && AXIS_OF[m] === AXIS_OF[p2]) continue;
      if (p1 >= 0 && AXIS_OF[m] === AXIS_OF[p1] && FACE_OF[m] < FACE_OF[p1]) continue;
      path.push(m);
      dfs(cpMove[bc + pi], epMove[be + pi], spMove[bs + pi], d + 1, limit);
      path.pop();
      if (found !== null || nodes > nodeCap) return;
    }
  }
  const lb = h2(cp0, ep0, sp0);
  for (let limit = lb; limit <= maxDepth; limit++) {
    found = null;
    dfs(cp0, ep0, sp0, 0, limit);
    if (found !== null) return { sol: found, nodes };
    if (nodes > nodeCap) break;
  }
  return { sol: null, nodes };
}

// Solve one cube (cubie arrays). Returns a move list, or null if the
// bounded search finds nothing (the caller then falls back).
function solveCube(cp0, co0, ep0, eo0) {
  const t0 = twistOf(co0);
  const f0 = flipOf(eo0);
  const s0 = sliceOf(ep0);
  let best = null;
  let bestLen = Infinity;
  let used = 0;
  let triedCount = 0;
  const tried = new Set();
  const lb1 = h1(t0, f0, s0);
  for (let d1 = lb1; d1 <= 12; d1++) {
    if (used >= NODE_BUDGET_PER_CUBE) break;
    if (best !== null && d1 >= bestLen) break;
    const { sols, nodes } = enumPhase1(t0, f0, s0, d1, ENUM_MAX_SOLS, ENUM_NODE_CAP);
    used += nodes;
    for (const m1 of sols) {
      if (used >= NODE_BUDGET_PER_CUBE) break;
      const [cp, co, ep, eo] = applyMoves(cp0, co0, ep0, eo0, m1);
      void co;
      void eo;
      const c2 = cpCoordOf(cp);
      const e2 = epCoordOf(ep);
      const p2 = spCoordOf(ep);
      // Different phase-1 sequences landing on the same phase-2 state give
      // the same shortest phase-2 length; try each state only once.
      const key = (c2 * 40320 + e2) * 24 + p2;
      if (tried.has(key)) continue;
      tried.add(key);
      triedCount++;
      const lb2 = h2(c2, e2, p2);
      if (d1 + lb2 >= bestLen) continue;
      const maxD2 = Math.min(18, bestLen - 1 - d1);
      if (maxD2 < lb2) continue;
      const r = phase2Search(c2, e2, p2, maxD2, P2_NODE_CAP);
      used += r.nodes;
      if (r.sol !== null) {
        best = m1.concat(r.sol);
        bestLen = best.length;
      }
      if (bestLen <= 18) break;
    }
    if (bestLen <= 18) break;
  }
  if (DEBUG) {
    process.stderr.write(`solve: lb1=${lb1} bestLen=${bestLen} tried=${triedCount} used=${used}\n`);
  }
  if (best === null) {
    // Fallback: any phase-1 solution at depth 12, completed as far as it
    // takes (phase 2 needs at most 18 moves). This always succeeds.
    const { sols } = enumPhase1(t0, f0, s0, 12, 1, 10000000);
    if (sols.length > 0) {
      const m1 = sols[0];
      const [cp, , ep] = applyMoves(cp0, co0, ep0, eo0, m1);
      const r = phase2Search(cpCoordOf(cp), epCoordOf(ep), spCoordOf(ep), 18, 10000000);
      if (r.sol !== null) best = m1.concat(r.sol);
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Main: solve every instance under the input directory, write solutions.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  let moves = [];
  try {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    if (cube !== null) {
      const sol = solveCube(cube[0], cube[1], cube[2], cube[3]);
      if (sol !== null) {
        // Replay the solution; only write it if it really solves the cube.
        const done = applyMoves(cube[0], cube[1], cube[2], cube[3], sol);
        if (isSolved(done[0], done[1], done[2], done[3])) moves = sol;
      }
    }
  } catch {
    moves = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
