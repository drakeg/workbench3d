import { Vector2, Vector3 } from 'three';
import type { Group } from './document';
import { newellNormal, planeBasis, pointInPolygon2D, distPointSegment2D, TOL } from './geom';
import type { Face, Mesh } from './mesh';
import { type MachiningOp, machiningIsCurrent, readMachining } from './joinery';

/**
 * Flat cutting profiles for CNC routers and laser cutters. Each part is reduced to its largest
 * flat side, seen square-on, with every line sorted by what a machine should do with it:
 *
 *  - CUT_OUTER / CUT_INNER: the outline, and openings that go right through.
 *  - POCKET_<depth>: recesses with a flat floor (islands in the recess are on the same layer).
 *  - MARK: lines drawn on the surface, and anything that isn't safe to cut through.
 *  - DRILL and CENTER (optional): recorded holes as circles with their diameter and depth, and their centre lines.
 *
 * Everything here is in inches; the writers in exportProfile.ts convert.
 */
export interface ProfilePath {
  layer: 'CUT_OUTER' | 'CUT_INNER' | 'POCKET' | 'MARK' | 'DRILL' | 'CENTER';
  /** Pocket or hole depth below the exported side. */
  depth?: number;
  closed: boolean;
  points: Vector2[];
  /** An exact circle; `points` is then its centre. */
  circle?: { c: Vector2; r: number };
}

/** One hole of a part, measured from the lower left corner of its profile. */
export interface ProfileHole { x: number; y: number; diameter: number; depth: number; note: string }

export interface ProfileItem {
  name: string;
  paths: ProfilePath[];
  /** Size of the part square to the profile. 0 for a flat face. */
  thickness: number;
  /** The part it was made from. */
  id?: number;
  material?: string;
  holes?: ProfileHole[];
  /** Drilling that isn't on the exported side, or whose place isn't known. */
  elsewhere?: MachiningOp[];
}

export interface ProfileSet {
  items: ProfileItem[];
  warnings: string[];
}

export interface ProfileSource {
  /** Whole parts, including the groups inside them. */
  groups?: Group[];
  /** Particular faces of one group; faces in the same plane keep their positions. */
  faces?: { group: Group; ids: Iterable<number> };
}

export interface ProfileOptions {
  isTagVisible?: (tag: string) => boolean;
  partName?: (g: Group) => string;
  /** Export the side with the most drilling, with holes and centre lines. */
  drilling?: boolean;
  /** Warn about parts whose outline is smaller than the part. */
  verify?: boolean;
}

/** Coplanar faces joined along shared edges. Loops keep the material on their left, seen from outside. */
interface Region {
  outers: number[][];
  inners: number[][];
  marks: [number, number][];
  normal: Vector3;
  origin: Vector3;
  area: number;
  /** A face to take the drawing direction from. */
  face: Face;
}

/** A group's mesh in world space, with loops turned so normals point outwards even when mirrored. */
interface Body {
  group: Group;
  verts: Map<number, Vector3>;
  loops: Map<number, number[][]>;
  normals: Map<number, Vector3>;
  edgeFaces: Map<string, number[]>;
}

const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

