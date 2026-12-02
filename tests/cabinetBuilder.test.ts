import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Box3, Vector3 } from 'three';
import { WorkbenchDocument } from '../src/core/document';
import { CABINET_DEFAULTS, CabinetRecipe, buildCabinetInto, cabinetParts, insertCabinet, recipeOf, validateCabinet } from '../src/core/cabinetBuilder';
import { collectRows } from '../addons/cutlist';

const rowsOf = (doc: WorkbenchDocument) => collectRows({ doc, THREE } as never);
const box = (p: { at: number[]; size: number[] }) => new Box3(new Vector3(...p.at), new Vector3(p.at[0] + p.size[0], p.at[1] + p.size[1], p.at[2] + p.size[2]));

/** No two parts share volume (touching faces are fine). */
function overlaps(parts: { name: string; at: number[]; size: number[] }[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const a = box(parts[i]);
      const b = box(parts[j]);
      const ix = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
      const iy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
      const iz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);
      if (ix > 1e-9 && iy > 1e-9 && iz > 1e-9) out.push(`${parts[i].name} / ${parts[j].name}`);
    }
  return out;
}

describe('Cabinet Builder recipes', () => {
  for (const type of ['base', 'wall', 'tall'] as const) {
    it(`a default ${type} cabinet has no overlapping parts and the right outside size`, () => {
      const r = CABINET_DEFAULTS[type];
      expect(validateCabinet(r)).toEqual([]);
      const parts = cabinetParts(r);
      expect(overlaps(parts)).toEqual([]);
      const carcass = new Box3();
      for (const p of parts) if (!p.name.includes('door') && p.name !== 'Door') carcass.union(box(p));
      expect(carcass.min.x).toBeCloseTo(0);
      expect(carcass.max.x).toBeCloseTo(r.width);
      expect(carcass.max.y).toBeCloseTo(r.depth);
      expect(carcass.max.z).toBeCloseTo(r.height);
      expect(carcass.min.z).toBeCloseTo(0);
    });
  }

  it('a 24" base cabinet: exact part sizes a shop would cut', () => {
    const parts = cabinetParts(CABINET_DEFAULTS.base);
    const p = (n: string) => parts.find((x) => x.name === n)!;
    expect(p('Left side').size).toEqual([0.75, 24, 30.5]); // 34.5 - 4" toe kick
    expect(p('Bottom').size).toEqual([22.5, 23.75, 0.75]); // between sides, in front of the 1/4" back
    expect(p('Back').size).toEqual([22.5, 0.25, 30.5]);
    expect(p('Front stretcher').size).toEqual([22.5, 4, 0.75]);
    expect(parts.some((x) => x.name === 'Top')).toBe(false);
    expect(p('Shelf').size[0]).toBeCloseTo(22.5 - 1 / 16);
    expect(p('Door').size[0]).toBeCloseTo(24 - 0.125);
    expect(p('Door').size[2]).toBeCloseTo(30.5 - 0.125);
    expect(p('Toe kick').at[1]).toBe(3); // set back 3"
    expect(p('Back').stock).toBe('1/4" plywood');
    expect(p('Left side').stock).toBe('3/4" plywood');
  });

  it('two doors split the width with a gap between them', () => {
    const r: CabinetRecipe = { ...CABINET_DEFAULTS.wall, width: 30, reveal: 0.125 };
    const doors = cabinetParts(r).filter((p) => p.component === 'Door');
    expect(doors).toHaveLength(2);
    expect(doors[0].size[0]).toBeCloseTo((30 - 0.125 - 0.125) / 2);
    expect(doors[1].at[0] - (doors[0].at[0] + doors[0].size[0])).toBeCloseTo(0.125);
    expect(doors[1].at[0] + doors[1].size[0]).toBeCloseTo(30 - 0.0625);
  });

  it('refuses impossible numbers with a readable reason', () => {
    expect(validateCabinet({ ...CABINET_DEFAULTS.base, width: 2 })[0]).toMatch(/Width must be at least/);
    expect(validateCabinet({ ...CABINET_DEFAULTS.base, shelves: 40 })[0]).toMatch(/shelves don't fit/);
    expect(validateCabinet({ ...CABINET_DEFAULTS.base, height: 5 }).join(' ')).toMatch(/Height is too small/);
    expect(validateCabinet({ ...CABINET_DEFAULTS.base, depth: 0 })[0]).toMatch(/Depth must be more than 0/);
    const doc = new WorkbenchDocument();
    expect(() => doc.transact('x', () => insertCabinet(doc, { ...CABINET_DEFAULTS.base, width: 1 }))).toThrow(/Width/);
    expect(doc.root.children).toHaveLength(0);
  });
});

describe('Cabinet Builder in a model', () => {
  it('builds named parts, components and a cut list grouped by stock', () => {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Cabinet', () => insertCabinet(doc, CABINET_DEFAULTS.base));
    expect(cab.name).toBe('Base cabinet 24 × 24 × 34 1/2');
    const by = (n: string) => cab.children.find((g) => g.name === n)!;
    expect(by('Left side').componentId).toBe(by('Right side').componentId);
    expect(by('Front stretcher').componentId).toBe(by('Back stretcher').componentId);
    expect(by('Back').componentId).toBeNull();
    const rows = rowsOf(doc);
    const side = rows.find((r) => r.name === 'Side')!;
    expect(side.qty).toBe(2);
    expect([side.t, side.w, side.l]).toEqual([0.75, 24, 30.5]);
    expect(rows.find((r) => r.name === 'Back')!.t).toBeCloseTo(0.25);
    expect(rows.reduce((n, r) => n + r.qty, 0)).toBe(cab.children.length);
  });

  it('the model has the cabinet at its real size', () => {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Cabinet', () => insertCabinet(doc, CABINET_DEFAULTS.tall, doc.root, [10, 0, 0]));
    const b = cab.worldBounds();
    expect(b.min.x).toBeCloseTo(10);
    expect(b.max.x).toBeCloseTo(34);
    expect(b.max.z).toBeCloseTo(84);
    expect(b.min.y).toBeCloseTo(-0.75); // doors hang in front
  });

  it('edit: rebuilds in place, keeps the group and its position, one undo step, no stray components', () => {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Cabinet', () => insertCabinet(doc, CABINET_DEFAULTS.base, doc.root, [5, 6, 0]));
    const comps = doc.components.length;
    const r = recipeOf(cab)!;
    expect(r.width).toBe(24);
    doc.transact('Edit Cabinet', () => buildCabinetInto(doc, cab, { ...r, width: 36, doors: 2, shelves: 2 }));
    expect(cab.worldBounds().max.x).toBeCloseTo(41);
    expect(recipeOf(cab)!.width).toBe(36);
    expect(cab.children.filter((g) => g.name.endsWith('door'))).toHaveLength(2);
    expect(doc.components.length).toBe(comps); // the old definitions were replaced, not added to
    doc.undo();
    const back = doc.findGroup(cab.id)!;
    expect(recipeOf(back)!.width).toBe(24);
    expect(back.worldBounds().max.x).toBeCloseTo(29);
  });

  it('survives save and reopen with its recipe', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Cabinet', () => insertCabinet(doc, CABINET_DEFAULTS.wall));
    const again = new WorkbenchDocument();
    again.load(doc.serialize());
    expect(recipeOf(again.root.children[0])).toEqual(CABINET_DEFAULTS.wall);
    expect(rowsOf(again)).toEqual(rowsOf(doc));
  });
});
