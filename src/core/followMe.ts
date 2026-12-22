import { Vector3 } from 'three';
import { TOL, closestPointOnSegment } from './geom';
import { Face, Mesh, edgeKey, parseEdgeKey } from './mesh';

/** An ordered, unbranched run of points. A closed path does not repeat its first point. */
export interface SweepPath {
  points: Vector3[];
  closed: boolean;
}

/** A Follow Me request that can't produce clean geometry; the message is shown to the user. */
export class FollowMeError extends Error {}

type Graph = Map<number, number[]>;

function graphOf(keys: Iterable<string>): Graph {
  const g: Graph = new Map();
  for (const k of new Set(keys)) {
    const [a, b] = parseEdgeKey(k);
    (g.get(a) ?? g.set(a, []).get(a)!).push(b);
    (g.get(b) ?? g.set(b, []).get(b)!).push(a);
  }
  return g;
}

/** Put a set of edges in order. Throws if they branch or don't join up. */
export function pathFromEdges(mesh: Mesh, keys: Iterable<string>): SweepPath {
  const g = graphOf(keys);
  if (!g.size) throw new FollowMeError('Pick a path made of at least one edge.');
  const ends: number[] = [];
  for (const [id, nb] of g) {
    if (nb.length > 2) throw new FollowMeError('The path branches. Select a single run of edges.');
    if (nb.length === 1) ends.push(id);
  }
  const closed = ends.length === 0;
  const start = closed ? g.keys().next().value! : ends[0];
  const ids = [start];
  for (let prev = -1, cur = start; ; ) {
    const next = g.get(cur)!.find((x) => x !== prev);
    if (next === undefined || next === start) break;
    ids.push(next);
    prev = cur;
    cur = next;
  }
  if (ids.length !== g.size) throw new FollowMeError('The path edges are not all connected.');
  return { points: ids.map((id) => mesh.v(id).clone()), closed };
}

/** The outline of a face as a closed path. */
export function pathFromFace(mesh: Mesh, face: Face): SweepPath {
  return { points: mesh.loopPoints(face.outer).map((p) => p.clone()), closed: true };
}

/**
 * The path meant by pointing at one edge: the whole run if it doesn't branch, otherwise the
 * shortest way along edges from the profile to (and including) that edge. The profile's own
 * edges are never part of a path.
 */
export function pathToEdge(mesh: Mesh, profile: Face, key: string): string[] {
  const own = new Set(mesh.faceEdgeKeys(profile));
  if (own.has(key)) return [];
  const g = graphOf([...mesh.allEdges().keys()].filter((k) => !own.has(k)));
  const [ea, eb] = parseEdgeKey(key);
  if (!g.has(ea) || !g.has(eb)) return [];
  const seen = new Set([ea]);
  const queue = [ea];
  let branched = false;
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const nb = g.get(id)!;
    if (nb.length > 2) branched = true;
    for (const x of nb) if (!seen.has(x)) { seen.add(x); queue.push(x); }
  }
  if (!branched) {
    const run = new Set<string>();
    for (const id of seen) for (const x of g.get(id)!) run.add(edgeKey(id, x));
    return [...run];
  }
  const outline = mesh.loopPoints(profile.outer);
  const distToProfile = (p: Vector3) =>
    Math.min(...outline.map((a, i) => closestPointOnSegment(p, a, outline[(i + 1) % outline.length]).point.distanceTo(p)));
  let start = ea;
  let best = Infinity;
  for (const id of seen) {
    const d = distToProfile(mesh.v(id));
    if (d < best - TOL) [best, start] = [d, id];
  }
  // Dijkstra; paths are short and models small enough that a linear scan is fine
  const dist = new Map([[start, 0]]);
  const prev = new Map<number, number>();
  const open = new Set([start]);
  while (open.size) {
    let u = -1;
    for (const id of open) if (u < 0 || dist.get(id)! < dist.get(u)!) u = id;
    open.delete(u);
    for (const w of g.get(u)!) {
      const d = dist.get(u)! + mesh.v(u).distanceTo(mesh.v(w));
      if (d < (dist.get(w) ?? Infinity) - 1e-9) {
        dist.set(w, d);
        prev.set(w, u);
        open.add(w);
      }
    }
  }
  const near = dist.get(ea)! <= dist.get(eb)! ? ea : eb;
  const out = new Set([key]);
  for (let id = near; prev.has(id); id = prev.get(id)!) out.add(edgeKey(id, prev.get(id)!));
  return [...out];
}

