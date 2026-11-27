// Fast drop-in for makefun-diff 1.0.0.
//
// Exact same patch as the house reference, much faster. The design:
//
// - Every line is interned once to a small integer id (one Map per case),
//   so the whole diff compares integers instead of strings.
// - The common prefix and suffix are trimmed on ids.
// - The middle is split at certified anchors: lines that occur exactly
//   once in each text and form the longest increasing subsequence of
//   unique lines (earliest in the old text on ties). Matching the most
//   unique lines is what the reference's minimal script does, and
//   earliest-old matches its deletion-first tie-break between equally
//   short scripts. Only the interior of long runs of consecutive anchors
//   is trusted (two anchors at each end of a run are left to Myers, which
//   decides the ambiguous boundary lines exactly, where the reference
//   often matches a repeated line instead of a unique one).
// - Each segment between anchors is solved by Myers's greedy search on a
//   flat Int32Array of V rows (one row per edit distance, packed by
//   diagonal parity, one scratch buffer reused across segments) with the
//   reference's own tie-break: on equal reach, deletion wins. The path is
//   recovered by walking the stored V rows backwards with the same
//   tie-break.
// - The patch is rendered with the reference's hunk rule: 3 kept lines of
//   context, runs at most 6 kept lines apart share a hunk, deletions
//   before insertions in each run.
//
// No dependencies, no I/O, no network, nothing cached between cases:
// run() builds everything it needs from its single input and drops it.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Split a text into lines: cut after every "\n", a "\r" stays part of its line. */
function splitLines(text) {
  const out = [];
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) {
      if (start < text.length) out.push(text.slice(start));
      break;
    }
    out.push(text.slice(start, idx + 1));
    start = idx + 1;
    if (start === text.length) break;
  }
  return out;
}

/** Intern each distinct line string to an integer id, shared by both texts. */
function intern(strs, map, next) {
  const ids = new Int32Array(strs.length);
  for (let i = 0; i < strs.length; i++) {
    const s = strs[i];
    let id = map.get(s);
    if (id === undefined) {
      id = next.value++;
      map.set(s, id);
    }
    ids[i] = id;
  }
  return ids;
}

/**
 * Myers's greedy search over the middle slices A[aOff .. aOff+n) and
 * B[bOff .. bOff+m), returning the edit runs (forward order) as
 * { kind, count } with kind KEEP/DELETE/INSERT. `scratch` is a reusable
 * buffer ({ V, cap, rowStart }) that holds no answers between calls.
 */
function myersRuns(A, aOff, n, B, bOff, m, scratch) {
  if (n === 0 && m === 0) return [];
  // V rows, packed: row d holds d+1 entries, j = (k + d) / 2, k = 2j - d.
  // rowStart[d] is the flat index where row d begins.
  const sc = scratch || { V: new Int32Array(1 << 12), cap: 1 << 12, rowStart: [0] };
  let V = sc.V;
  let cap = sc.cap;
  const rowStart = sc.rowStart;
  rowStart.length = 0;
  rowStart[0] = 0;
  let total = 0;
  let D = -1;
  outer: for (let d = 0; ; d++) {
    const need = total + d + 1;
    if (need > cap) {
      let ncap = cap;
      while (ncap < need) ncap *= 2;
      const NV = new Int32Array(ncap);
      NV.set(V.subarray(0, total));
      V = NV;
      cap = ncap;
      sc.V = V;
      sc.cap = cap;
    }
    const rs = total;
    rowStart[d] = rs;
    total += d + 1;
    const prevRs = d > 0 ? rowStart[d - 1] : 0;
    for (let j = 0; j <= d; j++) {
      const k = 2 * j - d;
      let x;
      if (d === 0) {
        x = 0;
      } else {
        // Deletion candidate: one old line past V[d-1][k-1].
        const pvDel = j > 0 ? V[prevRs + j - 1] : -1;
        const xDel = pvDel >= 0 && pvDel < n ? pvDel + 1 : -1;
        // Insertion candidate: V[d-1][k+1], one new line past it.
        const pvIns = j < d ? V[prevRs + j] : -1;
        const yIns = pvIns >= 0 ? pvIns - (k + 1) : m;
        const xIns = pvIns >= 0 && yIns < m ? pvIns : -1;
        if (xDel < 0 && xIns < 0) {
          V[rs + j] = -1;
          continue;
        }
        // Furthest into the old text wins; on a tie, deletion wins.
        x = xDel >= xIns ? xDel : xIns;
      }
      // Snake: follow every equal line as far as it goes.
      let y = x - k;
      while (x < n && y < m && A[aOff + x] === B[bOff + y]) {
        x++;
        y++;
      }
      V[rs + j] = x;
      if (x >= n && y >= m) {
        D = d;
        break outer;
      }
    }
  }

  // Backtrack from (n, m) with the same tie-break, collecting runs reversed.
  const rev = [];
  let d = D;
  let k = n - m;
  let curX = n;
  while (d > 0) {
    const j = (k + d) >> 1;
    const prevRs = rowStart[d - 1];
    const pvDel = j > 0 ? V[prevRs + j - 1] : -1;
    const xDel = pvDel >= 0 && pvDel < n ? pvDel + 1 : -1;
    const pvIns = j < d ? V[prevRs + j] : -1;
    const yIns = pvIns >= 0 ? pvIns - (k + 1) : m;
    const xIns = pvIns >= 0 && yIns < m ? pvIns : -1;
    let isDel;
    let xEdit;
    let prevK;
    let prevJ;
    if (xDel >= 0 && (xIns < 0 || xDel >= xIns)) {
      isDel = true;
      xEdit = xDel;
      prevK = k - 1;
      prevJ = j - 1;
    } else {
      isDel = false;
      xEdit = xIns;
      prevK = k + 1;
      prevJ = j;
    }
    const snake = curX - xEdit;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: isDel ? DELETE : INSERT, count: 1 });
    curX = V[prevRs + prevJ];
    k = prevK;
    d--;
  }
  if (curX > 0) rev.push({ kind: KEEP, count: curX });

  // Reverse, merging runs of the same kind that touch.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/**
 * The edit runs of the middle slices, split at certified anchors (see the
 * file header). `uniqCount` is the number of distinct line ids in the case.
 */