export function collectProfiles(source: ProfileSource, opts: ProfileOptions = {}): ProfileSet {
  const visible = opts.isTagVisible ?? (() => true);
  const nameOf = opts.partName ?? ((g: Group) => g.name);
  const items: ProfileItem[] = [];
  const warnings = new Set<string>();

  if (source.faces) {
    const { group } = source.faces;
    const ids = [...source.faces.ids].filter((id) => group.mesh.faces.has(id));
    if (ids.length) {
      const body = makeBody(group);
      const picked = regionsOf(body, ids);
      // faces in one plane stay where they are relative to each other
      const sheets: Region[][] = [];
      for (const r of picked) {
        const same = sheets.find(([s]) => s.normal.dot(r.normal) > 1 - 1e-6 && Math.abs(r.origin.clone().sub(s.origin).dot(s.normal)) < TOL * 2);
        if (same) same.push(r);
        else sheets.push([r]);
      }
      const name = group.parent ? nameOf(group) : 'Face';
      const lumps = lumpsOf(body);
      sheets.forEach((regions, i) => {
        const paths: ProfilePath[] = [];
        const f = frame(body, regions[0]);
        for (const r of regions) {
          const lump = lumps.find((l) => l.has(r.face.id))!;
          paths.push(...describe(body, r, regionsOf(body, lump), f, warnings));
        }
        items.push({ name: sheets.length > 1 ? `${name} ${i + 1}` : name, paths, thickness: 0 });
      });
    }
  }

  const seen = new Set<number>();
  const visit = (g: Group) => {
    if (seen.has(g.id) || g.hidden || (g.tag && !visible(g.tag))) return;
    seen.add(g.id);
    if (g.mesh.faces.size) {
      const body = makeBody(g);
      const lumps = lumpsOf(body);
      const name = g.parent ? nameOf(g) : 'Part';
      lumps.forEach((faces, i) => {
        const all = regionsOf(body, faces);
        if (!all.length) return;
        const drills = opts.drilling && lumps.length === 1 ? drillingOf(g, nameOf(g), warnings) : null;
        const outline = pickSide(all);
        const worked = drills && machinedSide(body, all, outline, drills.holes);
        const best = worked ?? outline;
        const f = frame(body, best);
        let lo = Infinity;
        let hi = -Infinity;
        for (const id of vertsOf(body, faces)) {
          const d = body.verts.get(id)!.dot(best.normal);
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
        }
        const paths = worked ? describeMachined(body, worked, outline, all, f, warnings) : describe(body, best, all, f, warnings);
        const item: ProfileItem = { name: lumps.length > 1 ? `${name} ${i + 1}` : name, paths, thickness: hi - lo, ...(g.parent ? { id: g.id } : {}), ...(typeof g.attributes.material === 'string' ? { material: g.attributes.material } : {}) };
        const flat = (p: Vector3) => { const d = p.clone().sub(f.origin); return new Vector2(d.dot(f.u), d.dot(f.v)); };
        if (opts.verify) checkSize(item, [...vertsOf(body, faces)].map((id) => flat(body.verts.get(id)!)), warnings);
        if (drills) addHoles(item, drills, f, flat, warnings);
        items.push(item);
      });
    }
    for (const c of g.children) visit(c);
  };
  for (const g of source.groups ?? []) if (isShown(g, visible)) visit(g);

  if (!items.length) throw new Error('There are no visible faces to export');
  return { items, warnings: [...warnings] };
}

function isShown(g: Group, visible: (tag: string) => boolean): boolean {
  for (let p: Group | null = g; p; p = p.parent) if (p.hidden || (p.tag && !visible(p.tag))) return false;
  return true;
}

function makeBody(group: Group): Body {
  const m = group.worldMatrix();
  const mirrored = m.determinant() < 0;
  const mesh: Mesh = group.mesh;
  const verts = new Map<number, Vector3>();
  for (const [id, p] of mesh.verts) {
    const q = p.clone().applyMatrix4(m);
    if (![q.x, q.y, q.z].every(Number.isFinite)) throw new Error('Cannot export a model with non-finite coordinates');
    verts.set(id, q);
  }
  const loops = new Map<number, number[][]>();
  const normals = new Map<number, Vector3>();
  const edgeFaces = new Map<string, number[]>();
  for (const f of mesh.faces.values()) {
    const ls = [f.outer, ...f.holes].map((l) => (mirrored ? [...l].reverse() : l));
    const n = newellNormal(ls[0].map((v) => verts.get(v)!));
    if (n.length() < 1e-10) continue; // a sliver has no direction
    loops.set(f.id, ls);
    normals.set(f.id, n.normalize());
    for (const l of ls)
      l.forEach((a, i) => {
        const k = key(a, l[(i + 1) % l.length]);
        const list = edgeFaces.get(k);
        if (list) list.push(f.id);
        else edgeFaces.set(k, [f.id]);
      });
  }
  return { group, verts, loops, normals, edgeFaces };
}

