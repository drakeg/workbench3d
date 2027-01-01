import { Vector3 } from 'three';
import { TOL, closestParamOnLine, planeBasis, pointInPolygon2D, polygonArea, to2D } from './geom';
import { Face, FacePaint, Mesh, edgeKey, parseEdgeKey } from './mesh';

/**
 * Measured shaping of solids (WB-036): chamfer, fillet, taper and subdivide. Each works on a copy
 * and hands it over only when the result is sound, so a refused size leaves the mesh as it was.
 */

/** Why a shape can't be made, in words for the person using it. */
export class ShapeError extends Error {}
const refuse = (message: string): never => {
  throw new ShapeError(message);
};
const TOO_BIG = 'That size doesn’t fit on this shape. Try a smaller one.';
/** How far apart two computed corners may be and still count as one. */
const MEET = TOL / 2;

function onCopy<T>(mesh: Mesh, fn: (work: Mesh) => T): T {
  const work = mesh.clone();
  const result = fn(work);
  work.cleanup();
  mesh.verts = work.verts;
  mesh.faces = work.faces;
  mesh.lines = work.lines;
  mesh.nextId = work.nextId;
  return result;
}

const loopsOf = (f: Face): number[][] => [f.outer, ...f.holes];
const paintFrom = (f: Face): FacePaint => ({ color: f.color, material: f.material });

/** The next vertex after a and before b around the loop that has edge a-b, whichever way it runs. */
function neighbours(f: Face, v: number): [number, number] {
  for (const loop of loopsOf(f)) {
    const i = loop.indexOf(v);
    if (i >= 0) return [loop[(i - 1 + loop.length) % loop.length], loop[(i + 1) % loop.length]];
  }
  throw new ShapeError('That corner isn’t part of the face.');
}

/** Refuse a face whose outline crosses itself, has shrunk to nothing, or whose holes left it. */
function checkFace(mesh: Mesh, f: Face): void {
  if (polygonArea(mesh.loopPoints(f.outer)) < TOL * TOL) refuse(TOO_BIG);
  const { u, v, origin } = mesh.faceFrame(f);
  const loops = loopsOf(f).map((l) => to2D(mesh.loopPoints(l), origin, u, v));
  const segs = loops.flatMap((l, k) => l.map((a, i) => ({ a, b: l[(i + 1) % l.length], k, i, n: l.length })));
  const side = (a: { x: number; y: number }, b: { x: number; y: number }, p: { x: number; y: number }) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i];
      const t = segs[j];
      if (s.k === t.k && (t.i === s.i + 1 || (s.i === 0 && t.i === s.n - 1))) continue;
      if (Math.max(s.a.x, s.b.x) < Math.min(t.a.x, t.b.x) || Math.max(t.a.x, t.b.x) < Math.min(s.a.x, s.b.x)) continue;
      const eps = 1e-9;
      if (side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < -eps && side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < -eps) refuse(TOO_BIG);
    }
  for (const h of loops.slice(1)) if (!pointInPolygon2D(h[0], loops[0])) refuse(TOO_BIG);
}

// ---------------------------------------------------------------- chamfer and fillet

interface Side {
  face: Face;
  /** Into the face, square to the edge. */
  t: Vector3;
}
interface EdgeCut {
  key: string;
  a: number;
  b: number;
  /** Unit direction a → b, the way the first face runs along the edge. */
  e: Vector3;
  sides: [Side, Side];
  /** Cross-section from the first face to the second, relative to the edge. */
  profile: Vector3[];
  centre: Vector3;
  setback: number;
  endA: number[];
  endB: number[];
}

/** Points turning evenly from a to b about c. */
function sweep(c: Vector3, a: Vector3, b: Vector3, n: number): Vector3[] {
  const va = a.clone().sub(c);
  const vb = b.clone().sub(c);
  const angle = va.angleTo(vb);
  const axis = va.clone().cross(vb).normalize();
  return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? a.clone() : i === n ? b.clone() : va.clone().applyAxisAngle(axis, (angle * i) / n).add(c)));
}

