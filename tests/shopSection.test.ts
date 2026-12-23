import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { WorkbenchDocument } from '../src/core/document';
import { insertCabinetDemo } from '../src/core/sampleCabinet';
import { collectShopDrawing, exportShopDrawing, sectionTrace } from '../src/core/shopDrawing';

const print = (doc: WorkbenchDocument) => new TextDecoder('latin1').decode(
  exportShopDrawing(doc.root, 'T', (t) => doc.isTagVisible(t), { date: '2026-01-01', section: doc.sections.find((s) => s.active) ?? null }),
);

function cabinet() {
  const doc = new WorkbenchDocument();
  doc.transact('Demo', () => insertCabinetDemo(doc));
  doc.transact('Section', () => doc.sections.push({ id: doc.nextItemId++, point: [3, 4, 10], normal: [0, 0, 1], active: true }));
  return doc;
}

describe('WB-020 section in printed views', () => {
  it('cuts away the side the normal points to and keeps the origin, scale and envelope', () => {
    const doc = cabinet();
    const whole = collectShopDrawing(doc.root);
    const cut = collectShopDrawing(doc.root, undefined, doc.sections[0]);
    expect(cut.bounds).toEqual(whole.bounds);
    expect(cut.scale).toBe(whole.scale);
    expect(Math.max(...cut.edges.flatMap((e) => [e.start.z, e.end.z]))).toBeCloseTo(10, 6);
    expect(cut.cut.length).toBeGreaterThan(0);
    for (const e of cut.cut) for (const p of [e.start, e.end]) expect(p.z).toBeCloseTo(10, 6);
    const other = collectShopDrawing(doc.root, undefined, { point: [0, 0, 10], normal: [0, 0, -1] });
    expect(Math.min(...other.edges.flatMap((e) => [e.start.z, e.end.z]))).toBeCloseTo(10, 6);
  });

  it('outlines a cut box exactly, and leaves a box that only touches the plane whole', () => {
    const doc = new WorkbenchDocument();
    const g = doc.newGroup('Box');
    const at = (z: number) => [[0, 0], [4, 0], [4, 6], [0, 6]].map(([x, y]) => g.mesh.newVertex(new Vector3(x, y, z)));
    const [lo, hi] = [at(0), at(8)];
    g.mesh.addFace([...lo].reverse());
    g.mesh.addFace(hi);
    for (let i = 0; i < 4; i++) g.mesh.addFace([lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i]]);
    doc.root.add(g);
    const total = (z: number) => collectShopDrawing(doc.root, undefined, { point: [0, 0, z], normal: [0, 0, 1] });
    expect(total(3).cut.reduce((n, e) => n + e.start.distanceTo(e.end), 0)).toBeCloseTo(20, 6);
    expect(total(8).cut).toHaveLength(0);
    expect(total(8).edges).toHaveLength(12);
    expect(() => total(-1)).toThrow(/cuts away the whole model/);
  });

  it('marks the plane only in views that see it edge-on', () => {
    const { bounds } = collectShopDrawing(cabinet().root);
    const s = { point: [3, 4, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    expect(sectionTrace(s, bounds, 'x', 'y')).toBeNull();
    const trace = sectionTrace(s, bounds, 'x', 'z')!;
    expect(trace.map((p) => p[1])).toEqual([10, 10]);
    expect(trace.map((p) => p[0]).sort((a, b) => a - b)).toEqual([bounds.min.x, bounds.max.x]);
    expect(sectionTrace({ point: [3, 4, 1000], normal: [0, 0, 1] }, bounds, 'x', 'z')).toBeNull();
  });

  it('prints the same after save and reopen, and follows toggle, undo and delete', () => {
    const doc = cabinet();
    const cut = print(doc);
    expect(cut).toContain('(Section cut at Z = 10.000 in, +Z side removed');
    const again = new WorkbenchDocument();
    again.load(doc.serialize());
    expect(print(again)).toBe(cut);
    doc.transact('Toggle', () => (doc.sections[0].active = false));
    expect(print(doc)).not.toContain('Section cut');
    doc.undo();
    expect(print(doc)).toBe(cut);
    doc.transact('Delete', () => doc.deleteSections(new Set([doc.sections[0].id])));
    expect(print(doc)).not.toContain('Section cut');
  });
});
