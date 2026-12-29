// Vector drawings of the model: orthographic projection with hidden lines worked out exactly, and
// section cuts whose faces are only filled when the cut part is closed. Lengths are inches.
import { Box3, Vector3 } from 'three';
import type { Group, SectionPlane } from './document';
import { newellNormal } from './geom';
import { parseEdgeKey } from './mesh';

/** Looking along -n, with u to the right and v up. */
export interface ViewBasis { u: Vector3; v: Vector3; n: Vector3 }
export type SectionCut = Pick<SectionPlane, 'point' | 'normal'>;
export type P2 = [number, number];
/** A line on the drawing plane, in model inches; `part` is the group it belongs to. */
export interface Seg { a: P2; b: P2; part: number }

interface SolidEdge { a: Vector3; b: Vector3; /** Normals either side of a facet edge on a curve: drawn only as an outline. */ smooth?: [Vector3, Vector3] }
interface SolidFace { loops: Vector3[][]; normal: Vector3 }
/** One connected piece of a part, in world space. */
export interface Solid {
  part: number;
  name: string;
  /** Its own tag, or the nearest one above it. */
  tag: string;
  color?: string;
  edges: SolidEdge[];
  faces: SolidFace[];
  verts: Vector3[];
  /** For section cuts: faces as loops of vertex ids. */
  topo: { verts: Map<number, Vector3>; faces: number[][][] };
}
/** The face a section leaves on a part. */
export interface Cap { part: number; name: string; tag: string; color?: string; loops: Vector3[][] }
export interface CutModel { solids: Solid[]; caps: Cap[]; /** Outlines of parts that aren't closed, so they can't be filled. */ open: Seg3[]; warnings: string[] }
export interface Seg3 { a: Vector3; b: Vector3; part: number }

const SMOOTH = Math.cos((23 * Math.PI) / 180);
const FLAT = 1 - 1e-6;
const ON_PLANE = 1e-6;
const MAX_EDGES = 100_000;

export interface CollectOptions {
  isTagVisible?: (tag: string) => boolean;
  partName?: (g: Group) => string;
  /** Leave parts out. */
  include?: (g: Group) => boolean;
  /** Move a part for an exploded view. */
  offset?: (g: Group) => Vector3 | undefined;
}

/** True when neither the group nor anything above it is hidden. */
export function isShown(g: Group, visible: (tag: string) => boolean = () => true): boolean {
  for (let p: Group | null = g; p; p = p.parent) if (p.hidden || (p.tag && !visible(p.tag))) return false;
  return true;
}

