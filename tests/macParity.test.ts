// The Mac app ports these calculations to Swift. This test writes down what the web app gives for
// them; mac/Tests/Workbench3DKitTests/ParityTests.swift must give the same from the same file.
// After a deliberate change, run: UPDATE_PARITY=1 npx vitest run tests/macParity.test.ts
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CABINET_DEFAULTS, CabinetRecipe, cabinetNotes, cabinetParts, insertCabinet, validateCabinet } from '../src/core/cabinetBuilder';
import { LayoutPart, layoutParts } from '../src/core/cutlayout';
import { exportCutListCsv } from '../src/core/cutlistCsv';
import { cutListRows } from '../src/core/cutlistRows';
import { cutListCells, precisionNote } from '../src/core/cutlistTable';
import { WorkbenchDocument } from '../src/core/document';
import { estimateStockCost } from '../src/core/materialCost';
import { formatLength, type UnitSettings } from '../src/core/units';

const DIR = 'mac/Tests/Workbench3DKitTests/Fixtures';
const UNITS: UnitSettings[] = [
  { system: 'imperial', fraction: 16, mmDecimals: 0 },
  { system: 'imperial', fraction: 64, mmDecimals: 0 },
  { system: 'metric', fraction: 16, mmDecimals: 0 },
  { system: 'metric', fraction: 16, mmDecimals: 2 },
];
const LENGTHS = [0.125, 0.1875, 0.75, 23 / 32, 11.125, 30.1875, 131.9375, 1 / 3, 24, 96, 2.5 / 25.4, 1000 / 25.4];

function model(): WorkbenchDocument {
  const doc = new WorkbenchDocument();
  const rect = (w: number, l: number): [number, number][] => [[0, 0], [w, 0], [w, l], [0, l]];
  const ell = (w: number, l: number, nw: number, nl: number): [number, number][] => [[0, 0], [w, 0], [w, l - nl], [w - nw, l - nl], [w - nw, l], [0, l]];
  /** `turn` lays the thickness along another axis. */
  const plate = (name: string, outline: [number, number][], t: number, material = 'Plywood', turn = false) => {
    const g = doc.newGroup(name);
    const [lo, hi] = [0, t].map((z) => outline.map(([x, y]) => g.mesh.newVertex(turn ? new Vector3(z, x, y) : new Vector3(x, y, z))));
    g.mesh.addFace([...lo].reverse());
    g.mesh.addFace(hi);
    outline.forEach((_, i) => { const j = (i + 1) % outline.length; g.mesh.addFace([lo[i], lo[j], hi[j], hi[i]]); });
    g.attributes.material = material;
    doc.root.add(g);
    return g;
  };
  doc.transact('Build', () => {
    const shelf = plate('Shelf', rect(11.125, 30.1875), 0.75);
    plate('Shelf', rect(11.125, 30.1875), 0.75, 'Plywood', true);
    plate('Spline', rect(0.1875, 24), 0.125, 'Maple');
    plate('Veneer', rect(1.03125, 12), 1 / 32, 'Maple');
    plate('Long rail', rect(3.5, 131.9375), 0.75, 'Maple').attributes.edgeBand = 131.9375;
    plate('Corner', ell(24, 36, 12, 18), 0.75);
    plate('Corner', ell(24, 36, 12, 18), 0.75, 'Plywood', true);
    plate('Corner', ell(24, 36, 12, 17), 0.75);
    plate('Jig', rect(5, 5), 1).hidden = true;
    insertCabinet(doc, { ...CABINET_DEFAULTS.base, doorStyle: 'shaker', doorJoint: 'mortise' }, doc.root, [60, 0, 0]);
    // a dimension along the shelf, one end on a corner and the other on the middle of an edge
    const ids = [...shelf.mesh.verts.keys()];
    const p = (i: number) => shelf.mesh.v(ids[i]).toArray() as [number, number, number];
    doc.dimensions.push({
      id: doc.nextItemId++, a: [0, 0, 0], b: [0, 0, 0], offset: [0, -3, 0], text: 'Shelf <>',
      refA: { group: shelf.id, vertex: ids[0], local: p(0) },
      refB: { group: shelf.id, edge: [ids[1], ids[2]], local: [0, 0, 0] },
    });
  });
  return doc;
}

