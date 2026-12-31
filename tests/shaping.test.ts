import { Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { WorkbenchDocument } from '../src/core/document';
import { Mesh, edgeKey } from '../src/core/mesh';
import { ShapeError, chamferEdges, cuttableEdges, divideEdge, edgeRun, filletEdges, subdivideFace, taperFace } from '../src/core/shaping';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);

function prism(points: [number, number][], h: number): Mesh {
  const m = new Mesh();
  const f = m.addPolygon(points.map(([x, y]) => V(x, y, 0)))!;
  m.pushPull(f.id, -h);
  return m;
}
const box = (w = 10, d = 10, h = 10) => prism([[0, 0], [w, 0], [w, d], [0, d]], h);
const ngon = (n: number, r: number, h: number) => prism(Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]), h);

function volume(m: Mesh): number {
  let v = 0;
  for (const f of m.faces.values()) for (const [a, b, c] of m.triangulateFace(f)) v += m.v(a).dot(m.v(b).clone().cross(m.v(c))) / 6;
  return v;
}
/** Closed, consistently wound, flat faces, and the right number of holes through it. */
function sound(m: Mesh, euler = 2): void {
  const dirs = new Map<string, number>();
  for (const f of m.faces.values()) {
    expect(m.isCoplanar(f, m.faceVertexIds(f).map((v) => m.v(v)))).toBe(true);
    for (const loop of [f.outer, ...f.holes]) loop.forEach((a, i) => {
      const k = `${a}>${loop[(i + 1) % loop.length]}`;
      dirs.set(k, (dirs.get(k) ?? 0) + 1);
    });
  }
  for (const [k, n] of dirs) {
    const [a, b] = k.split('>');
    expect(n, `edge ${k} used once each way`).toBe(1);
    expect(dirs.get(`${b}>${a}`), `edge ${k} is closed`).toBe(1);
  }
  const holes = [...m.faces.values()].reduce((n, f) => n + f.holes.length, 0);
  expect(m.verts.size - dirs.size / 2 + m.faces.size - holes).toBe(euler);
  expect(m.lines.size).toBe(0);
}
const at = (m: Mesh, p: Vector3) => m.findVertex(p) ?? expect.fail(`no corner at ${p.toArray()}`);
const edge = (m: Mesh, a: Vector3, b: Vector3) => edgeKey(at(m, a), at(m, b));
const faceUp = (m: Mesh, n: Vector3) => [...m.faces.values()].find((f) => m.normal(f).dot(n) > 0.999)!;
const segmentArea = (r: number, n: number) => r * r - (n * r * r * Math.sin(Math.PI / 2 / n)) / 2; // corner square less the drawn quarter circle

