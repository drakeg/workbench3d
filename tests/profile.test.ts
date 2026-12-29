import { Matrix4, Vector2, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Group, WorkbenchDocument } from '../src/core/document';
import { exportProfileDXF, exportProfileSVG, fitShape } from '../src/core/exportProfile';
import { collectProfiles, ProfileItem, signedArea } from '../src/core/profile';

type P3 = [number, number, number];
const V = (...p: P3) => new Vector3(...p);
const rect = (x: number, y: number, w: number, d: number, z = 0) => [V(x, y, z), V(x + w, y, z), V(x + w, y + d, z), V(x, y + d, z)];
const ring = (x: number, y: number, r: number, n = 24, z = 0) => Array.from({ length: n }, (_, i) => V(x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n), z));

/** A 24 x 12 x 3/4 board on the ground. */
function board(doc = new WorkbenchDocument(), name = 'Side'): Group {
  const g = doc.newGroup(name);
  doc.root.add(g);
  const f = g.mesh.addPolygon(rect(0, 0, 24, 12))!;
  g.mesh.pushPull(f.id, -0.75); // shapes on the ground face down
  return g;
}
const topOf = (g: Group, z = 0.75) => [...g.mesh.faces.values()].filter((f) => f.outer.every((v) => Math.abs(g.mesh.v(v).z - z) < 1e-6));
function recess(g: Group, pts: Vector3[], depth: number) {
  const f = g.mesh.addPolygon(pts)!;
  const up = g.mesh.normal(f).z > 0 ? 1 : -1;
  g.mesh.pushPull(f.id, -depth * up);
}
const only = (g: Group) => collectProfiles({ groups: [g] });
const layers = (i: ProfileItem) => i.paths.map((p) => p.layer).sort();

/** A small reader, separate from the writer, that measures what a CAM program would see. */
function readDXF(text: string) {
  const l = text.split('\r\n');
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < l.length; i += 2) pairs.push([Number(l[i]), l[i + 1]]);
  const after = (name: string) => pairs[pairs.findIndex(([c, v]) => c === 9 && v === name) + 1][1];
  const from = pairs.findIndex(([c, v]) => c === 2 && v === 'ENTITIES');
  const ents: { type: string; layer: string; xs: number[]; ys: number[]; bulges: number[]; r: number; text: string }[] = [];
  for (const [c, v] of pairs.slice(from + 1)) {
    if (c === 0) {
      if (v === 'ENDSEC') break;
      ents.push({ type: v, layer: '', xs: [], ys: [], bulges: [], r: 0, text: '' });
      continue;
    }
    const e = ents[ents.length - 1];
    if (c === 8) e.layer = v;
    if (c === 10) e.xs.push(+v);
    if (c === 20) e.ys.push(+v);
    if (c === 42) e.bulges.push(+v);
    if (c === 40) e.r = +v;
    if (c === 1) e.text = v;
  }
  return { insunits: after('$INSUNITS'), ents, pairs };
}
const span = (a: number[]) => Math.max(...a) - Math.min(...a);