export function collectSolids(root: Group, o: CollectOptions = {}): Solid[] {
  const visible = o.isTagVisible ?? (() => true);
  const out: Solid[] = [];
  if (!isShown(root, visible)) return out;
  let total = 0;
  const visit = (g: Group, above: string) => {
    if (g.hidden || (g.tag && !visible(g.tag))) return;
    const tag = g.tag || above;
    if ((g.mesh.faces.size || g.mesh.lines.size) && (o.include?.(g) ?? true)) {
      const m = g.worldMatrix();
      const move = o.offset?.(g);
      const at = new Map<number, Vector3>();
      for (const [id, p] of g.mesh.verts) {
        const q = p.clone().applyMatrix4(m);
        if (![q.x, q.y, q.z].every(Number.isFinite)) throw new Error('Cannot draw a model with non-finite coordinates');
        at.set(id, move ? q.add(move) : q);
      }
      // connected pieces
      const up = new Map<number, number>();
      const find = (i: number): number => { let r = i; while (up.has(r)) r = up.get(r)!; if (r !== i) up.set(i, r); return r; };
      const join = (a: number, b: number) => { const [x, y] = [find(a), find(b)]; if (x !== y) up.set(x, y); };
      for (const f of g.mesh.faces.values()) for (const l of [f.outer, ...f.holes]) for (const v of l) join(v, f.outer[0]);
      const edges = g.mesh.allEdges();
      for (const [a, b] of edges.values()) join(a, b);
      const pieces = new Map<number, Solid>();
      const pieceOf = (v: number) => {
        const r = find(v);
        let s = pieces.get(r);
        if (!s) pieces.set(r, (s = { part: g.id, name: (o.partName?.(g) ?? g.name) || 'Part', tag, edges: [], faces: [], verts: [], topo: { verts: at, faces: [] } }));
        return s;
      };
      const beside = new Map<string, { n: Vector3; tri: boolean }[]>();
      for (const f of g.mesh.faces.values()) {
        const loops = [f.outer, ...f.holes];
        const n = newellNormal(f.outer.map((v) => at.get(v)!));
        const s = pieceOf(f.outer[0]);
        s.color ??= f.color;
        s.topo.faces.push(loops);
        const sliver = n.length() < 1e-10;
        if (!sliver) s.faces.push({ loops: loops.map((l) => l.map((v) => at.get(v)!)), normal: n.normalize() });
        for (const k of g.mesh.faceEdgeKeys(f)) {
          const list = beside.get(k);
          const side = { n, tri: sliver || (loops.length === 1 && f.outer.length === 3) };
          if (list) list.push(side);
          else beside.set(k, [side]);
        }
      }
      for (const [k, [a, b]] of edges) {
        const [p, q] = [at.get(a)!, at.get(b)!];
        if (p.distanceToSquared(q) < 1e-12) continue;
        if (++total > MAX_EDGES) throw new Error('Too many edges for a printable drawing');
        const s = pieceOf(a);
        const f = beside.get(k);
        if (f?.length === 2) {
          const dot = f[0].n.dot(f[1].n);
          // lines between the triangles of an imported flat face aren't edges of the part
          if (Math.abs(dot) > FLAT && f[0].tri && f[1].tri) continue;
          if (dot > SMOOTH && dot < FLAT) { s.edges.push({ a: p, b: q, smooth: [f[0].n, f[1].n] }); continue; }
        }
        s.edges.push({ a: p, b: q });
      }
      for (const v of at.keys()) if (pieces.has(find(v))) pieces.get(find(v))!.verts.push(at.get(v)!);
      out.push(...pieces.values());
    }
    for (const c of g.children) visit(c, tag);
  };
  let above = '';
  for (let p = root.parent; p && !above; p = p.parent) above = p.tag;
  visit(root, above);
  return out;
}

export function boundsOf(solids: readonly Solid[]): Box3 {
  const b = new Box3().makeEmpty();
  for (const s of solids) for (const v of s.verts) b.expandByPoint(v);
  return b;
}

export function planeOf(s: SectionCut): { point: Vector3; normal: Vector3; distance(p: Vector3): number } {
  const point = new Vector3(...s.point);
  const normal = new Vector3(...s.normal);
  if (![...point.toArray(), ...normal.toArray()].every(Number.isFinite) || normal.lengthSq() < 1e-12)
    throw new Error('The section plane is damaged; delete it and place it again');
  normal.normalize();
  const d = normal.dot(point);
  return { point, normal, distance: (p) => normal.dot(p) - d };
}

/**
 * Remove what is on the side the normal points to. A part that only touches the plane isn't cut: it
 * stays whole behind it and is removed in front of it. Connections come from the mesh's own edges, not from
 * comparing positions, so a closed part always gives closed loops.
 */