function vertsOf(body: Body, faces: Iterable<number>): Set<number> {
  const out = new Set<number>();
  for (const f of faces) for (const l of body.loops.get(f) ?? []) for (const v of l) out.add(v);
  return out;
}

function flood(body: Body, start: number, allowed: Set<number>, joins: (from: number, to: number) => boolean): number[] {
  const out = [start];
  allowed.delete(start);
  for (let i = 0; i < out.length; i++)
    for (const l of body.loops.get(out[i])!)
      l.forEach((a, j) => {
        for (const n of body.edgeFaces.get(key(a, l[(j + 1) % l.length]))!)
          if (allowed.has(n) && joins(out[i], n)) {
            allowed.delete(n);
            out.push(n);
          }
      });
  return out;
}

/** Separate solids that happen to share a group. */
function lumpsOf(body: Body): Set<number>[] {
  const left = new Set(body.loops.keys());
  const out: Set<number>[] = [];
  for (const id of body.loops.keys()) if (left.has(id)) out.push(new Set(flood(body, id, left, () => true)));
  return out;
}

function regionsOf(body: Body, faces: Iterable<number>): Region[] {
  const left = new Set([...faces].filter((f) => body.loops.has(f)));
  const out: Region[] = [];
  for (const id of [...left]) {
    if (!left.has(id)) continue;
    const n = body.normals.get(id)!;
    const origin = body.verts.get(body.loops.get(id)![0][0])!;
    const ids = flood(body, id, left, (_, to) =>
      Math.abs(body.normals.get(to)!.dot(n)) > 1 - 1e-6 && body.loops.get(to)![0].every((v) => Math.abs(body.verts.get(v)!.clone().sub(origin).dot(n)) < TOL * 2),
    );
    out.push(dissolve(body, ids, n, origin));
  }
  return out;
}

/** The boundary of a set of coplanar faces, plus the lines drawn across it. */
function dissolve(body: Body, ids: number[], normal: Vector3, origin: Vector3): Region {
  const uses = new Map<string, { a: number; b: number; faces: number[] }>();
  for (const id of ids) {
    const flip = body.normals.get(id)!.dot(normal) < 0;
    for (const l0 of body.loops.get(id)!) {
      const l = flip ? [...l0].reverse() : l0;
      l.forEach((a, i) => {
        const b = l[(i + 1) % l.length];
        const u = uses.get(key(a, b));
        if (u) u.faces.push(id);
        else uses.set(key(a, b), { a, b, faces: [id] });
      });
    }
  }
  const next = new Map<number, number[]>();
  const marks: [number, number][] = [];
  const isTriangle = (id: number) => body.loops.get(id)!.length === 1 && body.loops.get(id)![0].length === 3;
  for (const u of uses.values()) {
    if (u.faces.length === 1) next.set(u.a, [...(next.get(u.a) ?? []), u.b]);
    // edges between triangles come from imported meshes, not from someone's pencil
    else if (u.faces[0] !== u.faces[1] && !u.faces.every(isTriangle)) marks.push([u.a, u.b]);
  }
  const { u, v } = planeBasis(normal);
  const p2 = (id: number) => new Vector2(body.verts.get(id)!.dot(u), body.verts.get(id)!.dot(v));
  const outers: number[][] = [];
  const inners: number[][] = [];
  for (const start of next.keys()) {
    while (next.get(start)?.length) {
      const loop = [start];
      let prev = start;
      let cur = next.get(start)!.pop()!;
      while (cur !== start) {
        loop.push(cur);
        const outs = next.get(cur);
        if (!outs?.length) break;
        // where corners touch, turn as far left as possible so each loop stays simple
        let pick = 0;
        if (outs.length > 1) {
          const c = p2(cur);
          const din = c.clone().sub(p2(prev));
          const turn = (o: number) => {
            const d = p2(o).sub(c);
            return Math.atan2(din.x * d.y - din.y * d.x, din.dot(d));
          };
          outs.forEach((o, i) => { if (turn(o) > turn(outs[pick])) pick = i; });
        }
        prev = cur;
        cur = outs.splice(pick, 1)[0];
      }
      if (loop.length < 3) continue;
      (signedArea(loop.map(p2)) > 0 ? outers : inners).push(loop);
    }
  }
  const area = outers.reduce((s, l) => s + signedArea(l.map(p2)), 0);
  return { outers, inners, marks, normal: normal.clone(), origin, area, face: body.group.mesh.faces.get(ids[0])! };
}

