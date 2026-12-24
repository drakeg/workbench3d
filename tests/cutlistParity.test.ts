import { Vector3 } from 'three';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildPdf, collectRows, layoutGroup, stockGroups, type Settings } from '../addons/cutlist';
import { layoutParts, placedArea, placementOutline } from '../src/core/cutlayout';
import { exportCutListCsv } from '../src/core/cutlistCsv';
import { cutListCells, precisionNote } from '../src/core/cutlistTable';
import { WorkbenchDocument, type Group } from '../src/core/document';
import { estimateStockCost } from '../src/core/materialCost';
import { readNestingSettings } from '../src/core/nestingSettings';
import { findNotch } from '../src/core/notch';
import { formatEditableLength, formatLength, parseLength, type UnitSettings } from '../src/core/units';

const RECT = (w: number, l: number): [number, number][] => [[0, 0], [w, 0], [w, l], [0, l]];
const ELL = (w: number, l: number, nw: number, nl: number): [number, number][] => [[0, 0], [w, 0], [w, l - nl], [w - nw, l - nl], [w - nw, l], [0, l]];

function plate(doc: WorkbenchDocument, name: string, outline: [number, number][], t: number, material = 'Plywood', parent: Group = doc.root): Group {
  const g = doc.newGroup(name);
  const [lo, hi] = [0, t].map((z) => outline.map(([x, y]) => g.mesh.newVertex(new Vector3(x, y, z))));
  g.mesh.addFace([...lo].reverse());
  g.mesh.addFace(hi);
  outline.forEach((_, i) => { const j = (i + 1) % outline.length; g.mesh.addFace([lo[i], lo[j], hi[j], hi[i]]); });
  g.attributes.material = material;
  parent.add(g);
  return g;
}

const settings = (): Settings => ({ ...readNestingSettings(null), quotes: {}, meta: {}, staleDays: 30 });
const imperial: UnitSettings = { system: 'imperial', fraction: 16, mmDecimals: 0 };
const metric: UnitSettings = { system: 'metric', fraction: 16, mmDecimals: 2 };
/** Text as the PDF stores it. */
const pdfString = (s: string) => `(${s.replace(/×/g, 'x').replace(/[()\\]/g, (c) => `\\${c}`)})`;

describe('WB-019 cut list, PDF and CSV parity', () => {
  const doc = new WorkbenchDocument();
  plate(doc, 'Shelf', RECT(11.125, 30.1875), 0.75);
  plate(doc, 'Shelf', RECT(11.125, 30.1875), 0.75);
  plate(doc, 'Spline', RECT(0.1875, 24), 0.125);
  plate(doc, 'Long rail', RECT(3.5, 131.9375), 0.75);
  plate(doc, 'Corner', ELL(24, 36, 12, 18), 0.75);
  const rows = collectRows({ doc, THREE });

  for (const [name, units, spline] of [['fractions', imperial, ['1/8"', '3/16"']], ['millimetres', metric, ['3.18 mm', '4.76 mm']]] as const) {
    it(`prints the same quantities and sizes everywhere in ${name}`, () => {
      const f = (n: number) => formatLength(n, units);
      const s = settings();
      const groups = stockGroups(rows, s, f);
      const layouts = groups.map((g) => layoutGroup(g, s));
      const pdf = new TextDecoder('latin1').decode(buildPdf(groups, layouts, rows, s, f, 'Test', precisionNote(units)));
      const csv = exportCutListCsv(rows, estimateStockCost([]), f, precisionNote(units)).split('\n');
      expect(rows.map((r) => r.qty).reduce((a, b) => a + b)).toBe(5);
      rows.forEach((r, i) => {
        const c = cutListCells(r, f);
        for (const text of [c.t, c.w, c.l, c.boardFeet]) expect(pdf).toContain(pdfString(text));
        const q = (t: string) => `"${t.replace(/"/g, '""')}"`;
        expect(csv[i + 1].startsWith([c.qty, q(c.name), q(c.material), q(c.t), q(c.w), q(c.l), r.t.toFixed(4), r.w.toFixed(4), r.l.toFixed(4)].join(','))).toBe(true);
      });
      const c = cutListCells(rows.find((r) => r.name === 'Spline')!, f);
      expect([c.t, c.w]).toEqual(spline);
      const placed = layouts.flatMap((l) => l.pieces.flatMap((p) => p.placements)).length + layouts.flatMap((l) => l.tooBig).length;
      expect(placed).toBe(5);
      expect(csv.at(-1)).toContain('nearest');
    });
  }

  it('leaves out parts hidden by a parent or a tag, like the printed views', () => {
    const d = new WorkbenchDocument();
    const box = d.newGroup('Box');
    d.root.add(box);
    plate(d, 'Inside', RECT(10, 20), 0.75, 'Plywood', box);
    plate(d, 'Tagged', RECT(10, 20), 0.75).tag = 'Doors';
    plate(d, 'Shown', RECT(10, 20), 0.75);
    d.tags.push({ name: 'Doors', visible: false });
    box.hidden = true;
    expect(collectRows({ doc: d, THREE }).map((r) => r.name)).toEqual(['Shown']);
  });

  it('keeps values typed finer than the display precision', () => {
    for (const units of [imperial, { ...metric, mmDecimals: 0 }]) {
      for (const inches of [0.125, 3 / 32, 48, 96, 1 / 25.4, 3.2 / 25.4, 0]) {
        const back = parseLength(formatEditableLength(inches, units), units);
        expect(Math.abs(back! - inches)).toBeLessThan(1e-5);
      }
    }
    expect(formatEditableLength(0.125, imperial)).toBe('1/8"');
    expect(formatEditableLength(3.2 / 25.4, { ...metric, mmDecimals: 0 })).toBe('3.2 mm');
  });
});

