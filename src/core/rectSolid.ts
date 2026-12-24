// Solids made of axis-aligned boxes: a board with dados, rabbets, mortises and tenons.
//
// The boxes are laid on the grid of all their corner coordinates, each cell is solid or empty,
// and the surface between them is traced into flat faces. So any mix of added and cut boxes gives
// one closed mesh without seams, overlaps or T-junctions.
import { Vector3 } from 'three';
import { Mesh } from './mesh';

export type Point3 = [number, number, number];
export interface Box {
  min: Point3;
  max: Point3;
}

const EPS = 1e-6;
const MAX_CELLS = 200_000;

export const boxAt = (at: Point3, size: Point3): Box => ({ min: [...at], max: [at[0] + size[0], at[1] + size[1], at[2] + size[2]] });

function gridLines(values: number[]): number[] {
  const out: number[] = [];
  for (const v of [...values].sort((a, b) => a - b)) if (!out.length || v - out[out.length - 1] > EPS) out.push(v);
  return out;
}

const mid = (lines: number[], i: number) => (lines[i] + lines[i + 1]) / 2;
const inside = (b: Box, p: Point3) => p.every((v, i) => v > b.min[i] && v < b.max[i]);

/** The union of `add` minus the union of `cut`, as one closed mesh. */
export function solidFromBoxes(add: readonly Box[], cut: readonly Box[] = [], color?: string): Mesh {
  const mesh = new Mesh();
  if (!add.length) return mesh;
  const lines = [0, 1, 2].map((i) => gridLines([...add, ...cut].flatMap((b) => [b.min[i], b.max[i]])));
  const n = lines.map((l) => l.length - 1);
  if (n[0] * n[1] * n[2] > MAX_CELLS) throw new Error('This part has too many cuts to rebuild');
  const filled = new Uint8Array(n[0] * n[1] * n[2]);
  const at = (c: number[]) => (c.some((v, i) => v < 0 || v >= n[i]) ? 0 : filled[(c[0] * n[1] + c[1]) * n[2] + c[2]]);
  for (let i = 0; i < n[0]; i++) for (let j = 0; j < n[1]; j++) for (let k = 0; k < n[2]; k++) {
    const p: Point3 = [mid(lines[0], i), mid(lines[1], j), mid(lines[2], k)];
    if (add.some((b) => inside(b, p)) && !cut.some((b) => inside(b, p))) filled[(i * n[1] + j) * n[2] + k] = 1;
  }

  // Trace the boundary. Loops first keep every grid point they pass.
  type Loop = [number, number][];
  const faces: { a: number; level: number; sign: 1 | -1; loops: Loop[] }[] = [];
  for (let a = 0; a < 3; a++) {
    const [u, v] = [(a + 1) % 3, (a + 2) % 3];
    for (let level = 0; level <= n[a]; level++) for (const sign of [1, -1] as const) {
      const cells = new Set<number>();
      const id = (i: number, j: number) => i * (n[v] + 1) + j;
      for (let i = 0; i < n[u]; i++) for (let j = 0; j < n[v]; j++) {
        const c = [0, 0, 0];
        c[u] = i;
        c[v] = j;
        c[a] = sign > 0 ? level - 1 : level;
        const o = [...c];
        o[a] = sign > 0 ? level : level - 1;
        if (at(c) && !at(o)) cells.add(id(i, j));
      }
      while (cells.size) {
        // one face per patch of cells joined along edges
        const patch = new Set<number>();
        const todo = [cells.values().next().value as number];
        cells.delete(todo[0]);
        while (todo.length) {
          const c = todo.pop()!;
          patch.add(c);
          const [i, j] = [Math.floor(c / (n[v] + 1)), c % (n[v] + 1)];
          for (const [x, y] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) {
            if (x < 0 || y < 0 || x >= n[u] || y >= n[v]) continue;
            if (cells.delete(id(x, y))) todo.push(id(x, y));
          }
        }
        faces.push({ a, level, sign, loops: patchLoops(patch, n[v] + 1) });
      }
    }
  }

  // A point stays when some face turns there, so faces that meet along an edge share its vertices.
  const key = (f: { a: number; level: number }, p: [number, number]) => {
    const c = [0, 0, 0];
    c[f.a] = f.level;
    c[(f.a + 1) % 3] = p[0];
    c[(f.a + 2) % 3] = p[1];
    return c.join(',');
  };
  const corners = new Set<string>();
  for (const f of faces) for (const loop of f.loops) loop.forEach((p, i) => {
    const [a, b] = [loop[(i + loop.length - 1) % loop.length], loop[(i + 1) % loop.length]];
    if ((p[0] - a[0]) * (b[1] - p[1]) !== (p[1] - a[1]) * (b[0] - p[0])) corners.add(key(f, p));
  });
  const verts = new Map<string, number>();
  const vertex = (k: string) => {
    let id = verts.get(k);
    if (id === undefined) {
      const [x, y, z] = k.split(',').map(Number);
      id = mesh.newVertex(new Vector3(lines[0][x], lines[1][y], lines[2][z]));
      verts.set(k, id);
    }
    return id;
  };
  for (const f of faces) {
    const loops = f.loops.map((loop) => {
      const ids = loop.map((p) => key(f, p)).filter((k) => corners.has(k)).map(vertex);
      return f.sign > 0 ? ids : ids.reverse();
    });
    mesh.addFace(loops[0], loops.slice(1), color);
  }
  return mesh;
}