describe('chamfer', () => {
  it('cuts one edge to its measured setback', () => {
    const m = box();
    const made = chamferEdges(m, [edge(m, V(0, 0, 10), V(10, 0, 10))], 1);
    sound(m);
    expect(made).toHaveLength(1);
    expect(m.faces.size).toBe(7);
    expect(volume(m)).toBeCloseTo(1000 - 5, 6);
    at(m, V(0, 1, 10));
    at(m, V(10, 0, 9));
  });

  it('mitres around a face, and closes a corner where three cuts meet', () => {
    const m = box();
    chamferEdges(m, m.faceEdgeKeys(faceUp(m, V(0, 0, 1))), 1);
    sound(m);
    expect(m.faces.size).toBe(10);
    // a frustum 8 → 10 square, 1 high, on 9 of full section
    expect(volume(m)).toBeCloseTo(900 + (64 + 100 + 80) / 3, 6);

    const all = box();
    chamferEdges(all, all.allEdges().keys(), 1);
    sound(all);
    expect(all.faces.size).toBe(6 + 12 + 8);
  });

  it('fills an inside corner', () => {
    const m = prism([[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]], 5);
    const before = volume(m);
    chamferEdges(m, [edge(m, V(4, 4, 0), V(4, 4, 5))], 1);
    sound(m);
    expect(volume(m)).toBeCloseTo(before + 2.5, 6);
  });

  it('goes round an L-shaped top, inside corner included', () => {
    const m = prism([[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]], 5);
    chamferEdges(m, m.faceEdgeKeys(faceUp(m, V(0, 0, 1))), 0.5);
    sound(m);
    expect(m.faces.size).toBe(8 + 6);
  });

  it('ends true on a sloped end face', () => {
    const m = box();
    m.applyMatrix([at(m, V(10, 0, 10)), at(m, V(10, 10, 10))], new Matrix4().makeTranslation(5, 0, 0));
    chamferEdges(m, [edge(m, V(0, 0, 10), V(15, 0, 10))], 1);
    sound(m);
    at(m, V(15, 1, 10));
    at(m, V(14.5, 0, 9));
  });

  it('refuses sizes that do not fit and leaves the shape alone', () => {
    const m = box();
    const before = JSON.stringify(m.toJSON());
    const top = m.faceEdgeKeys(faceUp(m, V(0, 0, 1)));
    for (const [keys, d] of [[top, 5], [top, 6], [[top[0]], 10], [[top[0]], 0], [[top[0]], NaN], [[], 1], [m.allEdges().keys(), 5]] as const) {
      expect(() => chamferEdges(m, keys, d)).toThrow(ShapeError);
    }
    expect(JSON.stringify(m.toJSON())).toBe(before);
  });

  it('will not swallow a hole or leave two flat faces "cut"', () => {
    const m = box();
    m.addPolygon([V(4, 1, 10), V(6, 1, 10), V(6, 3, 10), V(4, 3, 10)]);
    const front = edge(m, V(0, 0, 10), V(10, 0, 10));
    for (const d of [2, 5]) expect(() => chamferEdges(m, [front], d)).toThrow(ShapeError);
    chamferEdges(m, [front], 0.5);
    const flat = box();
    flat.addLine(flat.vertexAt(V(5, 0, 10)), flat.vertexAt(V(5, 10, 10)));
    expect(() => chamferEdges(flat, [edge(flat, V(5, 0, 10), V(5, 10, 10))], 1)).toThrow(/flat with each other/);
    expect(cuttableEdges(flat, flat.allEdges().keys())).toHaveLength(flat.allEdges().size - 1);
  });

  it('cuts a straight edge whole even when a line across the face divides it', () => {
    const m = box();
    m.addLine(m.vertexAt(V(5, 0, 10)), m.vertexAt(V(5, 10, 10)));
    chamferEdges(m, [edge(m, V(0, 0, 10), V(5, 0, 10))], 1);
    sound(m);
    expect(volume(m)).toBeCloseTo(995, 6);
  });
});

describe('fillet', () => {
  it('puts every corner of the round on the true radius', () => {
    const m = box();
    const made = filletEdges(m, [edge(m, V(0, 0, 10), V(10, 0, 10))], 2, 8);
    sound(m);
    expect(made).toHaveLength(8);
    for (const id of made) for (const v of m.faces.get(id)!.outer) expect(Math.hypot(m.v(v).y - 2, m.v(v).z - 8)).toBeCloseTo(2, 6);
    expect(volume(m)).toBeCloseTo(1000 - 10 * segmentArea(2, 8), 6);
  });

  it('rounds a whole box with ball corners', () => {
    const m = box();
    filletEdges(m, m.allEdges().keys(), 2, 4);
    sound(m);
    expect(m.faces.size).toBe(6 + 12 * 4 + 8 * 16);
    const exact = 6 ** 3 + 6 * 36 * 2 + 3 * Math.PI * 4 * 6 + (4 / 3) * Math.PI * 8;
    expect(volume(m)).toBeLessThan(exact);
    expect(volume(m)).toBeGreaterThan(exact * 0.98);
    expect(m.bounds().min.toArray()).toEqual([0, 0, 0]);
    expect(m.bounds().max.toArray()).toEqual([10, 10, 10]);
  });

  it('rounds at any angle: a six-sided post and a round top', () => {
    const hex = ngon(6, 5, 4);
    filletEdges(hex, hex.allEdges().keys(), 0.5, 3);
    sound(hex);
    const disc = ngon(24, 10, 2);
    const rim = faceUp(disc, V(0, 0, 1));
    const run = edgeRun(disc, disc.faceEdgeKeys(rim)[0]);
    expect(new Set(run)).toEqual(new Set(disc.faceEdgeKeys(rim)));
    filletEdges(disc, run, 0.5, 4);
    sound(disc);
    expect(disc.faces.size).toBe(26 + 24 * 4);
  });

  it('does not run round square corners', () => {
    const m = box();
    expect(edgeRun(m, edge(m, V(0, 0, 10), V(10, 0, 10)))).toHaveLength(1);
  });

  it('refuses a radius or segment count that cannot work', () => {
    const m = box();
    const top = m.faceEdgeKeys(faceUp(m, V(0, 0, 1)));
    expect(() => filletEdges(m, top, 5, 6)).toThrow(ShapeError);
    expect(() => filletEdges(m, top, 1, 0)).toThrow(/segments/);
    filletEdges(m, top, 4.9, 6);
    sound(m);
  });
});