/**
 * The run of edges a click on one of them means: straight on through any corners along it, and round
 * a curve drawn as short sides (each turning at most maxTurn degrees) on the same face.
 */
export function edgeRun(mesh: Mesh, key: string, maxTurn = 31): string[] {
  const uses = new Map<string, Face[]>();
  for (const f of mesh.faces.values()) for (const k of mesh.faceEdgeKeys(f)) uses.set(k, [...(uses.get(k) ?? []), f]);
  const run = new Set([key]);
  const limit = Math.cos((maxTurn * Math.PI) / 180);
  const follow = (from: string, at: number) => {
    let k = from;
    let v = at;
    for (;;) {
      const [x, y] = parseEdgeKey(k);
      const u = x === v ? y : x;
      const dir = mesh.v(v).clone().sub(mesh.v(u)).normalize();
      let best: { k: string; next: number; dot: number } | null = null;
      for (const f of uses.get(k) ?? [])
        for (const w of neighbours(f, v)) {
          if (w === u) continue;
          const dot = mesh.v(w).clone().sub(mesh.v(v)).normalize().dot(dir);
          const kk = edgeKey(v, w);
          if (dot >= limit - 1e-9 && uses.get(kk)?.length === 2 && !flat(mesh, uses.get(kk)!) && (!best || dot > best.dot)) best = { k: kk, next: w, dot };
        }
      if (!best || run.has(best.k)) return;
      run.add(best.k);
      k = best.k;
      v = best.next;
    }
  };
  const [a, b] = parseEdgeKey(key);
  if (uses.get(key)?.length === 2) {
    follow(key, a);
    follow(key, b);
  }
  return [...run];
}

const flat = (mesh: Mesh, [f, g]: Face[]): boolean => Math.abs(mesh.normal(f).dot(mesh.normal(g))) > 0.99985; // about 1°

/** Edges that can be chamfered or filleted: between exactly two faces that meet at an angle. */
export function cuttableEdges(mesh: Mesh, keys: Iterable<string>): string[] {
  return [...keys].filter((k) => {
    const faces = mesh.facesUsingEdge(k);
    return faces.length === 2 && !flat(mesh, faces);
  });
}

/** Cut a flat along edges, `setback` in from the edge on both faces. Returns the new faces. */
export function chamferEdges(mesh: Mesh, keys: Iterable<string>, setback: number): number[] {
  return cutEdges(mesh, keys, setback, 1, false);
}

/**
 * Round edges to a true radius, drawn as `segments` flat strips whose corners lie on the arc. Inside
 * corners are filled the same way. Returns the new faces.
 */
export function filletEdges(mesh: Mesh, keys: Iterable<string>, radius: number, segments = 6): number[] {
  if (!Number.isInteger(segments) || segments < 1 || segments > 48) refuse('Use between 1 and 48 segments.');
  return cutEdges(mesh, keys, radius, segments, true);
}

