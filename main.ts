// Nonogram solver for make.fun nonogram-solver-01.
// Exact mask-based line solving (bit-parallel DP over block placements), worklist
// propagation over dual row/column masks, full cell probing with a per-round work
// allowance, and Luby restarts. Deterministic: the PRNG is seeded from the puzzle
// text and every budget is counted in work units, never wall-clock time, so two
// runs produce byte-identical output. Every instance always gets a valid-format
// solution.txt (the best partial grid found if the work budget runs out).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [W, H] = lines[0].split(' ').map(Number);
  const clue = (l) => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(' ').map(Number);
  };
  return { W, H, rows: lines.slice(1, 1 + H).map(clue), cols: lines.slice(1 + H, 1 + H + W).map(clue) };
}

// OR of m>>t for t=0..len-1, by doubling.
function spreadR(m, len) {
  let r = m, c = 1;
  while (c < len) { const s = Math.min(c, len - c); r |= r >> BigInt(s); c += s; }
  return r;
}
function spreadL(m, len) {
  let r = m, c = 1;
  while (c < len) { const s = Math.min(c, len - c); r |= r << BigInt(s); c += s; }
  return r;
}
// Reachability closure R = m ∪ ((R<<1)&A), by parallel prefix.
function closeL(m, A) {
  let x = m, a = A;
  x |= (x << 1n) & a; a &= a << 1n;
  x |= (x << 2n) & a; a &= a << 2n;
  x |= (x << 4n) & a; a &= a << 4n;
  x |= (x << 8n) & a; a &= a << 8n;
  x |= (x << 16n) & a; a &= a << 16n;
  x |= (x << 32n) & a; a &= a << 32n;
  x |= (x << 64n) & a;
  return x;
}
function closeR(m, A) {
  let x = m, a = A;
  x |= (x >> 1n) & a; a &= a >> 1n;
  x |= (x >> 2n) & a; a &= a >> 2n;
  x |= (x >> 4n) & a; a &= a >> 4n;
  x |= (x >> 8n) & a; a &= a >> 8n;
  x |= (x >> 16n) & a; a &= a >> 16n;
  x |= (x >> 32n) & a; a &= a >> 32n;
  x |= (x >> 64n) & a;
  return x;
}

function prepLine(clue, L) {
  const cellMask = (1n << BigInt(L)) - 1n;
  const posMask = (1n << BigInt(L + 1)) - 1n;
  const baseStarts = clue.map((len) => (len > L ? 0n : ((1n << BigInt(L - len + 1)) - 1n) & posMask));
  return { clue, L, k: clue.length, cellMask, posMask, bitL: 1n << BigInt(L), baseStarts, lenB: clue.map((n) => BigInt(n)) };
}

// Exact line solver: cells filled/empty in every valid arrangement, or null.
function solveLine(F, E, P) {
  const { clue, k, cellMask, posMask, bitL, baseStarts, lenB } = P;
  const NF = ~F & cellMask;
  const NFpos = (NF << 1n) & posMask;
  const startsArr = new Array(k);
  const spCache = new Map();
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    let sp = spCache.get(len);
    if (sp === undefined) { sp = spreadR(E, len); spCache.set(len, sp); }
    startsArr[j] = baseStarts[j] & ~sp;
  }
  const left = [closeL(1n, NFpos)];
  const ends = [1n];
  for (let j = 0; j < k; j++) {
    const e = (left[j] & startsArr[j]) << lenB[j];
    ends.push(e);
    left.push(closeL(((e << 1n) & NFpos) | (e & bitL), NFpos));
  }
  if (!(left[k] & bitL)) return null;
  const right = new Array(k + 1);
  right[k] = closeR(bitL, NF);
  const okEnds = new Array(k);
  for (let j = k - 1; j >= 0; j--) {
    okEnds[j] = ((right[j + 1] >> 1n) & NF) | (right[j + 1] & bitL);
    right[j] = closeR(startsArr[j] & (okEnds[j] >> lenB[j]), NF);
  }
  let canF = 0n, canE = 0n;
  for (let j = 0; j <= k; j++) canE |= (left[j] | ends[j]) & (right[j] >> 1n);
  for (let j = 0; j < k; j++) {
    const st = left[j] & startsArr[j] & (okEnds[j] >> lenB[j]);
    canF |= spreadL(st, clue[j]);
  }
  canF &= cellMask & ~E; canE &= NF;
  return [canF & ~canE, canE & ~canF];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pop32 = (x) => { x -= (x >> 1) & 0x55555555; x = (x & 0x33333333) + ((x >> 2) & 0x33333333); x = (x + (x >> 4)) & 0x0f0f0f0f; return (x * 0x01010101) >>> 24; };
const popcount = (m) => pop32(Number(m & 0xffffffffn)) + pop32(Number((m >> 32n) & 0xffffffffn)) + pop32(Number(m >> 64n));