function anchoredRuns(A, aOff, n, B, bOff, m, uniqCount, scratch) {
  if (n === 0 && m === 0) return [];
  const U = uniqCount;
  const cntA = new Int32Array(U);
  const cntB = new Int32Array(U);
  const posB = new Int32Array(U);
  posB.fill(-1);
  for (let i = 0; i < n; i++) cntA[A[aOff + i]]++;
  for (let j = 0; j < m; j++) {
    const id = B[bOff + j];
    cntB[id]++;
    posB[id] = j;
  }

  // Pool of lines unique in both mids, in old order, with their new position.
  const poolA = [];
  const poolB = [];
  for (let i = 0; i < n; i++) {
    const id = A[aOff + i];
    if (cntA[id] === 1 && cntB[id] === 1) {
      poolA.push(i);
      poolB.push(posB[id]);
    }
  }
  const Np = poolA.length;

  // Longest increasing subsequence, earliest in old order on ties: suffix
  // LIS lengths via a Fenwick tree for suffix maxima over new positions,
  // then a greedy pass taking the earliest old line that still reaches the
  // maximum length.
  const suf = new Int32Array(Np);
  const bit = new Int32Array(m + 2);
  const bitQuery = (idx) => {
    let r = 0;
    while (idx > 0) {
      if (bit[idx] > r) r = bit[idx];
      idx -= idx & -idx;
    }
    return r;
  };
  const bitUpdate = (idx, val) => {
    while (idx <= m) {
      if (val > bit[idx]) bit[idx] = val;
      idx += idx & -idx;
    }
  };
  let Lmax = 0;
  for (let i = Np - 1; i >= 0; i--) {
    const b = poolB[i];
    const q = bitQuery(m - b - 1);
    suf[i] = q + 1;
    if (suf[i] > Lmax) Lmax = suf[i];
    bitUpdate(m - b, suf[i]);
  }
  const ancA = [];
  const ancB = [];
  let lastB = -1;
  let taken = 0;
  for (let i = 0; i < Np; i++) {
    if (poolB[i] > lastB && taken + suf[i] === Lmax) {
      ancA.push(poolA[i]);
      ancB.push(poolB[i]);
      lastB = poolB[i];
      taken++;
    }
  }

  // Keep only the interior of runs of >=6 consecutive anchors (a and b both
  // step by 1): drop 2 anchors at each end of every run. Boundary lines are
  // left to the per-segment Myers, which decides them exactly.
  const keepA = [];
  const keepB = [];
  let t = 0;
  while (t < ancA.length) {
    let e = t;
    while (e + 1 < ancA.length && ancA[e + 1] === ancA[e] + 1 && ancB[e + 1] === ancB[e] + 1) e++;
    const len = e - t + 1;
    if (len >= 6) {
      for (let u = t + 2; u <= e - 2; u++) {
        keepA.push(ancA[u]);
        keepB.push(ancB[u]);
      }
    }
    t = e + 1;
  }

  // Myers per segment, anchors kept between them.
  const runs = [];
  let pa = -1;
  let pb = -1;
  const total = keepA.length;
  for (let sgm = 0; sgm <= total; sgm++) {
    const na = sgm < total ? keepA[sgm] : n;
    const nb = sgm < total ? keepB[sgm] : m;
    runs.push(...myersRuns(A, aOff + pa + 1, na - pa - 1, B, bOff + pb + 1, nb - pb - 1, scratch));
    if (sgm < total) runs.push({ kind: KEEP, count: 1 });
    pa = na;
    pb = nb;
  }
  const out = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else out.push({ kind: r.kind, count: r.count });
  }
  return out;
}

/** make.fun's own patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = splitLines(input.old);
  const b = splitLines(input.new);
  const n = a.length;
  const m = b.length;

  // Intern both texts with one map so equal lines share one id.
  const map = new Map();
  const next = { value: 0 };
  const A = intern(a, map, next);
  const B = intern(b, map, next);

  // Longest common prefix, then longest common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  const scratch = { V: new Int32Array(1 << 12), cap: 1 << 12, rowStart: [0] };
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...anchoredRuns(A, prefix, n - prefix - suffix, B, prefix, m - prefix - suffix, next.value, scratch));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // Change runs: each a stretch of deletions/insertions between kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // Hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const line = a[at];
        out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
      }
      for (let i = 0; i < c.dels; i++) {
        const line = a[c.o + i];
        out.push(line.endsWith('\n') ? `-${line}` : `-${line}\n%\n`);
      }
      for (let i = 0; i < c.ins; i++) {
        const line = b[c.p + i];
        out.push(line.endsWith('\n') ? `+${line}` : `+${line}\n%\n`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = a[at];
      out.push(line.endsWith('\n') ? `=${line}` : `=${line}\n%\n`);
    }
  }
  return out.join('');
}
