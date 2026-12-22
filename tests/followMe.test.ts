import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { WorkbenchDocument } from '../src/core/document';
import { FollowMeError, SweepPath, isLoneFace, pathFromEdges, pathFromFace, pathLength, pathToEdge, signedVolume, sweep } from '../src/core/followMe';
import { Mesh, edgeKey } from '../src/core/mesh';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const line = (m: Mesh, pts: Vector3[], closed = false) => {
  const ids = pts.map((p) => m.vertexAt(p));
  const keys: string[] = [];
  for (let i = 0; i < ids.length - (closed ? 0 : 1); i++) {
    const [a, b] = [ids[i], ids[(i + 1) % ids.length]];
    m.lines.add(edgeKey(a, b));
    keys.push(edgeKey(a, b));
  }
  return keys;
};
/** A square in the XZ plane (faces along Y), centred on (x, z). */
const squareXZ = (m: Mesh, x: number, y: number, z: number, s: number) =>
  m.addPolygon([V(x - s / 2, y, z - s / 2), V(x + s / 2, y, z - s / 2), V(x + s / 2, y, z + s / 2), V(x - s / 2, y, z + s / 2)])!;
/** Every edge is shared by exactly two faces that run along it in opposite directions, and faces are flat. */
const expectSolid = (m: Mesh) => {
  const dir = new Map<string, number>();
  for (const f of m.faces.values()) {
    expect(m.isCoplanar(f, m.loopPoints(m.faceVertexIds(f)))).toBe(true);
    for (const loop of [f.outer, ...f.holes]) loop.forEach((a, i) => {
      const k = `${a}>${loop[(i + 1) % loop.length]}`;
      dir.set(k, (dir.get(k) ?? 0) + 1);
    });
  }
  for (const [k, c] of dir) {
    const [a, b] = k.split('>');
    expect(c).toBe(1);
    expect(dir.get(`${b}>${a}`)).toBe(1);
  }
  expect(signedVolume(m)).toBeGreaterThan(0);
};

describe('Follow Me paths', () => {
  it('orders edges given in any order', () => {
    const m = new Mesh();
    const keys = line(m, [V(0, 0, 0), V(0, 10, 0), V(10, 10, 0), V(10, 10, 5)]);
    const p = pathFromEdges(m, [keys[2], keys[0], keys[1]]);
    expect(p.closed).toBe(false);
    expect(p.points).toHaveLength(4);
    expect(pathLength(p)).toBeCloseTo(25);
  });

  it('rejects branches, gaps, loops plus strays, and empty paths', () => {
    const m = new Mesh();
    const a = line(m, [V(0, 0, 0), V(0, 10, 0), V(10, 10, 0)]);
    const branch = line(m, [V(0, 10, 0), V(0, 20, 0)]);
    const away = line(m, [V(50, 0, 0), V(60, 0, 0)]);
    const loop = line(m, [V(0, 50, 0), V(9, 50, 0), V(9, 59, 0)], true);
    expect(() => pathFromEdges(m, [...a, ...branch])).toThrow(/branches/);
    expect(() => pathFromEdges(m, [...a, ...away])).toThrow(/not all connected/);
    expect(() => pathFromEdges(m, [...loop, ...away])).toThrow(/not all connected/);
    expect(() => pathFromEdges(m, [])).toThrow(FollowMeError);
  });

  it('takes a whole unbranched run from one edge, and the shortest way through branches', () => {
    const m = new Mesh();
    const keys = line(m, [V(0, 0, 0), V(0, 10, 0), V(10, 10, 0)]);
    const f = squareXZ(m, 0, 0, 0, 2);
    expect(pathToEdge(m, f, keys[0]).sort()).toEqual([...keys].sort());
    line(m, [V(0, 10, 0), V(0, 30, 0)]);
    expect(pathToEdge(m, f, keys[1]).sort()).toEqual([...keys].sort());
    expect(pathToEdge(m, f, keys[0])).toEqual([keys[0]]);
    expect(pathToEdge(m, f, m.faceEdgeKeys(f)[0])).toEqual([]);
  });
});