function solvePuzzle(text, cap) {
  const { W, H, rows, cols } = parsePuzzle(text);
  const rowP = rows.map((c) => prepLine(c, W));
  const colP = cols.map((c) => prepLine(c, H));
  let seed = 2166136261;
  for (let i = 0; i < text.length; i++) { seed ^= text.charCodeAt(i); seed = Math.imul(seed, 16777619); }
  const rnd = mulberry32(seed);
  const maskW = (1n << BigInt(W)) - 1n;
  const maskH = (1n << BigInt(H)) - 1n;
  const TOTAL = W * H;
  const bit = []; for (let i = 0; i <= Math.max(W, H); i++) bit.push(1n << BigInt(i));
  const work = { n: 0 };
  const cache = new Map();
  const cachedSolve = (lineId, F, E, P) => {
    const key = (BigInt(lineId) << 144n) | (F << 72n) | E;
    let r = cache.get(key);
    if (r === undefined) {
      work.n += 4;
      r = solveLine(F, E, P);
      if (cache.size > 500000) cache.clear();
      cache.set(key, r);
    } else work.n += 1;
    return r;
  };
  const lowBitIdx = (m) => (m & -m).toString(2).length - 1;

  const newState = () => ({ RF: new Array(H).fill(0n), RE: new Array(H).fill(0n), CF: new Array(W).fill(0n), CE: new Array(W).fill(0n), settled: 0 });
  const copyState = (s) => ({ RF: s.RF.slice(), RE: s.RE.slice(), CF: s.CF.slice(), CE: s.CE.slice(), settled: s.settled });
  const isSolved = (s) => s.settled === TOTAL;

  function setCell(s, x, y, filled) {
    if (filled) { s.RF[y] |= bit[x]; s.CF[x] |= bit[y]; } else { s.RE[y] |= bit[x]; s.CE[x] |= bit[y]; }
    s.settled++;
  }

  function propagate(s, dR, dC) {
    while (dR || dC) {
      while (dR) {
        const y = lowBitIdx(dR); dR &= ~bit[y];
        if (work.n > cap) return 'out';
        const r = cachedSolve(y, s.RF[y], s.RE[y], rowP[y]);
        if (!r) return 'contra';
        const dF = r[0] & ~s.RF[y], dE = r[1] & ~s.RE[y];
        if (dF || dE) {
          s.RF[y] = r[0]; s.RE[y] = r[1];
          s.settled += popcount(dF) + popcount(dE);
          let d = dF;
          while (d) { const x = lowBitIdx(d); d &= ~bit[x]; s.CF[x] |= bit[y]; dC |= bit[x]; }
          d = dE;
          while (d) { const x = lowBitIdx(d); d &= ~bit[x]; s.CE[x] |= bit[y]; dC |= bit[x]; }
        }
      }
      while (dC) {
        const x = lowBitIdx(dC); dC &= ~bit[x];
        if (work.n > cap) return 'out';
        const r = cachedSolve(H + x, s.CF[x], s.CE[x], colP[x]);
        if (!r) return 'contra';
        const dF = r[0] & ~s.CF[x], dE = r[1] & ~s.CE[x];
        if (dF || dE) {
          s.CF[x] = r[0]; s.CE[x] = r[1];
          s.settled += popcount(dF) + popcount(dE);
          let d = dF;
          while (d) { const y = lowBitIdx(d); d &= ~bit[y]; s.RF[y] |= bit[x]; dR |= bit[y]; }
          d = dE;
          while (d) { const y = lowBitIdx(d); d &= ~bit[y]; s.RE[y] |= bit[x]; dR |= bit[y]; }
        }
      }
    }
    return 'ok';
  }

  let solvedState = null;
  let bestPartial = null, bestSettled = -1;
  const notePartial = (s) => { if (s.settled > bestSettled) { bestSettled = s.settled; bestPartial = copyState(s); } };

  function probeCell(s, x, y) {
    const trial = (filled) => {
      const s2 = copyState(s);
      setCell(s2, x, y, filled);
      const st = propagate(s2, bit[y], bit[x]);
      return { s2, st };
    };
    const a = trial(true);
    if (a.st === 'out') return { kind: 'out' };
    if (a.st === 'ok' && isSolved(a.s2)) return { kind: 'solved', state: a.s2 };
    const b = trial(false);
    if (b.st === 'out') return { kind: 'out' };
    if (b.st === 'ok' && isSolved(b.s2)) return { kind: 'solved', state: b.s2 };
    if (a.st === 'contra' && b.st === 'contra') return { kind: 'contra' };
    if (a.st === 'contra') return { kind: 'force', state: b.s2 };
    if (b.st === 'contra') return { kind: 'force', state: a.s2 };
    let common = false;
    const s3 = copyState(s);
    let dR = 0n, dC = 0n;
    for (let yy = 0; yy < H; yy++) {
      const cF = a.s2.RF[yy] & b.s2.RF[yy] & ~s.RF[yy];
      const cE = a.s2.RE[yy] & b.s2.RE[yy] & ~s.RE[yy];
      if (cF || cE) {
        common = true; dR |= bit[yy];
        s3.settled += popcount(cF) + popcount(cE);
        let d = cF; while (d) { const xx = lowBitIdx(d); d &= ~bit[xx]; s3.RF[yy] |= bit[xx]; s3.CF[xx] |= bit[yy]; dC |= bit[xx]; }
        d = cE; while (d) { const xx = lowBitIdx(d); d &= ~bit[xx]; s3.RE[yy] |= bit[xx]; s3.CE[xx] |= bit[yy]; dC |= bit[xx]; }
      }
    }
    if (common) {
      const st = propagate(s3, dR, dC);
      if (st === 'out') return { kind: 'out' };
      if (st === 'contra') return { kind: 'contra' };
      if (isSolved(s3)) return { kind: 'solved', state: s3 };
      return { kind: 'force', state: s3 };
    }
    return { kind: 'branch', sF: a.s2, sE: b.s2, impF: a.s2.settled - s.settled, impE: b.s2.settled - s.settled };
  }

  function probeRound(s, allowance) {
    const rowU = new Array(H), colU = new Array(W);
    for (let y = 0; y < H; y++) rowU[y] = W - popcount(s.RF[y] | s.RE[y]);
    for (let x = 0; x < W; x++) colU[x] = H - popcount(s.CF[x] | s.CE[x]);
    const cells = [];
    for (let y = 0; y < H; y++) {
      let u = ~(s.RF[y] | s.RE[y]) & maskW;
      while (u) { const x = lowBitIdx(u); u &= ~bit[x]; cells.push({ x, y, sc: rowU[y] + colU[x] }); }
    }
    cells.sort((p, q) => p.sc - q.sc || p.y - q.y || p.x - q.x);
    const w0 = work.n;
    let best = null;
    for (const c of cells) {
      const pr = probeCell(s, c.x, c.y);
      if (pr.kind !== 'branch') return pr;
      const score = Math.min(pr.impF, pr.impE) * 10000 + pr.impF + pr.impE;
      if (!best || score > best.score) best = { ...pr, score };
      if (work.n - w0 > allowance) break;
    }
    return best ?? { kind: 'contra' };
  }

  function dfs(s, wCap, allowance) {
    for (;;) {
      if (isSolved(s)) { solvedState = s; return true; }
      notePartial(s);
      if (work.n > wCap) return false;
      const pr = probeRound(s, allowance);
      if (pr.kind === 'out' || pr.kind === 'contra') return false;
      if (pr.kind === 'solved') { solvedState = pr.state; return true; }
      if (pr.kind === 'force') { s = pr.state; continue; }
      const order = pr.impF >= pr.impE ? [pr.sF, pr.sE] : [pr.sE, pr.sF];
      if (rnd() < 0.08) order.reverse();
      for (const child of order) {
        if (dfs(child, wCap, allowance)) return true;
        if (work.n > wCap) return false;
      }
      return false;
    }
  }

  const luby = (i) => {
    let k = 1;
    while ((1 << k) - 1 < i) k++;
    if (i === (1 << k) - 1) return 1 << (k - 1);
    return luby(i - (1 << (k - 1)) + 1);
  };

  const allowance = Math.max(4000, Math.min(40000, TOTAL * 10));
  let restart = 0;
  while (!solvedState && work.n <= cap) {
    restart++;
    const s = newState();
    const st = propagate(s, maskH, maskW);
    if (st !== 'ok') break;
    if (isSolved(s)) { solvedState = s; break; }
    dfs(s, Math.min(cap, work.n + 250000 * luby(restart)), allowance);
  }

  const fin = solvedState ?? bestPartial ?? newState();
  const lines = [];
  for (let y = 0; y < H; y++) {
    let str = '';
    for (let x = 0; x < W; x++) str += (fin.RF[y] & bit[x]) ? '#' : '.';
    lines.push(str);
  }
  return { text: lines.join('\n') + '\n', work: work.n };
}

// ---- driver: one 60s wall across the set; work caps by size class under a global cap.
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const GLOBAL_CAP = 2000000;
const classCap = (w, h) => {
  const m = Math.max(w, h);
  if (m <= 30) return 150000;
  if (m <= 50) return 600000;
  return 200000;
};
const ids = readdirSync(I).sort();
const jobs = ids.map((id) => {
  const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
  const [w, h] = text.split('\n')[0].split(' ').map(Number);
  return { id, text, area: w * h, cap: classCap(w, h) };
});
jobs.sort((a, b) => a.area - b.area || (a.id < b.id ? -1 : 1));
let spent = 0;
for (const job of jobs) {
  const cap = Math.max(3000, Math.min(job.cap, GLOBAL_CAP - spent));
  const r = solvePuzzle(job.text, cap);
  spent += r.work;
  mkdirSync(join(O, job.id), { recursive: true });
  writeFileSync(join(O, job.id, 'solution.txt'), r.text);
}
