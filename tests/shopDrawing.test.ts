import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { WorkbenchDocument } from '../src/core/document';
import { insertCabinetDemo } from '../src/core/sampleCabinet';
import { Box3 } from 'three';
import { collectShopDrawing, collectShopParts, exportShopDrawing, pickScale } from '../src/core/shopDrawing';
import { defaultUnits } from '../src/core/units';

describe('dimensioned orthographic shop views', () => {
  it('produces a printable PDF with the exact cabinet envelope and a fixed scale', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Sample', () => insertCabinetDemo(doc));
    const info = collectShopDrawing(doc.root);
    expect(info.bounds.getSize(new Vector3()).toArray()).toEqual([24, 24, 30]);
    expect(info.scale).toBe(12);
    expect(info.edges.length).toBeGreaterThan(40);
    const pdf = new TextDecoder('latin1').decode(exportShopDrawing(doc.root, 'Cabinet demo'));
    expect(pdf).toMatch(/^%PDF-1\.4/);
    expect(pdf).toMatch(/\/Count ([5-9]|1\d)/);
    expect(pdf).toContain(String.raw`(Scale 1:12 \(print at 100%, no fit-to-page\) | Dimensions in inches)`);
    expect(pdf).toContain('(24.000 in)');
    expect(pdf).toContain('(30.000 in)');
    expect(pdf).toContain('(Cabinet demo)');
    expect(pdf).toContain('(Top - XY)');
    expect(pdf).toContain('(Front - XZ)');
    expect(pdf).toContain('(Right - YZ)');
  });

  it('uses world transforms, respects hidden groups and never alters saved project data', () => {
    const doc = new WorkbenchDocument();
    const first = doc.transact('First', () => insertCabinetDemo(doc, doc.root, [50, 20, 10]));
    const hidden = doc.transact('Hidden', () => insertCabinetDemo(doc, doc.root, [900, 0, 0]));
    hidden.hidden = true;
    const before = doc.serialize();
    const data = collectShopDrawing(doc.root);
    expect(data.bounds.min.x).toBeCloseTo(50);
    expect(data.bounds.max.x).toBeCloseTo(74);
    expect(data.bounds.min.z).toBeCloseTo(10);
    expect(data.bounds.max.z).toBeCloseTo(40);
    expect(data.edges.length).toBeGreaterThan(0);
    exportShopDrawing(doc.root);
    expect(doc.serialize()).toBe(before);
    expect(first.children).toHaveLength(6);
  });

  it('omits geometry on hidden tags when exporting from the editor', () => {
    const doc = new WorkbenchDocument();
    const visible = insertCabinetDemo(doc, doc.root, [0, 0, 0]);
    const other = insertCabinetDemo(doc, doc.root, [300, 0, 0]);
    visible.tag = 'Visible';
    other.tag = 'Hidden';
    doc.tags = [
      { name: 'Visible', visible: true },
      { name: 'Hidden', visible: false },
    ];
    const callback = (name: string) => doc.isTagVisible(name);
    const drawing = collectShopDrawing(doc.root, callback);
    expect(drawing.bounds.max.x).toBeCloseTo(24);
    expect(drawing.bounds.min.x).toBeCloseTo(0);
    expect(exportShopDrawing(doc.root, 'Tagged cabinet', callback).byteLength).toBeGreaterThan(500);
  });

  it('rejects an empty or fully hidden model instead of creating a blank drawing', () => {
    const doc = new WorkbenchDocument();
    expect(() => exportShopDrawing(doc.root)).toThrow(/no visible edges/);
    const group = doc.transact('Demo', () => insertCabinetDemo(doc));
    group.hidden = true;
    expect(() => exportShopDrawing(doc.root)).toThrow(/no visible edges/);
  });

  it('automatically chooses an appropriate printable scale for large builds', () => {
    const doc = new WorkbenchDocument();
    const box = doc.newGroup('Large shop footprint');
    const mesh = box.mesh;
    const ids = [
      mesh.newVertex(new Vector3(0, 0, 0)),
      mesh.newVertex(new Vector3(240, 0, 0)),
      mesh.newVertex(new Vector3(240, 180, 0)),
      mesh.newVertex(new Vector3(0, 180, 0)),
    ];
    mesh.addFace(ids);
    doc.root.add(box);
    const result = collectShopDrawing(doc.root);
    expect(result.scale).toBeGreaterThanOrEqual(96);
    expect(exportShopDrawing(doc.root).byteLength).toBeGreaterThan(500);
  });

  it('groups identical parts and gives each its own fixed scale', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Sample', () => insertCabinetDemo(doc));
    const parts = collectShopParts(doc.root, undefined, (g) => doc.partName(g));
    expect(parts.map((p) => [p.name, p.qty])).toEqual([['Side', 2], ['Top and bottom', 2], ['Back', 1], ['Shelf', 1]]);
    expect(parts.reduce((n, p) => n + p.qty, 0)).toBe(6);
    for (const p of parts) expect(p.material).toBe('Plywood');
  });

  it('picks the smallest standard scale that fits every view', () => {
    const box = (x: number, y: number, z: number) => new Box3(new Vector3(0, 0, 0), new Vector3(x, y, z));
    expect(pickScale(box(2, 2, 2))).toBe(1);
    expect(pickScale(box(24, 24, 30))).toBe(12);
    expect(pickScale(box(96, 48, 0.75))).toBe(48);
    expect(pickScale(box(10_000, 10, 10))).toBeGreaterThanOrEqual(256);
  });

  it('adds a title block and one fabrication sheet per unique part, in document units', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Sample', () => insertCabinetDemo(doc));
    const pdf = new TextDecoder('latin1').decode(
      exportShopDrawing(doc.root, 'Cabinet demo', undefined, { units: defaultUnits, date: '2026-12-19', partName: (g) => doc.partName(g) }),
    );
    expect(pdf).toContain('/Count 5');
    for (let i = 1; i <= 5; i++) expect(pdf).toContain(`(${i} of 5)`);
    expect(pdf).toContain('(2026-12-19)');
    expect(pdf).toContain('(Part: Side)');
    expect(pdf).toContain('(Part: Shelf)');
    expect(pdf).toContain('(Qty 2 | Material: Plywood)');
    expect(pdf).toContain(String.raw`(2' 6")`);
    expect(pdf).not.toContain('(30.000 in)');
  });
});