function cutEdges(mesh: Mesh, keys: Iterable<string>, size: number, n: number, round: boolean): number[] {
  if (!(size > TOL) || !Number.isFinite(size)) refuse('Enter a size greater than zero.');
  const all = new Set<string>();
  for (const k of keys) for (const x of edgeRun(mesh, k, 0.5)) all.add(x); // a straight edge is cut whole
  if (!all.size) refuse('Choose an edge between two faces.');

  return onCopy(mesh, (m) => {
    const cuts = [...all].map((k) => prepare(m, k, size, n, round));
    const at = new Map<number, EdgeCut[]>();
    for (const c of cuts) for (const v of [c.a, c.b]) at.set(v, [...(at.get(v) ?? []), c]);
    /** face id → old vertex → what takes its place in the outline. */
    const swap = new Map<number, Map<number, number[]>>();
    const put = (f: Face, v: number, ids: number[]) => {
      if (!swap.has(f.id)) swap.set(f.id, new Map());
      swap.get(f.id)!.set(v, ids);
    };
    const made: number[] = [];
    const setEnd = (c: EdgeCut, v: number, ids: number[]) => {
      if (c.a === v) c.endA = ids;
      else c.endB = ids;
    };

    for (const [v, here] of at) {
      const V = m.v(v);
      const faces = m.facesUsingVertex(v);
      if (faces.some((f) => m.faceVertexIds(f).filter((x) => x === v).length > 1)) refuse('Two outlines touch at a corner of that edge.');
      const sideIn = (c: EdgeCut, f: Face): Side | undefined => c.sides.find((s) => s.face === f);
      /** The other end of the edge two faces share at this corner. */
      const along = (f: Face, g: Face): Vector3 => {
        const w = neighbours(f, v).find((x) => neighbours(g, v).includes(x));
        return w === undefined ? refuse('That edge ends at a corner this tool can’t shape.') : m.v(w).clone().sub(V);
      };

      if (here.length === 1 && faces.length === 3) {
        // the cut runs out through the face at the end of the edge
        const [c] = here;
        const end = faces.find((f) => !sideIn(c, f))!;
        const nE = m.normal(end);
        const slope = c.e.dot(nE);
        if (Math.abs(slope) < 1e-3) refuse('That edge runs along the face at its end. Choose the whole edge.');
        const pts = c.profile.map((p) => V.clone().add(p).addScaledVector(c.e, -p.dot(nE) / slope));
        const [s0, s1] = c.sides;
        if (pts[0].clone().sub(V).dot(along(s0.face, end)) <= 0 || pts[n].clone().sub(V).dot(along(s1.face, end)) <= 0)
          refuse('That edge runs into a step, so the cut has nowhere to end. Choose the edges next to it as well.');
        const ids = pts.map((p) => m.newVertex(p));
        setEnd(c, v, ids);
        put(s0.face, v, [ids[0]]);
        put(s1.face, v, [ids[n]]);
        const before = neighbours(end, v)[0];
        put(end, v, neighbours(s0.face, v).includes(before) ? ids : [...ids].reverse());
      } else if (here.length === 2 && (faces.length === 2 || faces.length === 3)) {
        // two cuts meet in a mitre
        const [c1, c2] = here;
        const shared = c1.sides.map((s) => s.face).filter((f) => sideIn(c2, f));
        const F = shared[0] ?? refuse('Those edges don’t share a face.');
        const from = (c: EdgeCut) => (c.sides[0].face === F ? c.profile : [...c.profile].reverse());
        const other = (c: EdgeCut) => (c.sides[0].face === F ? c.sides[1].face : c.sides[0].face);
        const p1 = from(c1);
        const p2 = from(c2);
        const straight = c1.e.clone().cross(c2.e).length() < 1e-4;
        const pts = p1.map((p, k) => {
          const q1 = V.clone().add(p);
          const q2 = V.clone().add(p2[k]);
          if (!straight) {
            q1.addScaledVector(c1.e, closestParamOnLine(q1, c1.e, V.clone().add(p2[k]), c2.e));
            q2.addScaledVector(c2.e, closestParamOnLine(q2, c2.e, V.clone().add(p), c1.e));
          }
          if (q1.distanceTo(q2) > MEET) refuse('Those edges meet at different angles, so their cuts don’t line up. Shape them one at a time.');
          return q1.add(q2).multiplyScalar(0.5);
        });
        const A = other(c1);
        const B = other(c2);
        if (A !== B) {
          const d = along(A, B);
          const p = pts[n].clone().sub(V);
          if (p.dot(d) <= 0 || p.clone().cross(d.clone().normalize()).length() > MEET) refuse('Those edges meet at different angles, so their cuts don’t line up. Shape them one at a time.');
        }
        const ids = pts.map((p) => m.newVertex(p));
        for (const c of here) setEnd(c, v, c.sides[0].face === F ? ids : [...ids].reverse());
        put(F, v, [ids[0]]);
        put(A, v, [ids[n]]);
        put(B, v, [ids[n]]);
      } else if (here.length === 3 && faces.length === 3) {
        made.push(...corner(m, v, here, faces, size, n, round, setEnd, put, sideIn));
      } else refuse('More than three faces meet at a corner of that edge. This tool shapes corners of up to three faces.');
    }

    // strips along the edges
    for (const c of cuts) {
      for (let k = 0; k <= n; k++) if (m.v(c.endB[k]).clone().sub(m.v(c.endA[k])).dot(c.e) < TOL) refuse(TOO_BIG);
      for (let k = 0; k < n; k++) made.push(m.addFace([c.endB[k], c.endA[k], c.endA[k + 1], c.endB[k + 1]], [], paintFrom(c.sides[0].face)).id);
    }
    // trim the faces around them
    for (const [id, map] of swap) {
      const f = m.faces.get(id)!;
      const renew = (loop: number[]) => {
        const next = loop.map((x) => map.get(x) ?? [x]);
        loop.forEach((a, i) => {
          const j = (i + 1) % loop.length;
          const was = m.v(loop[j]).clone().sub(m.v(a)).normalize();
          const now = m.v(next[j][0]).clone().sub(m.v(next[i][next[i].length - 1]));
          if (now.dot(was) < TOL) refuse(TOO_BIG);
        });
        return next.flat();
      };
      const outer = renew(f.outer);
      const holes = f.holes.map(renew);
      f.outer = outer;
      f.holes = holes;
    }
    for (const id of swap.keys()) checkFace(m, m.faces.get(id)!);
    return made;
  });
}

