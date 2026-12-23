import { Vector3 } from 'three';
import type { Mesh } from './mesh';

/** The rectangle missing from one corner of an L-shaped part, across and along its length. */
export interface Notch {
  width: number;
  length: number;
}

type Axis = 'x' | 'y' | 'z';
const EPS = 1e-5;

/**
 * If a part is a flat L (a rectangle with one square corner cut out, the same all the way
 * through its thickness), the size of the missing corner; otherwise null.
 */
export function findNotch(mesh: Mesh): Notch | null {
  const box = mesh.bounds();
  if (box.isEmpty()) return null;
  const size = box.getSize(new Vector3());
  const [t, w, l] = (['x', 'y', 'z'] as Axis[]).sort((a, b) => size[a] - size[b]);
  if (size[t] < EPS) return null;

  const caps: { inner: [number, number]; corner: [number, number]; level: number }[] = [];
  for (const face of mesh.faces.values()) {
    const across = Math.abs(mesh.normal(face)[t]);
    if (across < 1e-6) continue; // an edge face, square to the caps
    if (across < 1 - 1e-6 || face.holes.length) return null;
    const pts = corners(mesh.loopPoints(face.outer).map((p) => [p[w], p[l]]));
    if (pts.length !== 6) return null;
    for (let i = 0; i < 6; i++) {
      const [a, b] = [pts[i], pts[(i + 1) % 6]];
      if (Math.abs(a[0] - b[0]) > EPS && Math.abs(a[1] - b[1]) > EPS) return null;
    }
    // one of the six is strictly inside the bounding rectangle, and one bounding corner has no vertex
    const inside = pts.filter(([x, y]) => x > box.min[w] + EPS && x < box.max[w] - EPS && y > box.min[l] + EPS && y < box.max[l] - EPS);
    const missing = [box.min[w], box.max[w]]
      .flatMap((x) => [box.min[l], box.max[l]].map((y) => [x, y] as [number, number]))
      .filter((c) => !pts.some((p) => near(p, c)));
    if (inside.length !== 1 || missing.length !== 1) return null;
    caps.push({ inner: inside[0], corner: missing[0], level: mesh.v(face.outer[0])[t] });
  }
  if (caps.length !== 2) return null;
  const [a, b] = caps;
  if (!near(a.inner, b.inner) || !near(a.corner, b.corner) || Math.abs(Math.abs(a.level - b.level) - size[t]) > EPS) return null;
  return { width: Math.abs(a.corner[0] - a.inner[0]), length: Math.abs(a.corner[1] - a.inner[1]) };
}

const near = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;

/** The outline without points in the middle of a straight run. */
function corners(pts: [number, number][]): [number, number][] {
  return pts.filter((p, i) => {
    const a = pts[(i + pts.length - 1) % pts.length];
    const b = pts[(i + 1) % pts.length];
    const [ux, uy, vx, vy] = [p[0] - a[0], p[1] - a[1], b[0] - p[0], b[1] - p[1]];
    return Math.abs(ux * vy - uy * vx) > EPS * Math.max(1e-9, Math.hypot(ux, uy) * Math.hypot(vx, vy));
  });
}
