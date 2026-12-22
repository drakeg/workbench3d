import { describe, expect, it } from 'vitest';
import { WorkbenchDocument } from '../src/core/document';
import {
  RV_BLOCKS,
  RV_TEMPLATES,
  insertRvBlock,
  insertRvFloorPlan,
  resizeRvBlock,
  rvBlockKind,
  rvBlockSize,
} from '../src/core/rvLayout';

const blocksOf = (doc: WorkbenchDocument) => [...doc.root.walk()].filter((g) => rvBlockKind(g) && rvBlockKind(g) !== 'floor');

describe('RV layout (WB-006)', () => {
  it('inserts a block at its default size as a component instance', () => {
    const doc = new WorkbenchDocument();
    const g = doc.transact('add', () => insertRvBlock(doc, 'refrigerator', { at: [10, 5, 0] }));
    expect(rvBlockKind(g)).toBe('refrigerator');
    expect(rvBlockSize(g)).toEqual({ width: 24, depth: 24, height: 60 });
    expect(g.componentId).not.toBeNull();
    expect(g.matrix.elements[12]).toBe(10);
  });

  it('reuses one component for blocks of the same kind and size', () => {
    const doc = new WorkbenchDocument();
    const a = doc.transact('a', () => insertRvBlock(doc, 'dinette-bench'));
    const b = doc.transact('b', () => insertRvBlock(doc, 'dinette-bench', { at: [40, 0, 0] }));
    const c = doc.transact('c', () => insertRvBlock(doc, 'dinette-bench', { size: { width: 22 } }));
    expect(b.componentId).toBe(a.componentId);
    expect(c.componentId).not.toBe(a.componentId);
  });

  it('resizing one copy resizes every copy; make unique first resizes only one', () => {
    const doc = new WorkbenchDocument();
    const a = doc.transact('a', () => insertRvBlock(doc, 'bunk'));
    const b = doc.transact('b', () => insertRvBlock(doc, 'bunk', { at: [0, 0, 40] }));
    doc.transact('resize', () => resizeRvBlock(doc, a, { depth: 80 }));
    expect(rvBlockSize(b).depth).toBe(80);
    expect(b.matrix.elements[14]).toBe(40); // keeps its own position
    doc.transact('unique', () => {
      doc.makeUnique(b);
      resizeRvBlock(doc, b, { width: 30 });
    });
    expect(rvBlockSize(b).width).toBe(30);
    expect(rvBlockSize(a).width).toBe(28);
  });

  it('rejects invalid sizes without changing geometry', () => {
    const doc = new WorkbenchDocument();
    const g = doc.transact('a', () => insertRvBlock(doc, 'range'));
    expect(resizeRvBlock(doc, g, { width: 0 })).toBe(false);
    expect(resizeRvBlock(doc, g, { height: Number.NaN })).toBe(false);
    expect(rvBlockSize(g).width).toBe(RV_BLOCKS.range.width);
    expect(() => insertRvBlock(doc, 'range', { size: { depth: -1 } })).toThrow();
  });

  it('undo and redo restore a resize', () => {
    const doc = new WorkbenchDocument();
    const g = doc.transact('a', () => insertRvBlock(doc, 'wardrobe'));
    const id = g.id;
    doc.transact('resize', () => resizeRvBlock(doc, g, { height: 80 }));
    doc.undo();
    expect(rvBlockSize(doc.findGroup(id)!).height).toBe(72);
    doc.redo();
    expect(rvBlockSize(doc.findGroup(id)!).height).toBe(80);
  });

  it('measures size from geometry, so manual push/pull edits are reported', () => {
    const doc = new WorkbenchDocument();
    const g = doc.transact('a', () => insertRvBlock(doc, 'sofa'));
    const top = [...g.mesh.faces.values()].find((f) => g.mesh.normal(f).z > 0.99)!;
    doc.transact('pull', () => g.mesh.pushPull(top.id, 4));
    expect(rvBlockSize(g).height).toBe(36);
  });

  for (const t of RV_TEMPLATES) {
    it(`template "${t.name}" keeps every block on the footprint`, () => {
      const doc = new WorkbenchDocument();
      const plan = doc.transact('plan', () => insertRvFloorPlan(doc, t.id));
      const floor = plan.children.find((c) => rvBlockKind(c) === 'floor')!;
      expect(rvBlockSize(floor)).toEqual({ width: t.length, depth: t.width, height: t.floorThickness });
      const blocks = plan.children.filter((c) => c !== floor);
      expect(blocks.length).toBe(t.blocks.length);
      for (const b of blocks) {
        const s = rvBlockSize(b);
        const [x, y, z] = [b.matrix.elements[12], b.matrix.elements[13], b.matrix.elements[14]];
        expect(z).toBe(0);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + s.width).toBeLessThanOrEqual(t.length + 1e-6);
        expect(y + s.depth).toBeLessThanOrEqual(t.width + 1e-6);
      }
    });
  }

  it('a custom footprint clamps blocks inside it', () => {
    const doc = new WorkbenchDocument();
    const plan = doc.transact('plan', () => insertRvFloorPlan(doc, 'trailer-24', { length: 200, width: 84 }));
    for (const b of plan.children) {
      const s = rvBlockSize(b);
      if (rvBlockKind(b) === 'floor') continue;
      expect(b.matrix.elements[12] + s.width).toBeLessThanOrEqual(200 + 1e-6);
      expect(b.matrix.elements[13] + s.depth).toBeLessThanOrEqual(84 + 1e-6);
    }
  });

  it('save → reopen keeps kinds, sizes, shared components and editability', () => {
    const doc = new WorkbenchDocument();
    doc.transact('plan', () => insertRvFloorPlan(doc, 'trailer-24'));
    const reopened = new WorkbenchDocument();
    reopened.load(JSON.stringify(doc.toJSON()));
    const before = blocksOf(doc).map((g) => [rvBlockKind(g), rvBlockSize(g)]);
    const after = blocksOf(reopened);
    expect(after.map((g) => [rvBlockKind(g), rvBlockSize(g)])).toEqual(before);
    const benches = after.filter((g) => rvBlockKind(g) === 'dinette-bench');
    expect(benches.length).toBe(2);
    expect(benches[0].componentId).toBe(benches[1].componentId);
    reopened.transact('resize', () => resizeRvBlock(reopened, benches[0], { width: 24 }));
    expect(rvBlockSize(benches[1]).width).toBe(24);
  });

  it('one plan insert is one undo step', () => {
    const doc = new WorkbenchDocument();
    doc.transact('plan', () => insertRvFloorPlan(doc, 'van-19'));
    expect(doc.root.children.length).toBe(1);
    doc.undo();
    expect(doc.root.children.length).toBe(0);
  });
});