export function pathLength(path: SweepPath): number {
  let d = 0;
  for (let i = 0; i < path.points.length - (path.closed ? 0 : 1); i++) d += path.points[i].distanceTo(path.points[(i + 1) % path.points.length]);
  return d;
}

/** Drop repeated points and points in the middle of straight runs. */
function simplify(path: SweepPath): SweepPath {
  const pts = path.points.filter((p, i, all) => (i === 0 && !path.closed) || p.distanceTo(all[(i - 1 + all.length) % all.length]) > TOL);
  for (let i = 0; i < pts.length && pts.length > 2; ) {
    if (!path.closed && (i === 0 || i === pts.length - 1)) {
      i++;
      continue;
    }
    const a = pts[(i - 1 + pts.length) % pts.length];
    const b = pts[(i + 1) % pts.length];
    const d1 = pts[i].clone().sub(a).normalize();
    const d2 = b.clone().sub(pts[i]).normalize();
    if (d1.dot(d2) > 0 && d1.cross(d2).length() < 1e-6) pts.splice(i, 1);
    else i++;
  }
  return { points: pts, closed: path.closed };
}

/**
 * Sweep a profile face along a path, with mitred corners, into a new closed mesh in the same
 * coordinates. Open paths get end caps; closed paths join up on themselves. The profile
 * may sit anywhere along the path: it slides along the path's direction to reach the ends.
 * Points on the axis of a round path collapse to one, so this also turns (lathes) shapes.
 */