export function cutSolids(solids: readonly Solid[], section: SectionCut): CutModel {
  const plane = planeOf(section);
  const out: CutModel = { solids: [], caps: [], open: [], warnings: [] };
  const leaky = new Set<string>();
  for (const s of solids) {
    let [lo, hi] = [Infinity, -Infinity];
    for (const v of s.verts) { const d = plane.distance(v); lo = Math.min(lo, d); hi = Math.max(hi, d); }
    if (hi <= ON_PLANE) { out.solids.push(s); continue; }
    if (lo >= -ON_PLANE) continue;
    const off = (p: Vector3) => plane.distance(p) > ON_PLANE;
    const meet = (a: Vector3, b: Vector3) => {
      const [da, db] = [plane.distance(a), plane.distance(b)];
      return a.clone().lerp(b, Math.min(1, Math.max(0, da / (da - db))));
    };
    const kept: Solid = { ...s, edges: [], faces: [], verts: s.verts.filter((v) => !off(v)) };
    for (const e of s.edges) {
      const [ca, cb] = [off(e.a), off(e.b)];
      if (ca && cb) continue;
      const next = ca || cb ? { ...e, ...(ca ? { a: meet(e.a, e.b) } : { b: meet(e.a, e.b) }) } : e;
      if (next.a.distanceToSquared(next.b) > 1e-12) kept.edges.push(next);
    }
    for (const f of s.faces) {
      const loops = f.loops.map((l) => l.flatMap((p, i) => {
        const q = l[(i + 1) % l.length];
        return [...(off(p) ? [] : [p]), ...(off(p) !== off(q) ? [meet(p, q)] : [])];
      })).filter((l) => l.length > 2);
      if (loops.length) kept.faces.push({ loops, normal: f.normal });
    }
    // every mesh edge through the plane is a corner of the cut; every face joins corners in pairs
    const { verts, faces } = s.topo;
    const at = new Map<string, Vector3>();
    const links = new Map<string, string[]>();
    let closed = true;
    for (const loops of faces) {
      const hits: string[] = [];
      for (const l of loops) l.forEach((a, i) => {
        const b = l[(i + 1) % l.length];
        const [p, q] = [verts.get(a)!, verts.get(b)!];
        if (off(p) === off(q)) return;
        const k = a < b ? `${a}_${b}` : `${b}_${a}`;
        if (!at.has(k)) at.set(k, a < b ? meet(p, q) : meet(q, p));
        hits.push(k);
      });
      if (hits.length < 2) continue;
      const first = at.get(hits[0])!;
      const far = hits.map((k) => at.get(k)!).reduce((m, p) => (p.distanceToSquared(first) > m.distanceToSquared(first) ? p : m));
      const dir = far.clone().sub(first);
      hits.sort((x, y) => at.get(x)!.dot(dir) - at.get(y)!.dot(dir));
      for (let i = 0; i + 1 < hits.length; i += 2) {
        links.set(hits[i], [...(links.get(hits[i]) ?? []), hits[i + 1]]);
        links.set(hits[i + 1], [...(links.get(hits[i + 1]) ?? []), hits[i]]);
      }
    }
    for (const l of links.values()) if (l.length % 2) closed = false;
    if (closed) {
      const loops: Vector3[][] = [];
      for (const start of links.keys()) while (links.get(start)!.length) {
        const loop: Vector3[] = [];
        let k = start;
        do {
          loop.push(at.get(k)!);
          const next = links.get(k)!.pop()!;
          const back = links.get(next)!;
          back.splice(back.indexOf(k), 1);
          k = next;
        } while (k !== start && links.get(k)!.length);
        const tidy = straighten(loop);
        if (tidy.length > 2) loops.push(tidy);
      }
      if (loops.length) {
        out.caps.push({ part: s.part, name: s.name, tag: s.tag, color: s.color, loops });
        kept.faces.push({ loops, normal: plane.normal.clone() });
      }
    } else {
      leaky.add(s.name);
      const done = new Set<string>();
      for (const [k, ls] of links) for (const q of ls) {
        const id = k < q ? `${k}|${q}` : `${q}|${k}`;
        if (done.has(id)) continue;
        done.add(id);
        out.open.push({ a: at.get(k)!, b: at.get(q)!, part: s.part });
      }
    }
    out.solids.push(kept);
  }
  for (const n of leaky) out.warnings.push(`“${n}” isn’t a closed solid, so its cut is outlined but not filled.`);
  return out;
}