function prepare(m: Mesh, key: string, size: number, n: number, round: boolean): EdgeCut {
  const faces = m.facesUsingEdge(key);
  if (faces.length !== 2) refuse('Choose edges between exactly two faces.');
  let [a, b] = parseEdgeKey(key);
  const runs = (f: Face, x: number, y: number) => loopsOf(f).some((l) => l.some((p, i) => p === x && l[(i + 1) % l.length] === y));
  if (!runs(faces[0], a, b)) [a, b] = [b, a];
  const e = m.v(b).clone().sub(m.v(a)).normalize();
  const sides = faces.map((face) => ({ face, t: m.normal(face).cross(runs(face, a, b) ? e : e.clone().negate()).normalize() })) as [Side, Side];
  const angle = sides[0].t.angleTo(sides[1].t);
  if (angle > Math.PI - 0.017 || angle < 0.017) refuse('Those two faces are flat with each other, so there is no edge to shape.');
  const setback = round ? size / Math.tan(angle / 2) : size;
  const p0 = sides[0].t.clone().multiplyScalar(setback);
  const p1 = sides[1].t.clone().multiplyScalar(setback);
  const centre = sides[0].t.clone().add(sides[1].t).normalize().multiplyScalar(round ? size / Math.sin(angle / 2) : 0);
  return { key, a, b, e, sides, profile: round ? sweep(centre, p0, p1, n) : [p0, p1], centre, setback, endA: [], endB: [] };
}