export function signedArea(pts: Vector2[]): number {
  let s = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    s += p.x * q.y - q.x * p.y;
  });
  return s / 2;
}

/** The biggest side by outline; between equal sides, the one with the most work on it. */
function pickSide(all: Region[]): Region {
  const max = Math.max(...all.map((r) => r.area));
  const near = all.filter((r) => r.area >= max * 0.999);
  const work = (r: Region) => r.inners.length + (r.marks.length ? 0.5 : 0);
  return near.reduce((a, b) => (work(b) > work(a) + 1e-9 || (work(b) === work(a) && b.normal.z > a.normal.z + 1e-6) ? b : a));
}

interface Frame { u: Vector3; v: Vector3; n: Vector3; origin: Vector3 }

/** Look square at the side, lined up with the part's own axes so a rotated part still comes out straight. */
function frame(body: Body, r: Region): Frame {
  const local = planeBasis(body.group.mesh.normal(r.face));
  const e = body.group.worldMatrix().elements;
  const dir = (d: Vector3) => new Vector3(e[0] * d.x + e[4] * d.y + e[8] * d.z, e[1] * d.x + e[5] * d.y + e[9] * d.z, e[2] * d.x + e[6] * d.y + e[10] * d.z);
  const u = dir(local.u);
  // a flat shape has no outside, and ones drawn on the ground face down: look at them from above
  const flat = lone(body, r);
  const n = flat && r.normal.z < -1e-6 ? r.normal.clone().negate() : r.normal;
  u.addScaledVector(n, -u.dot(n)).normalize();
  return { n, u, v: new Vector3().crossVectors(n, u), origin: r.origin };
}

/** A sheet with nothing attached to its outline. */
const lone = (body: Body, r: Region) => r.outers.every((l) => l.every((a, i) => body.edgeFaces.get(key(a, l[(i + 1) % l.length]))!.length === 1));

