import { describe, expect, it } from 'vitest';
import { type Row, type Settings, planGroup, savingsLines, stockGroups, stripsFor } from '../addons/cutlist';
import { type LayoutPart, layoutParts, placedArea } from '../src/core/cutlayout';
import { estimateStockCost, stockQuoteKey } from '../src/core/materialCost';
import { readNestingSettings } from '../src/core/nestingSettings';
import { addOffcut, bandingPlan, glueStrips, keptLeftovers, offcutsFor, planWithOffcuts, rackAfterCut, readOffcuts, writeOffcuts, type Offcut } from '../src/core/offcuts';

const SHEET = { width: 48, length: 96 };
const OPTS = { kerf: 0.125, margin: 0 };
const part = (width: number, length: number, qty = 1, canRotate = false): LayoutPart => ({ name: 'P', width, length, qty, canRotate });
const settings = (): Settings => ({ ...readNestingSettings(null), quotes: {}, meta: {}, staleDays: 30 });
const row = (name: string, material: string, t: number, w: number, l: number, qty = 1, band = 0): Row => ({ name, material, stock: '', t, w, l, qty, band, notch: null, machining: null, stale: false });
const oc = (width: number, length: number, qty = 1, material = 'Plywood', thickness = 0.75): Omit<Offcut, 'id'> => ({ material, thickness, width, length, qty });

describe('nesting on offcuts', () => {
  it('fills offcuts first and saves the sheet', () => {
    const { layout, withoutOffcuts } = planWithOffcuts([part(20, 30, 2)], SHEET, OPTS, [{ id: '1', width: 41, length: 31 }]);
    expect(withoutOffcuts.pieces).toBe(1);
    expect(layout.pieces).toHaveLength(0);
    expect(layout.offcutPieces).toHaveLength(1);
    expect(layout.offcutPieces[0].placements).toHaveLength(2);
    expect(layout.offcutPieces[0].used).toBeCloseTo(1200 / (41 * 31));
  });

  it('respects grain, kerf and the size of the offcut', () => {
    const on = (p: LayoutPart, width: number, length: number) => planWithOffcuts([p], SHEET, OPTS, [{ id: '1', width, length }]).layout.offcutPieces.length;
    expect(on(part(10, 20), 20, 10)).toBe(0);
    expect(on(part(10, 20, 1, true), 20, 10)).toBe(1);
    expect(on(part(10, 20), 10, 20)).toBe(1);
    expect(planWithOffcuts([part(10, 20, 2)], SHEET, OPTS, [{ id: '1', width: 20, length: 20 }]).layout.offcutPieces[0].placements).toHaveLength(1);
  });

  it('never buys more stock because of offcuts, over many random jobs', () => {
    let seed = 7;
    const rnd = (a: number, b: number) => a + ((seed = (seed * 16807) % 2147483647) / 2147483647) * (b - a);
    for (let k = 0; k < 150; k++) {
      const parts = Array.from({ length: 12 }, () => part(rnd(4, 30), rnd(6, 60), 1 + Math.floor(rnd(0, 3)), k % 2 === 0));
      const offcuts = Array.from({ length: 5 }, (_, i) => ({ id: String(i), width: rnd(5, 30), length: rnd(10, 60) }));
      const { layout, withoutOffcuts } = planWithOffcuts(parts, SHEET, OPTS, offcuts);
      expect(layout.pieces.length).toBeLessThanOrEqual(withoutOffcuts.pieces);
      const all = [...layout.offcutPieces.map((p) => ({ p, w: p.offcut.width, l: p.offcut.length })), ...layout.pieces.map((p) => ({ p, w: 48, l: 96 }))];
      expect(all.reduce((n, x) => n + x.p.placements.length, 0)).toBe(parts.reduce((n, p) => n + p.qty, 0));
      for (const { p, w, l } of all) {
        // parts and leftovers together never exceed the piece they came from
        const area = p.placements.reduce((a, x) => a + placedArea(x), 0) + p.leftovers.reduce((a, x) => a + x.width * x.length, 0);
        expect(area).toBeLessThanOrEqual(w * l + 1e-6);
        for (const x of p.placements) expect(x.x + x.width <= w + 1e-6 && x.y + x.length <= l + 1e-6).toBe(true);
      }
    }
  });

  it('a long offcut can take a part that new stock can’t', () => {
    const { layout, withoutOffcuts } = planWithOffcuts([part(10, 110)], SHEET, OPTS, [{ id: '1', width: 12, length: 120 }]);
    expect(withoutOffcuts.unplaced).toBe(1);
    expect(layout.tooBig).toHaveLength(0);
  });
});