/** Three cuts meeting at a corner: a triangle for chamfers, a piece of a ball for fillets. */
function corner(
  m: Mesh, v: number, here: EdgeCut[], faces: Face[], size: number, n: number, round: boolean,
  setEnd: (c: EdgeCut, v: number, ids: number[]) => void, put: (f: Face, v: number, ids: number[]) => void, sideIn: (c: EdgeCut, f: Face) => Side | undefined,
): number[] {
  const V = m.v(v);
  const mixed = 'An inside corner and outside corners meet there. Shape those edges one at a time.';
  const away = (c: EdgeCut) => (c.a === v ? c.e.clone() : c.e.clone().negate());
  const tips = faces.map((f) => {
    const [c, d] = here.filter((x) => sideIn(x, f));
    if (!c || !d) return refuse(mixed);
    const tc = sideIn(c, f)!.t;
    if (tc.dot(away(d)) <= 1e-6) refuse(mixed);
    const q = V.clone().addScaledVector(tc, c.setback);
    return q.addScaledVector(c.e, closestParamOnLine(q, c.e, V.clone().addScaledVector(sideIn(d, f)!.t, d.setback), d.e));
  });
  let centre = V.clone();
  if (round) {
    const c = here[0];
    const i = faces.indexOf(c.sides[0].face);
    centre = V.clone().add(c.centre).addScaledVector(c.e, tips[i].clone().sub(V).dot(c.e));
    if (tips.some((p) => Math.abs(p.distanceTo(centre) - size) > MEET)) refuse(mixed);
  }
  // rows from the first tip to the side between the other two; every side then matches its strip
  const sideA = round ? sweep(centre, tips[0], tips[1], n) : [tips[0], tips[1]];
  const sideB = round ? sweep(centre, tips[0], tips[2], n) : [tips[0], tips[2]];
  const rows = sideA.map((p, i) => (i === 0 ? [p] : i === 1 && n === 1 ? [p, sideB[1]] : sweep(centre, p, sideB[i], i))).map((r) => r.map((p) => m.newVertex(p)));
  const edges: Record<string, number[]> = { '01': rows.map((r) => r[0]), '02': rows.map((r) => r[r.length - 1]), '12': rows[n] };
  for (const c of here) {
    const i = faces.indexOf(c.sides[0].face);
    const j = faces.indexOf(c.sides[1].face);
    setEnd(c, v, i < j ? edges[`${i}${j}`] : [...edges[`${j}${i}`]].reverse());
  }
  faces.forEach((f, i) => put(f, v, [i === 0 ? rows[0][0] : i === 1 ? rows[n][0] : rows[n][n]]));
  // a strip runs first face → second at its start, so the corner runs the other way there
  const c = here[0];
  const i = faces.indexOf(c.sides[0].face);
  const j = faces.indexOf(c.sides[1].face);
  const forward = (j - i + 3) % 3 === 1; // first → second in the order 0, 1, 2
  const flip = (c.a === v) === forward;
  const out: number[] = [];
  const tri = (x: number, y: number, z: number) => out.push(m.addFace(flip ? [z, y, x] : [x, y, z], [], paintFrom(faces[0])).id);
  for (let r = 0; r < n; r++)
    for (let k = 0; k <= r; k++) {
      tri(rows[r][k], rows[r + 1][k], rows[r + 1][k + 1]);
      if (k < r) tri(rows[r][k], rows[r + 1][k + 1], rows[r][k + 1]);
    }
  return out;
}

// ---------------------------------------------------------------- taper

export interface TaperOptions {
  /** Edges of the end face whose sides taper; all of them when left out. */
  edges?: Iterable<string>;
  /** How far back from the end the taper starts; the whole side when left out. */
  length?: number;
}

/**
 * Make a solid narrower towards one end: every side of the end face moves in by `amount` (negative:
 * out), measured square to that side, and the faces next to it lean to follow.
 */