const PARTS: LayoutPart[] = [
  { name: 'Corner', width: 24, length: 36, qty: 3, canRotate: false, notch: { width: 12, length: 18 } },
  { name: 'Insert', width: 10, length: 16, qty: 3, canRotate: false },
  { name: 'Shelf', width: 11.125, length: 30.1875, qty: 5, canRotate: false },
  { name: 'Top', width: 60, length: 40, qty: 1, canRotate: false },
  { name: 'Turned', width: 50, length: 20, qty: 1, canRotate: true, notch: { width: 10, length: 5 } },
  { name: 'Full', width: 48, length: 96, qty: 1, canRotate: true },
  { name: 'Huge', width: 50, length: 100, qty: 1, canRotate: true, notch: { width: 1, length: 1 } },
  { name: 'Wide', width: 97, length: 20, qty: 1, canRotate: false },
];

const base = CABINET_DEFAULTS.base;
const shaker: CabinetRecipe = { ...base, doorStyle: 'shaker', width: 30, doors: 2 };
const CABINETS: Record<string, CabinetRecipe> = {
  base,
  wall: CABINET_DEFAULTS.wall,
  tall: CABINET_DEFAULTS.tall,
  shaker,
  'thick door and back': { ...base, thickness: 23 / 32, backThickness: 0.5, backMaterial: 'MDF', doorThickness: 1 },
  'bottom and middle rails': { ...CABINET_DEFAULTS.tall, doorStyle: 'shaker', bottomRailWidth: 4, midRails: 2, panelMaterial: 'MDF', panelClearance: 0.125, doorThickness: 0.875 },
  mortises: { ...shaker, doorJoint: 'mortise', midRails: 1, bottomRailWidth: 3.5 },
  'thin tenons': { ...shaker, doorJoint: 'mortise', doorThickness: 1.25, joinery: 'butt' },
  'fixed shelves': { ...CABINET_DEFAULTS.wall, shelfMount: 'fixed', joinery: 'butt' },
  'too narrow': { ...base, width: 2 },
  'thick back': { ...base, backThickness: 21 },
  'long tenons': { ...shaker, doorJoint: 'mortise', tenonLength: 2.5 },
  'short tenons': { ...shaker, doorJoint: 'mortise', tenonLength: 0.25, railWidth: 1.5 },
  'loose panel': { ...shaker, panelClearance: 0.75 },
  'too many rails': { ...shaker, midRails: 4 },
  'rails taller than the door': { ...shaker, midRails: 3, railWidth: 8 },
  'thin door': { ...shaker, doorThickness: 0.25 },
  'door too thick': { ...base, doorThickness: 3 },
};

function expected(doc: WorkbenchDocument) {
  const rows = cutListRows(doc);
  return {
    units: UNITS.map((units) => ({ units, note: precisionNote(units), lengths: LENGTHS.map((inches) => ({ inches, text: formatLength(inches, units) })) })),
    cutList: UNITS.map((units) => {
      const f = (n: number) => formatLength(n, units);
      return {
        units,
        cells: rows.map((r) => cutListCells(r, f)),
        csv: exportCutListCsv(rows, estimateStockCost([]), f).split('\n').slice(0, rows.length + 1),
      };
    }),
    layouts: [0, 0.5].map((margin) => {
      const r = layoutParts(PARTS, { width: 48, length: 96 }, { kerf: 0.125, margin });
      return { margin, kerf: 0.125, parts: PARTS, pieces: r.pieces.map((p) => ({ used: p.used, placements: p.placements })), tooBig: r.tooBig };
    }),
    cabinets: Object.entries(CABINETS).map(([name, recipe]) => {
      const problems = validateCabinet(recipe);
      return { name, recipe, problems, notes: cabinetNotes(recipe), parts: problems.length ? [] : cabinetParts(recipe) };
    }),
  };
}

describe('what the Mac app must match', () => {
  const doc = model();
  const files = { 'parity.json': JSON.stringify(expected(doc), null, 1) + '\n', 'parity-model.wb3d': JSON.stringify(doc.toJSON()) + '\n' };
  for (const [name, text] of Object.entries(files)) {
    it(`${name} is what the web app gives today`, () => {
      const path = `${DIR}/${name}`;
      if (process.env.UPDATE_PARITY || !existsSync(path)) writeFileSync(path, text);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(text));
    });
  }
  it('covers L-shaped parts, joinery and every outcome of a layout', () => {
    const e = expected(doc);
    expect(e.cutList[0].cells.filter((c) => c.notch).map((c) => c.qty)).toEqual(['2', '1']);
    expect(new Set(e.layouts.flatMap((l) => l.tooBig.map((t) => t.reason))).size).toBeGreaterThanOrEqual(4);
    expect(e.cabinets.filter((c) => c.problems.length).length).toBe(9);
    expect(doc.dimensions[0].detached).toBeUndefined();
  });
});