function describe(body: Body, side: Region, all: Region[], f: Frame, warnings: Set<string>): ProfilePath[] {
  const flat = (id: number) => {
    const d = body.verts.get(id)!.clone().sub(f.origin);
    return new Vector2(d.dot(f.u), d.dot(f.v));
  };
  const height = (id: number) => body.verts.get(id)!.clone().sub(f.origin).dot(f.n);
  const out: ProfilePath[] = [];
  const add = (layer: ProfilePath['layer'], loop: Vector2[], depth?: number) => out.push({ layer, closed: true, points: straighten(signedArea(loop) < 0 ? [...loop].reverse() : loop), depth });
  const parallel = all
    .filter((r) => r !== side && Math.abs(r.normal.dot(f.n)) > 1 - 1e-6 && r.outers.length)
    .map((r) => ({ r, h: height(r.outers[0][0]), outer: r.outers[0].map(flat) }))
    .sort((a, b) => Math.abs(signedArea(b.outer)) - Math.abs(signedArea(a.outer)));
  let solidVerts: { p: Vector2; h: number }[] | null = null;
  const vertices = () => (solidVerts ??= [...new Set(all.flatMap((r) => [...r.outers, ...r.inners].flat()))].map((id) => ({ p: flat(id), h: height(id) })));

  const opening = (ids: number[], floor: number) => {
    const loop = ids.map(flat);
    const inside = parallel.filter((c) => Math.abs(c.h - floor) > TOL * 2 && c.outer.every((p) => within(p, loop)));
    const filler = parallel.find((c) => Math.abs(c.h - floor) <= TOL * 2 && floor === 0 && c.outer.every((p) => within(p, loop)));
    const big = inside[0];
    // pushing a shape all the way down leaves its floor lying in (or past) the far side: that's a hole
    const pierced = !!big && parallel.some((c) => c !== big && c.h < floor - TOL * 2 && c.h >= big.h - TOL * 2 && loop.every((p) => within(p, c.outer)));
    const covers = !!big && Math.abs(Math.abs(signedArea(big.outer)) - Math.abs(signedArea(loop))) <= Math.abs(signedArea(loop)) * 0.005;
    if (covers && pierced) add('CUT_INNER', loop);
    else if (covers && big.h < floor) {
      add('POCKET', loop, -big.h);
      for (const m of big.r.marks) out.push({ layer: 'MARK', closed: false, points: m.map(flat) });
      for (const l of big.r.inners) opening(l, big.h);
    } else if (covers && floor < 0) {
      add('POCKET', loop, -floor); // an island left standing in the pocket
    } else if (big || vertices().some((w) => Math.abs(w.h - floor) > TOL * 2 && strictlyWithin(w.p, loop))) {
      add('MARK', loop);
      warnings.add(
        covers ? 'A raised area is on the MARK layer: a flat profile can’t show height.' : 'An opening with sloped or stepped sides is on the MARK layer: check it before cutting.',
      );
    } else if (filler) add('MARK', loop);
    else add('CUT_INNER', loop);
  };

  for (const l of side.outers) add('CUT_OUTER', l.map(flat));
  for (const l of side.inners) opening(l, 0);
  for (const m of chain(side.marks)) out.push({ layer: 'MARK', closed: m[0] === m[m.length - 1], points: (m[0] === m[m.length - 1] ? m.slice(0, -1) : m).map(flat) });
  return out;
}

const edgeDistance = (p: Vector2, loop: Vector2[]) => Math.min(...loop.map((a, i) => distPointSegment2D(p, a, loop[(i + 1) % loop.length])));
const within = (p: Vector2, loop: Vector2[]) => pointInPolygon2D(p, loop) || edgeDistance(p, loop) < TOL * 2;
const strictlyWithin = (p: Vector2, loop: Vector2[]) => pointInPolygon2D(p, loop) && edgeDistance(p, loop) > TOL * 2;

/** Join loose edges end to end so a drawn circle comes out as one path. */
function chain(edges: [number, number][]): number[][] {
  const at = new Map<number, Set<number>>();
  edges.forEach(([a, b], i) => {
    for (const v of [a, b]) at.set(v, (at.get(v) ?? new Set()).add(i));
  });
  const used = new Set<number>();
  const out: number[][] = [];
  const walk = (i: number, from: number) => {
    const path = [from];
    let e: number | undefined = i;
    let cur = from;
    while (e !== undefined) {
      used.add(e);
      cur = edges[e][0] === cur ? edges[e][1] : edges[e][0];
      path.push(cur);
      const here: Set<number> = at.get(cur)!;
      e = here.size === 2 ? [...here].find((x) => !used.has(x)) : undefined;
    }
    out.push(path);
  };
  // open ends and junctions first, then whatever is left is a loop
  edges.forEach(([a, b], i) => {
    if (used.has(i)) return;
    if (at.get(a)!.size !== 2) walk(i, a);
    else if (at.get(b)!.size !== 2) walk(i, b);
  });
  edges.forEach(([a], i) => { if (!used.has(i)) walk(i, a); });
  return out;
}

/** Drop points in the middle of straight runs. */
function straighten(loop: Vector2[]): Vector2[] {
  const out = loop.slice();
  for (let i = 0; i < out.length && out.length > 3; ) {
    const a = out[(i + out.length - 1) % out.length];
    const b = out[(i + 1) % out.length];
    if (distPointSegment2D(out[i], a, b) < 1e-6) out.splice(i, 1);
    else i++;
  }
  return out;
}