/** Drop repeated points and points in the middle of straight runs. */
function straighten(loop: Vector3[]): Vector3[] {
  const pts = loop.filter((p, i) => p.distanceToSquared(loop[(i + 1) % loop.length]) > 1e-12);
  for (let i = 0; i < pts.length && pts.length > 2; ) {
    const a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length];
    const [u, w] = [pts[i].clone().sub(a), b.clone().sub(pts[i])];
    if (u.clone().cross(w).length() < 1e-7 * Math.max(1, u.length() * w.length())) { pts.splice(i, 1); i = Math.max(0, i - 1); }
    else i++;
  }
  return pts;
}

// ---------- projection ----------

/** Even-odd test against several loops. */
export function inLoops(x: number, y: number, loops: readonly P2[][]): boolean {
  let inside = false;
  for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const [xi, yi] = l[i], [xj, yj] = l[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Where a→b crosses the loops' lines, as fractions of its length between 0 and 1. */
function crossings(a: P2, b: P2, loops: readonly P2[][]): number[] {
  const out: number[] = [];
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const [px, py] = l[j];
    const [ex, ey] = [l[i][0] - px, l[i][1] - py];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((px - a[0]) * ey - (py - a[1]) * ex) / den;
    const s = ((px - a[0]) * dy - (py - a[1]) * dx) / den;
    if (t > 1e-9 && t < 1 - 1e-9 && s > -1e-9 && s < 1 + 1e-9) out.push(t);
  }
  return out;
}

const between = (a: P2, b: P2, t: number): P2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** The parts of a line inside (or outside) a region. */
export function clipToLoops(s: Seg, loops: readonly P2[][], keep: 'inside' | 'outside'): Seg[] {
  const ts = [0, ...crossings(s.a, s.b, loops).sort((x, y) => x - y), 1];
  const out: Seg[] = [];
  let from = -1;
  for (let i = 0; i + 1 < ts.length; i++) {
    const [mx, my] = between(s.a, s.b, (ts[i] + ts[i + 1]) / 2);
    const ok = inLoops(mx, my, loops) === (keep === 'inside');
    if (ok && from < 0) from = ts[i];
    if (from >= 0 && (!ok || i + 2 === ts.length)) {
      const to = ok ? ts[i + 1] : ts[i];
      if (to - from > 1e-9) out.push({ ...s, a: between(s.a, s.b, from), b: between(s.a, s.b, to) });
      from = -1;
    }
  }
  return out;
}

const DEPTH = 1e-4;

export interface Projection {
  visible: Seg[];
  hidden: Seg[];
  /** A point in each part's face that can be seen, for its label. */
  labels: { part: number; at: P2 }[];
}

/** Split every edge into what can be seen and what is behind a face. */
export function projectSolids(solids: readonly Solid[], basis: ViewBasis, o: { hidden?: boolean; labels?: boolean } = {}): Projection {
  const { u, v, n } = basis;
  const flat = (p: Vector3): P2 => [p.dot(u), p.dot(v)];
  interface F { loops: P2[][]; x0: number; x1: number; y0: number; y1: number; top: number; /** depth = c + gx*x + gy*y */ c: number; gx: number; gy: number; part: number; area: number; mark: number }
  const faces: F[] = [];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of solids) for (const f of s.faces) {
    const nw = f.normal.dot(n);
    if (Math.abs(nw) < 1e-6) continue; // edge-on: hides nothing
    const loops = f.loops.map((l) => l.map(flat));
    const g: F = { loops, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, top: -Infinity, c: f.normal.dot(f.loops[0][0]) / nw, gx: -f.normal.dot(u) / nw, gy: -f.normal.dot(v) / nw, part: s.part, area: 0, mark: -1 };
    for (const l of loops) for (const [x, y] of l) { g.x0 = Math.min(g.x0, x); g.x1 = Math.max(g.x1, x); g.y0 = Math.min(g.y0, y); g.y1 = Math.max(g.y1, y); }
    for (const l of f.loops) for (const p of l) g.top = Math.max(g.top, p.dot(n));
    g.area = (g.x1 - g.x0) * (g.y1 - g.y0);
    x0 = Math.min(x0, g.x0); x1 = Math.max(x1, g.x1); y0 = Math.min(y0, g.y0); y1 = Math.max(y1, g.y1);
    faces.push(g);
  }
  // faces by square of the drawing, so an edge is only compared with what is near it
  const N = Math.max(1, Math.min(64, Math.ceil(Math.sqrt(faces.length) / 2)));
  const cell = (x: number, lo: number, hi: number) => Math.max(0, Math.min(N - 1, Math.floor(((x - lo) / Math.max(hi - lo, 1e-9)) * N)));
  const grid: F[][] = Array.from({ length: N * N }, () => []);
  for (const f of faces) for (let i = cell(f.x0, x0, x1); i <= cell(f.x1, x0, x1); i++) for (let j = cell(f.y0, y0, y1); j <= cell(f.y1, y0, y1); j++) grid[j * N + i].push(f);
  let stamp = 0;
  const near = (a: P2, b: P2, fn: (f: F) => void) => {
    const id = ++stamp;
    const [ax, bx, ay, by] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    for (let i = cell(ax, x0, x1); i <= cell(bx, x0, x1); i++) for (let j = cell(ay, y0, y1); j <= cell(by, y0, y1); j++)
      for (const f of grid[j * N + i]) {
        if (f.mark === id) continue;
        f.mark = id;
        if (f.x1 >= ax && f.x0 <= bx && f.y1 >= ay && f.y0 <= by) fn(f);
      }
  };

  const visible: Seg[] = [];
  const hidden: Seg[] = [];
  for (const s of solids) for (const e of s.edges) {
    if (e.smooth && e.smooth[0].dot(n) > 1e-9 === e.smooth[1].dot(n) > 1e-9) continue;
    const [a, b] = [flat(e.a), flat(e.b)];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
    const [da, db] = [e.a.dot(n), e.b.dot(n)];
    const low = Math.min(da, db);
    const covered: [number, number][] = [];
    near(a, b, (f) => {
      if (f.top <= low + DEPTH) return;
      const ga = f.c + f.gx * a[0] + f.gy * a[1] - da - DEPTH;
      const gb = f.c + f.gx * b[0] + f.gy * b[1] - db - DEPTH;
      if (ga <= 0 && gb <= 0) return;
      const ts = [0, ...crossings(a, b, f.loops), ...(ga > 0 !== gb > 0 ? [ga / (ga - gb)] : []), 1].sort((x, y) => x - y);
      for (let i = 0; i + 1 < ts.length; i++) {
        if (ts[i + 1] - ts[i] < 1e-9) continue;
        const t = (ts[i] + ts[i + 1]) / 2;
        if (ga + (gb - ga) * t <= 0) continue;
        const [x, y] = between(a, b, t);
        if (inLoops(x, y, f.loops)) covered.push([ts[i], ts[i + 1]]);
      }
    });
    covered.sort((p, q) => p[0] - q[0]);
    let t = 0;
    const put = (list: Seg[], from: number, to: number) => { if (to - from > 1e-7) list.push({ a: between(a, b, from), b: between(a, b, to), part: s.part }); };
    for (const [from, to] of covered) {
      if (from > t) put(visible, t, from);
      if (to > t && o.hidden) put(hidden, Math.max(t, from), to);
      t = Math.max(t, to);
    }
    put(visible, t, 1);
  }

  const labels: Projection['labels'] = [];
  if (o.labels) {
    const byPart = new Map<number, F[]>();
    for (const f of faces) byPart.set(f.part, [...(byPart.get(f.part) ?? []), f]);
    for (const [part, own] of byPart) {
      own.sort((p, q) => q.area - p.area);
      search: for (const f of own.slice(0, 6)) for (const fy of [0.5, 0.25, 0.75, 0.1, 0.9]) for (const fx of [0.5, 0.25, 0.75, 0.1, 0.9]) {
        const p: P2 = [f.x0 + (f.x1 - f.x0) * fx, f.y0 + (f.y1 - f.y0) * fy];
        if (!inLoops(p[0], p[1], f.loops)) continue;
        const d = f.c + f.gx * p[0] + f.gy * p[1];
        let clear = true;
        near(p, p, (k) => { if (k.c + k.gx * p[0] + k.gy * p[1] > d + DEPTH && inLoops(p[0], p[1], k.loops)) clear = false; });
        if (clear) { labels.push({ part, at: p }); break search; }
      }
    }
  }
  return { visible, hidden, labels };
}