describe('cutting profiles', () => {
  it('finds the outline of a board', () => {
    const { items, warnings } = only(board());
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('Side');
    expect(items[0].thickness).toBeCloseTo(0.75, 6);
    expect(layers(items[0])).toEqual(['CUT_OUTER']);
    expect(items[0].paths[0].points).toHaveLength(4);
    expect(Math.abs(signedArea(items[0].paths[0].points))).toBeCloseTo(288, 6);
    expect(warnings).toEqual([]);
  });

  it('tells a hole through the board from a pocket, with its depth', () => {
    const g = board();
    recess(g, rect(2, 2, 4, 4, 0.75), 0.75);
    recess(g, rect(12, 2, 4, 4, 0.75), 0.25);
    const { items, warnings } = only(g);
    expect(layers(items[0])).toEqual(['CUT_INNER', 'CUT_OUTER', 'POCKET']);
    expect(items[0].paths.find((p) => p.layer === 'POCKET')!.depth).toBeCloseTo(0.25, 6);
    expect(warnings).toEqual([]);
  });

  it('follows a hole through the floor of a pocket', () => {
    const g = board();
    recess(g, rect(4, 2, 8, 8, 0.75), 0.25);
    recess(g, rect(6, 4, 2, 2, 0.5), 0.5);
    expect(layers(only(g).items[0])).toEqual(['CUT_INNER', 'CUT_OUTER', 'POCKET']);
  });

  it('never asks to cut out a drawn shape or a raised block', () => {
    const drawn = board();
    drawn.mesh.addPolygon(rect(4, 2, 5, 5, 0.75));
    expect(layers(only(drawn).items[0])).toEqual(['CUT_OUTER', 'MARK']);
    const raised = board();
    recess(raised, rect(4, 2, 5, 5, 0.75), -1);
    const r = only(raised);
    expect(layers(r.items[0])).not.toContain('CUT_INNER');
    // picking the top face itself shows the block, marked and explained
    const top = topOf(raised)[0];
    const t = collectProfiles({ faces: { group: raised, ids: [top.id] } });
    expect(layers(t.items[0])).toEqual(['CUT_OUTER', 'MARK']);
    expect(t.warnings.join()).toMatch(/raised/);
  });

  it('keeps true size and squares up a part that is moved and turned', () => {
    const g = board();
    g.matrix.copy(new Matrix4().makeRotationZ(0.5).premultiply(new Matrix4().makeRotationX(1.1)).premultiply(new Matrix4().makeTranslation(30, -7, 4)));
    const d = readDXF(exportProfileDXF(only(g), { unit: 'in' }));
    expect(span(d.ents[0].xs)).toBeCloseTo(24, 5);
    expect(span(d.ents[0].ys)).toBeCloseTo(12, 5);
  });

  it('shows a mirrored part mirrored', () => {
    const make = (mirror: boolean) => {
      const g = board();
      recess(g, rect(1, 1, 4, 4, 0.75), 0.25);
      if (mirror) g.matrix.makeScale(-1, 1, 1);
      const it = only(g).items[0];
      const outer = it.paths.find((p) => p.layer === 'CUT_OUTER')!.points;
      const pocket = it.paths.find((p) => p.layer === 'POCKET')!.points;
      return (['x', 'y'] as const).map((a) => +(Math.min(...pocket.map((p) => p[a])) - Math.min(...outer.map((p) => p[a]))).toFixed(5));
    };
    expect(make(false)).toEqual([1, 1]);
    // same corner of the board, other hand: one distance changes, not both (that would be a rotation)
    expect(make(true)).toEqual([1, 7]);
  });

  it('exports whole groups, skips hidden and tag-hidden parts, and refuses an empty model', () => {
    const doc = new WorkbenchDocument();
    const a = board(doc, 'A');
    const b = board(doc, 'B');
    const c = board(doc, 'C');
    b.hidden = true;
    c.tag = 'Off';
    const visible = { isTagVisible: (t: string) => t !== 'Off' };
    expect(collectProfiles({ groups: [doc.root] }, visible).items.map((i) => i.name)).toEqual(['A']);
    a.hidden = true;
    expect(() => collectProfiles({ groups: [doc.root] }, visible)).toThrow(/no visible faces/);
  });

  it('looks at flat shapes drawn on the ground from above, not mirrored', () => {
    const doc = new WorkbenchDocument();
    const f = doc.root.mesh.addPolygon([V(0, 0, 0), V(10, 0, 0), V(0, 4, 0)])!;
    expect(doc.root.mesh.normal(f).z).toBeLessThan(0);
    const pts = collectProfiles({ faces: { group: doc.root, ids: [f.id] } }).items[0].paths[0].points;
    const corner = pts.find((p) => pts.every((q) => q === p || Math.abs(q.x - p.x) < 1e-6 || Math.abs(q.y - p.y) < 1e-6))!;
    expect(Math.max(...pts.map((p) => p.x)) - corner.x).toBeCloseTo(10, 6);
    expect(Math.max(...pts.map((p) => p.y)) - corner.y).toBeCloseTo(4, 6);
  });

  it('keeps coplanar selected faces in position', () => {
    const doc = new WorkbenchDocument();
    const m = doc.root.mesh;
    const ids = [m.addPolygon(rect(0, 0, 4, 4))!.id, m.addPolygon(rect(10, 0, 4, 4))!.id];
    const set = collectProfiles({ faces: { group: doc.root, ids } });
    expect(set.items).toHaveLength(1);
    const d = readDXF(exportProfileDXF(set, { unit: 'in' }));
    expect(span(d.ents.flatMap((e) => e.xs))).toBeCloseTo(14, 6);
  });
});