describe('the offcut rack', () => {
  it('survives saving and drops damaged entries', () => {
    const rack = addOffcut(addOffcut([], oc(12, 30)), oc(10, 40, 2, 'MDF'));
    expect(readOffcuts(JSON.parse(JSON.stringify(writeOffcuts(rack))))).toEqual(rack);
    expect(readOffcuts({ offcuts: [oc(12, 30), { ...oc(12, 30), width: -1 }, { ...oc(1, 1), qty: 1.5 }, null, 'x'] })).toHaveLength(1);
    expect(readOffcuts('junk')).toEqual([]);
    expect(() => addOffcut([], oc(0, 30))).toThrow(/above 0/);
  });

  it('puts the same size on one line and matches material and thickness', () => {
    const rack = addOffcut(addOffcut([], oc(12, 30)), oc(12, 30, 2, ' plywood '));
    expect(rack).toMatchObject([{ qty: 3 }]);
    expect(offcutsFor(rack, 'PLYWOOD', 0.75)).toHaveLength(3);
    expect(offcutsFor(rack, 'Plywood', 0.5)).toHaveLength(0);
    expect(offcutsFor(rack, 'MDF', 0.75)).toHaveLength(0);
  });

  it('after a cut, used offcuts are gone and useful leftovers are added', () => {
    const rack = addOffcut(addOffcut([], oc(20, 30, 2)), oc(5, 13));
    const { layout } = planWithOffcuts([part(20, 14)], SHEET, OPTS, offcutsFor(rack, 'Plywood', 0.75));
    const next = rackAfterCut(rack, [{ material: 'Plywood', thickness: 0.75, layout }], { width: 3, length: 12 });
    expect(next.map((o) => [o.width, o.length, o.qty])).toEqual([[20, 30, 1], [5, 13, 1], [20, 15.875, 1]]);
    expect(rack[0].qty).toBe(2); // the old rack is untouched, so the cut can be undone
    expect(rackAfterCut(rack, [{ material: 'Plywood', thickness: 0.75, layout }], { width: 3, length: 16 })).toHaveLength(2);
  });

  it('keeps full-width ends of narrow boards', () => {
    const lay = layoutParts([part(1.5, 30)], { width: 1.5, length: 96 }, OPTS);
    expect(keptLeftovers(lay, { width: 3, length: 12 })).toEqual([{ width: 1.5, length: 65.875 }]);
  });

  it('reports savings only when there are any, and money only with a price', () => {
    const s = settings();
    const rows = [row('Door', 'Plywood', 0.75, 20, 30)];
    const groups = stockGroups(rows, s, String);
    const rack = addOffcut([], oc(20, 30));
    const plans = groups.map((g) => planGroup(g, s, rack));
    expect(savingsLines(groups, plans, s)).toEqual(['Plywood 0.75: 1 part from 1 offcut, 1 sheet fewer to buy (no price entered)']);
    s.quotes[stockQuoteKey(groups[0].key, 'sheet', 48, 96)] = { amount: 62.5, unit: 'piece' };
    expect(savingsLines(groups, plans, s)[0]).toContain('saving $62.50');
    const more = stockGroups([...rows, row('Side', 'Plywood', 0.75, 24, 60)], s, String);
    expect(savingsLines(more, more.map((g) => planGroup(g, s, rack)), s)[0]).toContain('same amount');
    s.useOffcuts = false;
    expect(savingsLines(groups, groups.map((g) => planGroup(g, s, rack)), s)).toEqual([]);
  });
});

describe('glue-ups', () => {
  const glue = { enabled: true, jointing: 0.0625, oversize: 0.5, minStrip: 1.5 };

  it('strips glue up to the oversize panel after jointing', () => {
    const x = glueStrips({ width: 20, length: 40 }, 7.25, glue)!;
    expect(x.count).toBe(3);
    expect(x.count * (x.width - 2 * glue.jointing)).toBeCloseTo(20.5);
    expect(x.width).toBeLessThanOrEqual(7.25);
    expect(x.length).toBe(40.5);
    expect(glueStrips({ width: 7, length: 40 }, 7.25, glue)).toBeNull();
    expect(glueStrips({ width: 20, length: 40 }, 7.25, { ...glue, minStrip: 7.2 })).toBeNull();
    expect(glueStrips({ width: 20, length: 40 }, 0.1, glue)).toBeNull();
  });

  it('plans a wide solid-wood panel on boards, not sheets', () => {
    const s = { ...settings(), glue };
    const [g] = stockGroups([row('Table top', 'Oak', 0.75, 24, 48), row('Leg', 'Oak', 0.75, 3, 28, 4)], s, String);
    expect(g.kind).toBe('board');
    const { layout } = planGroup(g, s);
    expect(layout.tooBig).toEqual([]);
    const n = stripsFor(g, g.rows[0], s)!.count;
    expect(layout.pieces.flatMap((p) => p.placements).filter((p) => p.name === 'Table top strip')).toHaveLength(n);
    expect(stockGroups(g.rows, settings(), String)[0].kind).toBe('sheet');
    const [steel] = stockGroups([row('Plate', 'Steel', 0.25, 14, 20)], s, String);
    expect(stripsFor({ ...steel, width: 7 }, steel.rows[0], s)).toBeNull();
  });
});

it('edge banding: allowance and rolls for each material and edge width', () => {
  const rows = [row('A', 'Plywood', 0.75, 10, 24, 2, 120), row('B', 'Plywood', 0.75, 5, 5, 1, 60), row('C', 'MDF', 0.5, 5, 5, 1, 12), row('D', 'MDF', 0.5, 5, 5)];
  const [ply, mdf] = bandingPlan(rows, 10, 25);
  expect(ply.net).toBeCloseTo(25);
  expect(ply.buy).toBeCloseTo(27.5);
  expect(ply.rolls).toBe(2);
  expect(mdf).toMatchObject({ net: 1, rolls: 1 });
  expect(bandingPlan(rows, 0, 25)[0].rolls).toBe(1);
});

it('stock fully covered by offcuts needs no price for a complete estimate', () => {
  const line = { key: 'a', label: 'A', count: 0, unitPrice: null, unplaced: 0 };
  expect(estimateStockCost([line, { ...line, count: 2, unitPrice: 10 }]).grandTotal).toBe(20);
  expect(estimateStockCost([{ ...line, count: 1 }]).grandTotal).toBeNull();
  expect(estimateStockCost([{ ...line, unplaced: 1 }]).grandTotal).toBeNull();
});