/**
 * Remove repeats: lines on top of each other become one, and a line already drawn in an earlier
 * list is left out of the later ones, so a dash never sits on a solid line.
 */
export function layerLines(...lists: (readonly Seg[])[]): Seg[][] {
  const drawn = new Map<string, [number, number][]>();
  return lists.map((list) => {
    const lines = new Map<string, { d: P2; o: P2; spans: { r: [number, number]; part: number }[] }>();
    for (const s of list) {
      let [dx, dy] = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
      const len = Math.hypot(dx, dy);
      if (len < 1e-7) continue;
      dx /= len; dy /= len;
      if (dx < -1e-7 || (Math.abs(dx) <= 1e-7 && dy < 0)) { dx = -dx; dy = -dy; }
      const off = s.a[0] * dy - s.a[1] * dx;
      const k = `${Math.round(dx * 1e5)}|${Math.round(dy * 1e5)}|${Math.round(off * 1e4)}`;
      const t = [s.a, s.b].map(([x, y]) => x * dx + y * dy).sort((p, q) => p - q) as [number, number];
      const line = lines.get(k);
      if (line) line.spans.push({ r: t, part: s.part });
      else lines.set(k, { d: [dx, dy], o: [off * dy, -off * dx], spans: [{ r: t, part: s.part }] });
    }
    const out: Seg[] = [];
    for (const [k, { d, o, spans }] of lines) {
      spans.sort((p, q) => p.r[0] - q.r[0]);
      const merged: { r: [number, number]; part: number }[] = [];
      for (const s of spans) {
        const last = merged[merged.length - 1];
        if (last && s.r[0] <= last.r[1] + 1e-6) last.r[1] = Math.max(last.r[1], s.r[1]);
        else merged.push({ r: [...s.r], part: s.part });
      }
      const before = drawn.get(k) ?? [];
      for (const m of merged) {
        let from = m.r[0];
        const put = (to: number) => { if (to - from > 1e-5) out.push({ a: [o[0] + d[0] * from, o[1] + d[1] * from], b: [o[0] + d[0] * to, o[1] + d[1] * to], part: m.part }); };
        for (const [p, q] of before) { if (q <= from || p >= m.r[1]) continue; put(p); from = Math.max(from, q); }
        put(m.r[1]);
      }
      drawn.set(k, [...before, ...merged.map((m) => m.r)].sort((p, q) => p[0] - q[0]));
    }
    return out;
  });
}

/** A short code for a set of parts' shapes and places: the same model always gives the same code. */
export function fingerprint(parts: Iterable<{ group: Group; matrix: { elements: ArrayLike<number> } }>): string {
  let h = 0x811c9dc5;
  const add = (n: number) => { for (let i = 0; i < 4; i++) { h ^= (n >>> (i * 8)) & 255; h = Math.imul(h, 0x01000193); } };
  const len = (x: number) => add(Math.round(x * 1e4) | 0);
  for (const { group, matrix } of parts) {
    add(group.id);
    for (let i = 0; i < 16; i++) len(matrix.elements[i]);
    for (const p of group.mesh.verts.values()) { len(p.x); len(p.y); len(p.z); }
    for (const k of group.mesh.allEdges().keys()) for (const v of parseEdgeKey(k)) add(v);
  }
  return (h >>> 0).toString(16).toUpperCase().padStart(8, '0');
}