export function taperFace(mesh: Mesh, faceId: number, amount: number, opts: TaperOptions = {}): void {
  if (!mesh.faces.has(faceId)) refuse('Choose the face at the end that gets narrower.');
  if (!Number.isFinite(amount) || Math.abs(amount) < TOL) refuse('Enter how far each side moves in.');
  const only = opts.edges ? new Set(opts.edges) : null;
  onCopy(mesh, (m) => {
    const face = m.faces.get(faceId)!;
    const n = m.normal(face);
    const loop = [...face.outer];
    const N = loop.length;
    if (!loop.every((v) => m.facesUsingVertex(v).length >= 2)) refuse('Taper needs a solid: this face has no sides to lean.');
    if (opts.length !== undefined) startAt(m, face, opts.length);
    const pts = m.loopPoints(loop);
    const moves = loop.map((v, i) => !only || only.has(edgeKey(v, loop[(i + 1) % N])));
    if (!moves.some(Boolean)) refuse('Those edges aren’t part of the face.');
    const dirs = pts.map((p, i) => pts[(i + 1) % N].clone().sub(p).normalize());
    const lines = pts.map((p, i) => p.clone().addScaledVector(n.clone().cross(dirs[i]), moves[i] ? amount : 0));
    const next = pts.map((_, i) => {
      const h = (i - 1 + N) % N;
      if (dirs[h].clone().cross(dirs[i]).length() < 1e-6) {
        if (moves[h] !== moves[i]) refuse('Choose the whole straight side, not part of it.');
        return lines[i].clone();
      }
      return lines[i].clone().addScaledVector(dirs[i], closestParamOnLine(lines[i], dirs[i], lines[h], dirs[h]));
    });
    next.forEach((p, i) => {
      if (next[(i + 1) % N].clone().sub(p).dot(dirs[i]) < TOL) refuse(TOO_BIG);
    });
    const touched = [...m.faces.values()].filter((f) => m.faceVertexIds(f).some((v) => loop.includes(v)));
    const before = touched.map((f) => m.normal(f));
    loop.forEach((v, i) => m.v(v).copy(next[i]));
    touched.forEach((f, i) => {
      if (!m.isCoplanar(f, f.outer.concat(...f.holes).map((v) => m.v(v)))) refuse('A side next to this face would have to bend. Taper works where the sides are flat all the way.');
      if (m.normal(f).dot(before[i]) <= 0) refuse(TOO_BIG);
      checkFace(m, f);
    });
  });
}

/** Cut the sides all round, `length` back from the end face, so a taper can start there. */
function startAt(m: Mesh, face: Face, length: number): void {
  if (!(length > TOL)) refuse('Enter a taper length greater than zero.');
  const n = m.normal(face);
  const ring = [...face.outer];
  const down = ring.map((v) => {
    const others = m.facesUsingVertex(v).filter((f) => f !== face);
    const w = others.length === 2 ? neighbours(others[0], v).find((x) => neighbours(others[1], v).includes(x)) : undefined;
    if (w === undefined) return refuse('A taper length needs plain sides, with one edge down from each corner. Leave the length at 0.');
    const d = m.v(w).clone().sub(m.v(v));
    if (d.dot(n) > -(d.length() - TOL)) refuse('A taper length needs sides square to the end. Leave the length at 0.');
    return { v, w, d };
  });
  const depths = down.map(({ d }) => d.length());
  if (length > Math.min(...depths) + TOL) refuse('The taper length is longer than the sides.');
  if (Math.max(...depths) - length < TOL) return;
  if (Math.min(...depths) - length < TOL) refuse('Some sides are shorter than others. Use a shorter taper length.');
  const cut = down.map(({ v, w, d }) => {
    const id = m.newVertex(m.v(v).clone().addScaledVector(d.normalize(), length));
    m.splitEdge(v, w, id);
    return id;
  });
  cut.forEach((a, i) => {
    const b = cut[(i + 1) % cut.length];
    m.addLine(a, b);
    if (m.lines.has(edgeKey(a, b))) refuse('Something in a side is in the way of the start of the taper. Use a different taper length.');
  });
}

// ---------------------------------------------------------------- subdivide

export const MAX_DIVISIONS = 200;
const divisions = (n: number, what: string) => {
  if (!Number.isInteger(n) || n < 1 || n > MAX_DIVISIONS) refuse(`${what}: enter a whole number from 1 to ${MAX_DIVISIONS}.`);
};