describe('Follow Me sweep', () => {
  const L: SweepPath = { points: [V(0, 0, 0), V(0, 10, 0), V(10, 10, 0)], closed: false };

  it('sweeps around a mitred corner into a closed solid', () => {
    const m = new Mesh();
    const s = sweep(m, squareXZ(m, 0, 0, 0, 2), L);
    expectSolid(s);
    expect(s.faces.size).toBe(4 * 2 + 2);
    expect(signedVolume(s)).toBeCloseTo(4 * 20); // a centred profile's volume is area × path length
  });

  it('gives the same solid whichever way the path runs and wherever the profile sits on it', () => {
    for (const [y, points] of [[0, L.points], [0, [...L.points].reverse()], [4, L.points], [-3, L.points]] as const) {
      const m = new Mesh();
      const s = sweep(m, squareXZ(m, 0, y, 0, 2), { points: [...points], closed: false });
      expectSolid(s);
      expect(signedVolume(s)).toBeCloseTo(80);
      expect(s.bounds().min.toArray().map((v) => +v.toFixed(6))).toEqual([-1, 0, -1]);
      expect(s.bounds().max.toArray().map((v) => +v.toFixed(6))).toEqual([10, 11, 1]);
    }
  });

  it('keeps holes, so a ring makes a bent tube', () => {
    const m = new Mesh();
    squareXZ(m, 0, 0, 0, 2);
    squareXZ(m, 0, 0, 0, 1);
    const ring = [...m.faces.values()].find((f) => f.holes.length)!;
    const s = sweep(m, ring, L);
    expectSolid(s);
    expect(signedVolume(s)).toBeCloseTo(3 * 20);
  });

  it('follows a path in three dimensions', () => {
    const m = new Mesh();
    const s = sweep(m, squareXZ(m, 0, 0, 0, 2), { points: [...L.points, V(10, 10, 10), V(20, 15, 14)], closed: false });
    expectSolid(s);
  });

  it('joins a closed path into a frame, with the profile mid-edge or at a corner', () => {
    for (const x of [6, 0]) {
      const m = new Mesh();
      const f = m.addPolygon([V(x, 0, 0), V(x, -1, 0), V(x, -1, 2), V(x, 0, 2)])!;
      const s = sweep(m, f, { points: [V(0, 0, 0), V(20, 0, 0), V(20, 10, 0), V(0, 10, 0)], closed: true });
      expectSolid(s);
      expect(s.faces.size).toBe(16);
      expect(signedVolume(s)).toBeCloseTo((22 * 12 - 20 * 10) * 2);
    }
  });

  it('turns a profile that touches the axis', () => {
    const m = new Mesh();
    const circle = Array.from({ length: 24 }, (_, i) => V(5 * Math.cos((i * Math.PI) / 12), 5 * Math.sin((i * Math.PI) / 12), 0));
    const f = m.addPolygon([V(0, 0, 0), V(3, 0, 0), V(3, 0, 4), V(0, 0, 4)])!;
    const s = sweep(m, f, { points: circle, closed: true });
    expectSolid(s);
    expect(signedVolume(s)).toBeCloseTo(12 * Math.sin(Math.PI / 12) * 9 * 4); // 24-sided prism
  });

  it('goes around the outline of a face', () => {
    const m = new Mesh();
    const base = m.addPolygon([V(0, 0, 0), V(20, 0, 0), V(20, 10, 0), V(0, 10, 0)])!;
    const s = sweep(m, squareXZ(m, 0, 5, 0, 1), pathFromFace(m, base));
    expectSolid(s);
    expect(signedVolume(s)).toBeCloseTo(60);
  });

  it('explains what it cannot do instead of making broken geometry', () => {
    const m = new Mesh();
    const f = squareXZ(m, 0, 0, 0, 2);
    expect(() => sweep(m, f, { points: [V(0, 0, 0), V(10, 0, 0)], closed: false })).toThrow(/face along the path/);
    expect(() => sweep(m, f, { points: [V(0, 0, 0), V(0, 10, 0), V(0.1, 0, 0)], closed: false })).toThrow(/doubles back/);
    expect(() => sweep(m, f, { points: [V(0, 0, 0), V(0, 10, 0), V(0.5, 10, 0), V(0.5, 20, 0), V(0, 20, 0), V(0, 20.2, 0.2), V(0, 20.1, 1)], closed: false })).toThrow(/too tightly/);
    expect(() => sweep(m, f, { points: [V(0, 0, 0), V(0, 20, 0), V(30, 25, 8), V(20, 0, -5), V(9, -6, 3)], closed: true })).toThrow(/twists/);
  });

  it('knows a loose profile from the side of a solid', () => {
    const m = new Mesh();
    const f = squareXZ(m, 0, 0, 0, 2);
    expect(isLoneFace(m, f)).toBe(true);
    const top = m.pushPull(f.id, 3);
    expect(isLoneFace(m, m.faces.get(top)!)).toBe(false);
  });

  it('is one undo step and survives save and reopen', () => {
    const doc = new WorkbenchDocument();
    const m = doc.root.mesh;
    const keys = line(m, L.points);
    const f = squareXZ(m, 0, 0, 0, 2);
    const before = doc.serialize();
    doc.transact('Follow Me', () => {
      const g = doc.newGroup('Follow Me');
      g.mesh = sweep(m, f, pathFromEdges(m, keys));
      m.removeEntities([f.id], []);
      doc.root.add(g);
    });
    const after = doc.serialize();
    const re = new WorkbenchDocument();
    re.load(after);
    expectSolid(re.root.children[0].mesh);
    doc.undo();
    expect(doc.serialize()).toBe(before);
    doc.redo();
    expect(doc.serialize()).toBe(after);
  });
});