// ---------- drilling ----------

interface Hole { at: Vector3; dir: Vector3; op: MachiningOp; row: number }
interface Drilling { holes: Hole[]; unplaced: MachiningOp[] }

/** A part's recorded holes in world space. */
function drillingOf(g: Group, name: string, warnings: Set<string>): Drilling | null {
  const m = readMachining(g.attributes.machining);
  const ops = m?.ops.filter((o) => o.kind === 'drill') ?? [];
  if (!m || !ops.length) return null;
  if (!machiningIsCurrent(m, g.mesh)) {
    warnings.add(`P${g.id} “${name}” was resized after its drilling was worked out, so its holes are left out. Redo the joint or cabinet first.`);
    return { holes: [], unplaced: ops };
  }
  const world = g.worldMatrix();
  const zero = new Vector3().applyMatrix4(world);
  const low = g.mesh.bounds().min;
  const holes: Hole[] = [];
  const unplaced: MachiningOp[] = [];
  ops.forEach((op, row) => {
    if (!op.pos) { unplaced.push(op); return; }
    const dir = new Vector3(...op.pos.dir).applyMatrix4(world).sub(zero).normalize();
    for (let i = 0; i < (op.count ?? 1); i++) {
      const p = new Vector3(...op.pos.at).add(low);
      if (op.pos.step) p.addScaledVector(new Vector3(...op.pos.step), i);
      holes.push({ at: p.applyMatrix4(world), dir, op, row });
    }
  });
  if (unplaced.length) warnings.add(`Some drilling on P${g.id} “${name}” was recorded by an older version without positions. Rebuild the cabinet or redo the joint to export it.`);
  return { holes, unplaced };
}

const drilledFrom = (h: Hole, n: Vector3) => h.dir.dot(n) < -1 + 1e-6;

/**
 * The broad side most holes are drilled into, when that isn't the side that gives the outline. Rabbets and
 * dados cut the inside of a cabinet side into strips, so its outline has to come from the plain side opposite.
 */
function machinedSide(body: Body, all: Region[], outline: Region, holes: Hole[]): Region | null {
  const broad = (r: Region) => r.normal.dot(outline.normal) < -1 + 1e-6;
  const facing = holes.filter((h) => drilledFrom(h, outline.normal.clone().negate())).length;
  if (!facing || facing <= holes.filter((h) => drilledFrom(h, outline.normal)).length) return null;
  const height = (r: Region) => body.verts.get(r.outers[0][0])!.dot(outline.normal);
  const opposite = all.filter((r) => broad(r) && r.outers.length);
  if (!opposite.length || outline.outers.length !== 1) return null;
  const top = Math.min(...opposite.map(height));
  return opposite.filter((r) => height(r) - top < TOL * 2).reduce((a, b) => (b.area > a.area ? b : a));
}