describe('arc recovery', () => {
  const flat = (p: Vector3[]) => p.map((v) => new Vector2(v.x, v.y));
  it('turns the segments of a circle back into a circle, and leaves polygons alone', () => {
    const c = fitShape(flat(ring(3, 4, 2)), true);
    expect(c.kind).toBe('circle');
    if (c.kind === 'circle') expect([c.c.x, c.c.y, c.r].map((v) => +v.toFixed(9))).toEqual([3, 4, 2]);
    expect(fitShape(flat(ring(3, 4, 2, 8)), true)).toMatchObject({ kind: 'path' });
    expect(fitShape(flat(ring(3, 4, 2)), true, false)).toMatchObject({ kind: 'path' });
  });
});

describe('DXF and SVG files', () => {
  const plate = () => {
    const g = board();
    recess(g, ring(6, 6, 2, 24, 0.75), 0.75);
    return only(g);
  };

  it('states the unit and scales by exactly 25.4', () => {
    const inch = readDXF(exportProfileDXF(plate(), { unit: 'in' }));
    const mm = readDXF(exportProfileDXF(plate(), { unit: 'mm' }));
    expect([inch.insunits, mm.insunits]).toEqual(['1', '4']);
    const size = (d: typeof inch) => [span(d.ents.find((e) => e.layer === 'CUT_OUTER')!.xs), d.ents.find((e) => e.type === 'CIRCLE')!.r];
    expect(size(inch)[0]).toBeCloseTo(24, 6);
    expect(size(inch)[1]).toBeCloseTo(2, 5);
    expect(size(mm)[0]).toBeCloseTo(609.6, 5);
    expect(size(mm)[1]).toBeCloseTo(50.8, 4);
  });

  it('writes straight segments when asked', () => {
    const d = readDXF(exportProfileDXF(plate(), { unit: 'in', arcs: false }));
    expect(d.ents.map((e) => [e.type, e.xs.length])).toEqual([['LWPOLYLINE', 4], ['LWPOLYLINE', 24]]);
  });

  it('writes a rounded end as an arc with the right bulge and overall size', () => {
    const doc = new WorkbenchDocument();
    const end = Array.from({ length: 13 }, (_, i) => V(10 + 3 * Math.sin((Math.PI * i) / 12), 3 - 3 * Math.cos((Math.PI * i) / 12), 0));
    const f = doc.root.mesh.addPolygon([V(0, 0, 0), ...end, V(0, 6, 0)])!;
    const set = collectProfiles({ faces: { group: doc.root, ids: [f.id] } });
    const d = readDXF(exportProfileDXF(set, { unit: 'in' })).ents[0];
    expect(d.xs).toHaveLength(4);
    expect(d.bulges).toHaveLength(1);
    expect(d.bulges[0]).toBeCloseTo(1, 4); // a half circle
    const svg = exportProfileSVG(set, { unit: 'in' });
    expect(svg).toContain('width="13in" height="6in" viewBox="0 0 13 6"');
    expect(svg).toMatch(/A3 3 0 [01] 0 10 0/);
  });

  it('SVG has a physical size that matches its viewBox, named layers and escaped notes', () => {
    const doc = new WorkbenchDocument();
    const g = board(doc, 'Top & <left>');
    recess(g, rect(2, 2, 4, 4, 0.75), 0.25);
    const svg = exportProfileSVG(only(g), { unit: 'mm', notes: true });
    expect(svg).toMatch(/width="609.6mm" height="[\d.]+mm" viewBox="0 0 609.6 /);
    expect(svg).toContain('id="CUT_OUTER"');
    expect(svg).toContain('id="POCKET_6_35MM"');
    expect(svg).toContain('Top &amp; &lt;left&gt;');
  });

  it('spaces parts apart and keeps DXF text to one ASCII line', () => {
    const doc = new WorkbenchDocument();
    board(doc, 'A\nB é');
    board(doc, 'C');
    const d = readDXF(exportProfileDXF(collectProfiles({ groups: [doc.root] }), { unit: 'in', notes: true }));
    const [a, b] = d.ents.filter((e) => e.layer === 'CUT_OUTER');
    expect(Math.min(...b.xs) - Math.max(...a.xs)).toBeCloseTo(1, 6);
    expect(d.ents.find((e) => e.type === 'TEXT')!.text).toBe('P1 A B \\U+00E9');
    const handles = d.pairs.filter(([c]) => c === 5).map(([, v]) => v);
    expect(new Set(handles).size).toBe(handles.length);
  });
});