/** Put evenly spaced points on an edge, in every face that uses it. Returns the pieces. */
export function divideEdge(mesh: Mesh, key: string, parts: number): string[] {
  divisions(parts, 'Parts');
  if (!mesh.edgeUsed(key)) refuse('Choose an edge to divide.');
  const [a, b] = parseEdgeKey(key);
  const A = mesh.v(a).clone();
  const B = mesh.v(b).clone();
  if (A.distanceTo(B) / parts < TOL * 2) refuse('Those pieces would be too short.');
  const out: string[] = [];
  let last = a;
  for (let i = 1; i < parts; i++) {
    const v = mesh.newVertex(A.clone().lerp(B, i / parts));
    mesh.splitEdge(last, b, v);
    out.push(edgeKey(last, v));
    last = v;
  }
  return [...out, edgeKey(last, b)];
}

/**
 * Split a four-sided face into a grid, `across` × `up`. "Across" follows the face's most level side.
 * Neighbouring faces get the same points on the edges they share, so a solid stays closed.
 */
export function subdivideFace(mesh: Mesh, faceId: number, across: number, up: number): number[] {
  divisions(across, 'Across');
  divisions(up, 'Up');
  if (across * up > 2500) refuse('That is more than 2,500 faces. Use fewer.');
  return onCopy(mesh, (m) => {
    const f = m.faces.get(faceId) ?? refuse('Choose a face to subdivide.');
    const N = f.outer.length;
    const turns = f.outer.filter((v, i) => {
      const p = m.v(f.outer[(i - 1 + N) % N]);
      const q = m.v(f.outer[(i + 1) % N]);
      return m.v(v).clone().sub(p).normalize().cross(q.clone().sub(m.v(v)).normalize()).length() > 1e-6;
    });
    if (turns.length !== 4 || f.holes.length) refuse('Subdivide works on faces with four sides and no holes.');
    const c = turns.map((v) => m.v(v).clone());
    const n = m.normal(f);
    for (let i = 0; i < 4; i++) {
      if (c[(i + 1) % 4].clone().sub(c[i]).cross(c[(i + 2) % 4].clone().sub(c[(i + 1) % 4])).dot(n) <= 0) refuse('Subdivide works on faces whose corners all point out.');
    }
    // start so that side 0-1 is the one most like the face's own level direction
    const { u } = planeBasis(n);
    const level = (i: number) => Math.abs(c[(i + 1) % 4].clone().sub(c[i]).normalize().dot(u));
    const s = level(1) > level(0) + 1e-6 ? 1 : 0;
    const [p0, p1, p2, p3] = [0, 1, 2, 3].map((i) => c[(i + s) % 4]);
    const grid: number[][] = [];
    for (let j = 0; j <= up; j++) {
      const row: number[] = [];
      for (let i = 0; i <= across; i++) {
        const p = p0.clone().lerp(p1, i / across).lerp(p3.clone().lerp(p2, i / across), j / up);
        const rim = i === 0 || j === 0 || i === across || j === up;
        row.push(rim ? m.vertexAt(p) : m.newVertex(p));
      }
      grid.push(row);
    }
    // corners someone else already put on the rim stay in the outline of the cell they touch
    const rim = m.faces.get(faceId)!.outer;
    const between = (a: number, b: number): number[] => {
      const i = rim.indexOf(a);
      const j = rim.indexOf(b);
      const run: number[] = [];
      for (let k = i; k !== j; k = (k + 1) % rim.length) run.push(rim[k]);
      return run;
    };
    const cells: number[][] = [];
    for (let j = 0; j < up; j++)
      for (let i = 0; i < across; i++) {
        const [a, b, d, e] = [grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]];
        cells.push([
          ...(j === 0 ? between(a, b) : [a]),
          ...(i === across - 1 ? between(b, d) : [b]),
          ...(j === up - 1 ? between(d, e) : [d]),
          ...(i === 0 ? between(e, a) : [e]),
        ]);
      }
    m.faces.delete(faceId);
    return cells.map((loop) => m.addFace(loop, [], f).id);
  });
}