export function sweep(mesh: Mesh, profile: Face, input: SweepPath): Mesh {
  const path = simplify(input);
  const P = path.points;
  const n = mesh.normal(profile);
  const loops = [profile.outer, ...profile.holes].map((l) => l.length);
  const pts = mesh.loopPoints(mesh.faceVertexIds(profile));
  const origin = pts[0];
  const segN = path.closed ? P.length : P.length - 1;
  if (segN < 1 || (path.closed && P.length < 3)) throw new FollowMeError('The path is too short.');
  const dirs = Array.from({ length: segN }, (_, i) => P[(i + 1) % P.length].clone().sub(P[i]).normalize());

  // Which segment does the profile sit on? It has to face along it; prefer one crossing the profile's plane nearby.
  const centre = pts.reduce((s, p) => s.add(p), new Vector3()).divideScalar(pts.length);
  let base = -1;
  let best = Infinity;
  for (let i = 0; i < segN; i++) {
    const align = Math.abs(dirs[i].dot(n));
    if (align < 0.4) continue;
    const a = P[i];
    const b = P[(i + 1) % P.length];
    const da = a.clone().sub(origin).dot(n);
    const db = b.clone().sub(origin).dot(n);
    const planeDist = da * db <= 0 ? 0 : Math.min(Math.abs(da), Math.abs(db));
    const near = closestPointOnSegment(centre, a, b).point.distanceTo(centre);
    const score = planeDist + 1e-3 * near + 1e-2 * (1 - align);
    if (score < best) [best, base] = [score, i];
  }
  if (base < 0) throw new FollowMeError('The profile must face along the path. Draw it square to one of the path edges.');

  /** Slide points along direction d until they reach the plane (q, m). */
  const slide = (ring: Vector3[], d: Vector3, q: Vector3, m: Vector3) =>
    ring.map((p) => p.clone().addScaledVector(d, q.clone().sub(p).dot(m) / d.dot(m)));
  /** Cutting plane at path point i: the mitre between its segments, or square (or the profile's own plane) at an end. */
  const planeAt = (i: number): Vector3 => {
    if (!path.closed && (i === 0 || i === P.length - 1)) {
      const seg = i === 0 ? 0 : segN - 1;
      return seg === base && Math.abs(P[i].clone().sub(origin).dot(n)) < TOL * 10 ? n : dirs[seg];
    }
    const before = dirs[(i - 1 + segN) % segN];
    const after = dirs[i % segN];
    if (before.dot(after) < -0.98) throw new FollowMeError('The path doubles back on itself too sharply.');
    return before.clone().add(after).normalize();
  };

  const rings: Vector3[][] = new Array(P.length);
  rings[base] = slide(pts, dirs[base], P[base], planeAt(base));
  if (path.closed) {
    let ring = rings[base];
    for (let k = 1; k <= P.length; k++) {
      const i = (base + k) % P.length;
      ring = slide(ring, dirs[(base + k - 1) % segN], P[i], planeAt(i));
      if (k < P.length) rings[i] = ring;
      else if (ring.some((p, j) => p.distanceTo(rings[base][j]) > TOL * 5)) throw new FollowMeError('This closed path twists, so its ends would not meet. Use a flat closed path.');
    }
  } else {
    for (let i = base + 1; i < P.length; i++) rings[i] = slide(rings[i - 1], dirs[i - 1], P[i], planeAt(i));
    for (let i = base - 1; i >= 0; i--) rings[i] = slide(rings[i + 1], dirs[i], P[i], planeAt(i));
  }
  for (let i = 0; i < segN; i++) {
    const next = rings[(i + 1) % P.length];
    if (rings[i].some((p, j) => next[j].clone().sub(p).dot(dirs[i]) < -TOL)) {
      throw new FollowMeError('The path bends too tightly for this profile. Use a smaller profile or a wider bend.');
    }
  }

  const out = new Mesh();
  const ids: number[][] = [];
  rings.forEach((ring, i) => {
    ids.push(ring.map((p, j) => {
      // points on the axis of a turned shape stay put from ring to ring
      if (i > 0 && p.distanceTo(rings[i - 1][j]) < TOL) return ids[i - 1][j];
      if (path.closed && i === P.length - 1 && p.distanceTo(rings[0][j]) < TOL) return ids[0][j];
      return out.newVertex(p);
    }));
  });
  const add = (outer: number[], holes: number[][] = []) => {
    const loop = outer.filter((v, k) => v !== outer[(k + 1) % outer.length]);
    if (new Set(loop).size >= 3) out.addFace(loop, holes, profile.color);
  };
  const split = (ring: number[]) => {
    let at = 0;
    return loops.map((len) => ring.slice(at, (at += len)));
  };
  for (let i = 0; i < segN; i++) {
    const A = split(ids[i]);
    const B = split(ids[(i + 1) % P.length]);
    A.forEach((a, l) => a.forEach((v, j) => {
      const k = (j + 1) % a.length;
      add([v, a[k], B[l][k], B[l][j]]);
    }));
  }
  if (!path.closed) {
    const [so, ...sh] = split(ids[0]);
    const [eo, ...eh] = split(ids[P.length - 1]);
    add([...so].reverse(), sh);
    add(eo, eh);
  }
  if (signedVolume(out) < 0) for (const f of out.faces.values()) out.reverseFace(f);
  return out;
}

/** Volume enclosed by a mesh; positive when its faces point outward. */
export function signedVolume(mesh: Mesh): number {
  let v = 0;
  for (const f of mesh.faces.values()) for (const [a, b, c] of mesh.triangulateFace(f)) v += mesh.v(a).dot(mesh.v(b).clone().cross(mesh.v(c))) / 6;
  return v;
}

/** True when nothing but the profile itself uses its edges, i.e. it isn't a side of a solid. */
export function isLoneFace(mesh: Mesh, face: Face): boolean {
  return mesh.faceEdgeKeys(face).every((k) => mesh.facesUsingEdge(k).length === 1);
}