/** The machined side: the outline from the plain side opposite, and every lower floor as a pocket, also where it runs off the edge. */
function describeMachined(body: Body, side: Region, outline: Region, all: Region[], f: Frame, warnings: Set<string>): ProfilePath[] {
  const flat = (id: number) => { const d = body.verts.get(id)!.clone().sub(f.origin); return new Vector2(d.dot(f.u), d.dot(f.v)); };
  const height = (r: Region) => body.verts.get(r.outers[0][0])!.clone().sub(f.origin).dot(f.n);
  const closed = (layer: ProfilePath['layer'], ids: number[], depth?: number): ProfilePath => {
    const loop = ids.map(flat);
    return { layer, closed: true, points: straighten(signedArea(loop) < 0 ? loop.reverse() : loop), ...(depth ? { depth } : {}) };
  };
  const out = outline.outers.map((l) => closed('CUT_OUTER', l));
  // an opening in the plain side goes right through, unless a floor facing that side closes it
  for (const l of outline.inners) {
    const loop = l.map(flat);
    const floor = all.find((r) => r !== outline && r.normal.dot(outline.normal) > 1 - 1e-6 && r.outers.length && Math.abs(Math.abs(signedArea(r.outers[0].map(flat))) - Math.abs(signedArea(loop))) <= Math.abs(signedArea(loop)) * 0.005 && r.outers[0].every((v) => within(flat(v), loop)));
    if (!floor) out.push(closed('CUT_INNER', l));
    else {
      for (const h of floor.inners) out.push(closed('CUT_INNER', h));
      warnings.add('A part has pockets on both sides: only the side with the drilling is exported.');
    }
  }
  const floors = all.filter((r) => r.normal.dot(f.n) > 1 - 1e-6 && r.outers.length);
  for (const r of floors) if (height(r) < -TOL * 2) for (const l of r.outers) out.push(closed('POCKET', l, -height(r)));
  if (all.some((r) => Math.abs(r.normal.dot(f.n)) > 1e-6 && Math.abs(r.normal.dot(f.n)) < 1 - 1e-6)) warnings.add('A part has sloped faces that a flat profile can’t show: check it before cutting.');
  for (const m of chain(side.marks)) out.push({ layer: 'MARK', closed: false, points: m.map(flat) });
  return out;
}

function addHoles(item: ProfileItem, d: Drilling, f: Frame, flat: (p: Vector3) => Vector2, warnings: Set<string>): void {
  const outer = item.paths.filter((p) => p.layer === 'CUT_OUTER').flatMap((p) => p.points);
  const low = outer.reduce((m, p) => m.min(p), new Vector2(Infinity, Infinity));
  const mine = d.holes.filter((h) => drilledFrom(h, f.n));
  item.holes = mine.map((h) => { const p = flat(h.at).sub(low); return { x: p.x, y: p.y, diameter: h.op.width, depth: h.op.depth, note: h.op.note ?? '' }; });
  item.elsewhere = [...d.unplaced, ...new Set(d.holes.filter((h) => !drilledFrom(h, f.n)).map((h) => h.op))];
  const rows = new Map<number, Vector2[]>();
  for (const h of mine) {
    const c = flat(h.at);
    const r = h.op.width / 2;
    item.paths.push({ layer: 'DRILL', closed: true, points: [c], circle: { c, r }, depth: h.op.depth });
    for (const a of [new Vector2(r * 1.6, 0), new Vector2(0, r * 1.6)]) item.paths.push({ layer: 'CENTER', closed: false, points: [c.clone().sub(a), c.clone().add(a)] });
    rows.set(h.row, [...(rows.get(h.row) ?? []), c]);
  }
  for (const r of rows.values()) if (r.length > 1) item.paths.push({ layer: 'CENTER', closed: false, points: [r[0], r[r.length - 1]] });
  const other = item.elsewhere.length - d.unplaced.length;
  if (other) warnings.add(`P${item.id} “${item.name}” also has holes in its edges or other side: they are in the CSV, not on this profile.`);
}

/** The outline must be as big as the part. It isn't when a rabbet runs along the edge of the exported side. */
function checkSize(item: ProfileItem, pts: Vector2[], warnings: Set<string>): void {
  const size = (ps: Vector2[]) => { const lo = new Vector2(Infinity, Infinity), hi = new Vector2(-Infinity, -Infinity); for (const p of ps) { lo.min(p); hi.max(p); } return hi.sub(lo); };
  const [cut, part] = [size(item.paths.filter((p) => p.layer === 'CUT_OUTER').flatMap((p) => p.points)), size(pts)];
  if (Math.abs(cut.x - part.x) > TOL * 2 || Math.abs(cut.y - part.y) > TOL * 2)
    warnings.add(`The outline of ${item.id === undefined ? '' : `P${item.id} `}“${item.name}” is smaller than the part, because its edge is stepped. Check it before cutting.`);
}