/** Outline (counter-clockwise, first) and holes of a patch of unit cells, ids `i * stride + j`. */
function patchLoops(patch: Set<number>, stride: number): [number, number][][] {
  type P = [number, number];
  const next = new Map<string, P[]>();
  const put = (a: P, b: P) => {
    const k = a.join();
    if (!next.has(k)) next.set(k, []);
    next.get(k)!.push(b);
  };
  const has = (i: number, j: number) => i >= 0 && j >= 0 && j < stride - 1 && patch.has(i * stride + j);
  for (const c of patch) {
    const [i, j] = [Math.floor(c / stride), c % stride];
    if (!has(i, j - 1)) put([i, j], [i + 1, j]);
    if (!has(i + 1, j)) put([i + 1, j], [i + 1, j + 1]);
    if (!has(i, j + 1)) put([i + 1, j + 1], [i, j + 1]);
    if (!has(i - 1, j)) put([i, j + 1], [i, j]);
  }
  const loops: { pts: P[]; area: number }[] = [];
  while (next.size) {
    const start = next.keys().next().value!.split(',').map(Number) as P;
    const pts: P[] = [];
    let from: P | null = null;
    let p = start;
    do {
      pts.push(p);
      const k: string = p.join();
      const out: P[] = next.get(k)!;
      let pick = 0;
      // two cells touching at a corner: turn left, staying with the same cell
      if (out.length > 1 && from) pick = Math.max(0, out.findIndex((q) => (p[0] - from![0]) * (q[1] - p[1]) - (p[1] - from![1]) * (q[0] - p[0]) > 0));
      const [q] = out.splice(pick, 1);
      if (!out.length) next.delete(k);
      from = p;
      p = q;
    } while (p[0] !== start[0] || p[1] !== start[1]);
    let area = 0;
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - a[1] * b[0];
    });
    loops.push({ pts, area });
  }
  return loops.sort((a, b) => b.area - a.area).map((l) => l.pts);
}

/**
 * The boxes a mesh is made of, or null when it isn't a closed solid with square faces along its own
 * axes. Lets a part be cut again after it was edited by hand.
 */
export function boxesOfMesh(mesh: Mesh): Box[] | null {
  if (!mesh.faces.size) return null;
  const uses = new Map<string, number>();
  const xFaces: { x: number; loops: [number, number][][] }[] = [];
  const coords: number[][] = [[], [], []];
  for (const f of mesh.faces.values()) {
    const normal = mesh.normal(f).toArray();
    const axis = normal.findIndex((v) => Math.abs(Math.abs(v) - 1) < 1e-6);
    if (axis < 0) return null;
    const loops = [f.outer, ...f.holes];
    for (const k of mesh.faceEdgeKeys(f)) uses.set(k, (uses.get(k) ?? 0) + 1);
    for (const loop of loops) {
      const pts = mesh.loopPoints(loop);
      pts.forEach((p, i) => {
        const q = pts[(i + 1) % pts.length];
        [p.x, p.y, p.z].forEach((v, a) => coords[a].push(v));
        if ([q.x - p.x, q.y - p.y, q.z - p.z].filter((v) => Math.abs(v) > EPS).length > 1) coords[0].push(NaN);
      });
    }
    if (axis === 0) xFaces.push({ x: mesh.v(f.outer[0]).x, loops: loops.map((l) => mesh.loopPoints(l).map((p) => [p.y, p.z] as [number, number])) });
  }
  if (coords[0].some(Number.isNaN) || [...uses.values()].some((c) => c % 2)) return null;
  const [xs, ys, zs] = coords.map(gridLines);
  if ((xs.length - 1) * (ys.length - 1) * (zs.length - 1) > MAX_CELLS) return null;
  const crosses = (loops: [number, number][][], y: number, z: number) => {
    let odd = false;
    for (const l of loops) l.forEach((a, i) => {
      const b = l[(i + 1) % l.length];
      if (a[1] > z !== b[1] > z && y < a[0] + ((z - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) odd = !odd;
    });
    return odd;
  };
  const out: Box[] = [];
  for (let j = 0; j < ys.length - 1; j++) for (let k = 0; k < zs.length - 1; k++) {
    const hits = xFaces.filter((f) => crosses(f.loops, mid(ys, j), mid(zs, k))).map((f) => f.x).sort((a, b) => a - b);
    for (let i = 0; i + 1 < hits.length; i += 2)
      if (hits[i + 1] - hits[i] > EPS) out.push({ min: [hits[i], ys[j], zs[k]], max: [hits[i + 1], ys[j + 1], zs[k + 1]] });
  }
  return out.length ? out : null;
}