describe('WB-022 L-shaped parts', () => {
  const sheet = { width: 48, length: 96 };
  const opts = { kerf: 0.125, margin: 0 };

  it('recognizes a flat L in any turn, and nothing else', () => {
    const notch = (outline: [number, number][], t = 0.75) => findNotch(plate(new WorkbenchDocument(), 'P', outline, t).mesh);
    expect(notch(ELL(24, 36, 10, 14))).toEqual({ width: 10, length: 14 });
    expect(notch(ELL(24, 36, 10, 14).map(([x, y]) => [36 - y, x]))).toEqual({ width: 10, length: 14 });
    expect(notch(RECT(24, 36))).toBeNull();
    expect(notch([[0, 0], [24, 0], [24, 36], [10, 36], [0, 20]])).toBeNull(); // clipped corner
    expect(notch([[0, 0], [24, 0], [24, 36], [16, 36], [16, 20], [8, 20], [8, 36], [0, 36]])).toBeNull(); // U
    expect(notch([[0, 0], [24, 0], [24, 12], [24, 22], [14, 22], [14, 36], [0, 36]])).toEqual({ width: 10, length: 14 }); // extra point on an edge
  });

  it('lists different notches separately and matching ones together', () => {
    const doc = new WorkbenchDocument();
    for (const n of [10, 10, 12]) plate(doc, 'Shelf', ELL(24, 36, n, 14), 0.75);
    plate(doc, 'Shelf', RECT(24, 36), 0.75);
    expect(collectRows({ doc, THREE }).map((r) => [r.qty, r.notch?.width ?? null])).toEqual([[2, 10], [1, 12], [1, null]]);
  });

  it('places smaller parts in the notch, a kerf away, and never on the L', () => {
    for (const canRotate of [false, true]) {
      const r = layoutParts([
        { name: 'L', width: 47, length: 95, qty: 2, canRotate, notch: { width: 24, length: 50 } },
        { name: 'Small', width: 11, length: 24, qty: 8, canRotate },
      ], sheet, opts);
      expect(r.pieces).toHaveLength(2);
      let area = 0;
      for (const piece of r.pieces) {
        const cells = piece.placements.map((p) => (p.notch
          ? [{ x: p.x, y: p.y, w: p.width - p.notch.width, l: p.length }, { x: p.x, y: p.y, w: p.width, l: p.length - p.notch.length }]
          : [{ x: p.x, y: p.y, w: p.width, l: p.length }]));
        cells.forEach((a, i) => cells.slice(i + 1).forEach((b) => {
          for (const p of a) for (const q of b) {
            const gap = Math.max(q.x - p.x - p.w, p.x - q.x - q.w, q.y - p.y - p.l, p.y - q.y - q.l);
            expect(gap).toBeGreaterThanOrEqual(opts.kerf - 1e-9);
          }
        }));
        const sum = piece.placements.reduce((n, p) => n + placedArea(p), 0);
        expect(piece.used).toBeCloseTo(sum / (48 * 96), 12);
        area += sum;
      }
      expect(area).toBeCloseTo(2 * (47 * 95 - 24 * 50) + 8 * 11 * 24, 6);
    }
  });

  it('turns the notch with the part and outlines it on the stock', () => {
    const [p] = layoutParts([{ name: 'L', width: 60, length: 30, qty: 1, canRotate: true, notch: { width: 20, length: 10 } }], sheet, opts).pieces[0].placements;
    expect(p).toMatchObject({ rotated: true, width: 30, length: 60, notch: { x: 20, y: 40, width: 10, length: 20 } });
    expect(placementOutline(p)).toHaveLength(6);
  });

  it('explains an L that does not fit and refuses an impossible notch', () => {
    const l = { name: 'L', width: 50, length: 60, qty: 1, canRotate: false, notch: { width: 20, length: 10 } };
    expect(layoutParts([l], sheet, opts).tooBig[0].reason).toMatch(/stock width \(an L-shaped part needs its full/);
    expect(() => layoutParts([{ ...l, notch: { width: 50, length: 10 } }], sheet, opts)).toThrow(/notch must be smaller/);
    expect(() => layoutParts([{ ...l, notch: { width: NaN, length: 10 } }], sheet, opts)).toThrow(/notch width/);
  });
});

describe('WB-023 saved cutting settings', () => {
  it('survives a round trip and replaces only damaged values', () => {
    const good = { kerf: 3 / 32, margin: 0.5, respectGrain: false, stock: { 'Plywood|48': { kind: 'sheet' as const, width: 60, length: 120 } },
      useOffcuts: false, minOffcut: { width: 4, length: 18 }, glue: { enabled: true, jointing: 0.125, oversize: 1, minStrip: 2 }, bandWaste: 15, bandRoll: 50 };
    expect(readNestingSettings(JSON.parse(JSON.stringify(good)))).toEqual(good);
    expect(readNestingSettings({ ...good, kerf: -1, margin: null, stock: { ...good.stock, bad: { kind: 'sheet', width: 0, length: 9 }, worse: 4 } }))
      .toEqual({ ...good, kerf: 0.125, margin: 0 });
    expect(readNestingSettings('junk')).toEqual({
      kerf: 0.125, margin: 0, respectGrain: true, stock: {},
      useOffcuts: true, minOffcut: { width: 3, length: 12 }, glue: { enabled: false, jointing: 1 / 16, oversize: 0.5, minStrip: 1.5 }, bandWaste: 10, bandRoll: 25,
    });
    expect(readNestingSettings({ bandWaste: -5, bandRoll: 0, glue: { jointing: 'x', enabled: 1 }, minOffcut: 7 })).toEqual(readNestingSettings(null));
  });

  it('reports every part as unplaced when the trim leaves no stock, instead of failing', () => {
    const doc = new WorkbenchDocument();
    for (let i = 0; i < 3; i++) plate(doc, 'Side', RECT(20, 30), 0.75);
    const s = { ...settings(), margin: 30 };
    const [g] = stockGroups(collectRows({ doc, THREE }), s, String);
    const lay = layoutGroup(g, s);
    expect(lay.pieces).toHaveLength(0);
    expect(lay.tooBig).toHaveLength(3);
    expect(lay.tooBig[0].reason).toMatch(/no usable cutting area/);
  });
});