describe('taper', () => {
  it('narrows a leg on all sides, or only on the chosen ones', () => {
    const all = box(2, 2, 28);
    taperFace(all, faceUp(all, V(0, 0, -1)).id, 0.5);
    sound(all);
    expect(volume(all)).toBeCloseTo((28 / 3) * (1 + 4 + 2), 6);

    const two = box(2, 2, 28);
    const end = faceUp(two, V(0, 0, -1));
    taperFace(two, end.id, 0.5, { edges: [edge(two, V(0, 0, 0), V(2, 0, 0)), edge(two, V(0, 0, 0), V(0, 2, 0))] });
    sound(two);
    at(two, V(0.5, 0.5, 0));
    at(two, V(2, 2, 0));
  });

  it('can start part of the way up, below an apron', () => {
    const m = box(2, 2, 28);
    taperFace(m, faceUp(m, V(0, 0, -1)).id, 0.5, { length: 24 });
    sound(m);
    expect(m.faces.size).toBe(10);
    expect(volume(m)).toBeCloseTo(4 * 4 + (24 / 3) * 7, 6);
    at(m, V(0, 0, 24));
  });

  it('flares with a negative amount and refuses the impossible', () => {
    const m = box();
    taperFace(m, faceUp(m, V(0, 0, 1)).id, -1);
    sound(m);
    expect(volume(m)).toBeGreaterThan(1000);
    const b = box();
    const top = faceUp(b, V(0, 0, 1)).id;
    const before = JSON.stringify(b.toJSON());
    for (const [amount, length] of [[5, undefined], [0, undefined], [1, 11], [1, -1]] as const) expect(() => taperFace(b, top, amount, { length })).toThrow(ShapeError);
    expect(JSON.stringify(b.toJSON())).toBe(before);
    const sheet = new Mesh();
    const f = sheet.addPolygon([V(0, 0, 0), V(1, 0, 0), V(1, 1, 0), V(0, 1, 0)])!;
    expect(() => taperFace(sheet, f.id, 0.1)).toThrow(/solid/);
  });
});

describe('subdivide', () => {
  it('divides an edge evenly in every face that uses it', () => {
    const m = box();
    const pieces = divideEdge(m, edge(m, V(0, 0, 10), V(10, 0, 10)), 4);
    sound(m);
    expect(pieces).toHaveLength(4);
    for (const x of [2.5, 5, 7.5]) at(m, V(x, 0, 10));
    expect(volume(m)).toBeCloseTo(1000, 6);
  });

  it('splits faces into a grid and keeps the solid closed, neighbours with other counts included', () => {
    const m = box(12, 8, 10);
    const top = faceUp(m, V(0, 0, 1)).id;
    const front = faceUp(m, V(0, -1, 0)).id;
    expect(subdivideFace(m, top, 3, 2)).toHaveLength(6);
    at(m, V(4, 4, 10));
    expect(subdivideFace(m, front, 2, 5)).toHaveLength(10);
    sound(m);
    expect(volume(m)).toBeCloseTo(960, 6);
  });

  it('refuses faces and counts it cannot do', () => {
    const hex = ngon(6, 5, 4);
    expect(() => subdivideFace(hex, faceUp(hex, V(0, 0, 1)).id, 2, 2)).toThrow(/four sides/);
    const m = box();
    const top = faceUp(m, V(0, 0, 1)).id;
    expect(() => subdivideFace(m, top, 0, 2)).toThrow(ShapeError);
    expect(() => subdivideFace(m, top, 100, 100)).toThrow(/2,500/);
    expect(() => divideEdge(m, edge(m, V(0, 0, 10), V(10, 0, 10)), 1.5)).toThrow(ShapeError);
  });
});

it('shaping is one exact undo step, and survives saving', () => {
  const doc = new WorkbenchDocument();
  doc.root.mesh = box();
  const before = doc.serialize();
  doc.transact('Fillet', () => filletEdges(doc.root.mesh, doc.root.mesh.allEdges().keys(), 1, 4));
  const after = doc.serialize();
  doc.undo();
  expect(doc.serialize()).toBe(before);
  doc.redo();
  expect(doc.serialize()).toBe(after);
  const again = new WorkbenchDocument();
  again.load(after);
  sound(again.root.mesh);
  expect(() => doc.transact('Fillet', () => filletEdges(doc.root.mesh, [...doc.root.mesh.allEdges().keys()].slice(0, 1), 99))).toThrow(ShapeError);
  expect(doc.serialize()).toBe(after);
});
