import * as THREE from 'three';
import { Box3, Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildPdf, collectRows, planGroup, shopCsv, shopNotes, stockGroups, type Settings } from '../addons/cutlist';
import { CABINET_DEFAULTS, type CabinetRecipe, buildCabinetInto, cabinetHardware, cabinetNotes, cabinetParts, insertCabinet, recipeOf, sharedChoices, validateCabinet } from '../src/core/cabinetBuilder';
import { WorkbenchDocument, type Group } from '../src/core/document';
import { addJoint, defaultJoint, describeOp, findContact, holeCount, machiningIsCurrent, readMachining, shopLength } from '../src/core/joinery';
import type { Mesh } from '../src/core/mesh';
import { readNestingSettings } from '../src/core/nestingSettings';
import { type Point3, boxAt, boxesOfMesh, solidFromBoxes } from '../src/core/rectSolid';
import { formatLength, type UnitSettings } from '../src/core/units';

const imperial: UnitSettings = { system: 'imperial', fraction: 16, mmDecimals: 0 };
const fmt = (n: number) => shopLength(n, imperial);

/** Closed (every edge used once each way) and its volume. */
function solidVolume(mesh: Mesh): number {
  const edges = new Map<string, number>();
  let v = 0;
  for (const f of mesh.faces.values()) {
    for (const loop of [f.outer, ...f.holes]) loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length];
      edges.set(`${a}>${b}`, (edges.get(`${a}>${b}`) ?? 0) + 1);
    });
    for (const [a, b, c] of mesh.triangulateFace(f)) v += mesh.v(a).dot(mesh.v(b).clone().cross(mesh.v(c))) / 6;
  }
  for (const [k, n] of edges) {
    expect(n).toBe(1);
    expect(edges.get(k.split('>').reverse().join('>'))).toBe(1);
  }
  return v;
}

function board(doc: WorkbenchDocument, name: string, at: Point3, size: Point3, parent: Group = doc.root): Group {
  const g = doc.newGroup(name);
  g.mesh = solidFromBoxes([boxAt([0, 0, 0], size)]);
  g.matrix.makeTranslation(...at);
  g.attributes.material = 'Oak';
  parent.add(g);
  return g;
}

/** Volume two parts share, from their boxes in the world. */
function shared(a: Group, b: Group): number {
  const boxes = (g: Group) => boxesOfMesh(g.mesh)!.map((x) => new Box3(new Vector3(...x.min), new Vector3(...x.max)).applyMatrix4(g.worldMatrix()));
  let v = 0;
  for (const p of boxes(a)) for (const q of boxes(b)) {
    const s = [0, 1, 2].map((i) => Math.min(p.max.getComponent(i), q.max.getComponent(i)) - Math.max(p.min.getComponent(i), q.min.getComponent(i)));
    if (s.every((x) => x > 1e-7)) v += s[0] * s[1] * s[2];
  }
  return v;
}

describe('solids from boxes', () => {
  it('a plain box has six faces', () => {
    const m = solidFromBoxes([boxAt([1, 2, 3], [4, 5, 6])]);
    expect(m.faces.size).toBe(6);
    expect(m.verts.size).toBe(8);
    expect(solidVolume(m)).toBeCloseTo(120);
  });

  it('cuts dados, pockets and through holes, and stays closed', () => {
    const block = boxAt([0, 0, 0], [10, 10, 4]);
    expect(solidVolume(solidFromBoxes([block], [boxAt([0, 4, 3], [10, 2, 1])]))).toBeCloseTo(380);
    expect(solidVolume(solidFromBoxes([block], [boxAt([4, 4, 3], [2, 2, 1])]))).toBeCloseTo(396);
    const through = solidFromBoxes([block], [boxAt([4, 4, 0], [2, 2, 4])]);
    expect(solidVolume(through)).toBeCloseTo(384);
    expect([...through.faces.values()].filter((f) => f.holes.length)).toHaveLength(2);
    expect(solidVolume(solidFromBoxes([block], [boxAt([0, 4, 3], [10, 2, 1]), boxAt([4, 0, 2], [2, 10, 2])]))).toBeCloseTo(400 - 20 - 40 + 4);
  });

  it('joins boxes without inner faces', () => {
    const m = solidFromBoxes([boxAt([0, 0, 0], [2, 1, 1]), boxAt([2, 0, 0], [2, 1, 1])]);
    expect(m.faces.size).toBe(6);
    expect(m.verts.size).toBe(8);
  });

  it('reads its own shape back, and refuses slanted or open meshes', () => {
    const m = solidFromBoxes([boxAt([0, 0, 0], [10, 10, 4])], [boxAt([4, 4, 1], [2, 2, 3]), boxAt([0, 0, 3], [10, 1, 1])]);
    expect(solidVolume(solidFromBoxes(boxesOfMesh(m)!))).toBeCloseTo(solidVolume(m));
    const slanted = m.clone();
    slanted.verts.get([...slanted.verts.keys()][0])!.x += 0.3;
    expect(boxesOfMesh(slanted)).toBeNull();
    const open = m.clone();
    open.removeFace([...open.faces.keys()][0]);
    expect(boxesOfMesh(open)).toBeNull();
  });
});

describe('Add Joint', () => {
  const sideAndShelf = () => {
    const doc = new WorkbenchDocument();
    return { doc, side: board(doc, 'Side', [0, 0, 0], [0.75, 12, 30]), shelf: board(doc, 'Shelf', [0.75, 0, 10], [20, 12, 0.75]) };
  };

  it('cuts a through dado, lengthens the shelf and records where to cut', () => {
    const { doc, side, shelf } = sideAndShelf();
    doc.transact('Joint', () => addJoint(doc, shelf, side, defaultJoint('dado'))); // either order
    expect(solidVolume(side.mesh)).toBeCloseTo(0.75 * 12 * 30 - 0.25 * 12 * (0.75 + 1 / 64));
    expect(solidVolume(shelf.mesh)).toBeCloseTo(20.25 * 12 * 0.75);
    expect(shared(side, shelf)).toBe(0);
    const m = readMachining(side.attributes.machining)!;
    expect(m.ops).toHaveLength(1);
    expect(m.ops[0]).toMatchObject({ kind: 'dado', face: 'right face', from: 'bottom edge', through: true, depth: 0.25, note: 'Shelf' });
    expect(m.ops[0].offset).toBeCloseTo(10 - 1 / 128);
    expect(m.ops[0].width).toBeCloseTo(0.75 + 1 / 64);
    expect(collectRows({ doc, THREE }).find((r) => r.name === 'Shelf')!.l).toBeCloseTo(20.25);
    doc.undo();
    expect(doc.findGroup(side.id)!.attributes.machining).toBeUndefined();
    expect(solidVolume(doc.findGroup(side.id)!.mesh)).toBeCloseTo(0.75 * 12 * 30);
  });

  it('at the end of the side it is a rabbet, and a narrow part gets a stopped dado', () => {
    const doc = new WorkbenchDocument();
    const side = board(doc, 'Side', [0, 0, 0], [0.75, 12, 30]);
    const bottom = board(doc, 'Bottom', [0.75, 0, 0], [20, 12, 0.75]);
    const rail = board(doc, 'Rail', [0.75, 2, 15], [20, 4, 0.75]);
    doc.transact('a', () => addJoint(doc, side, bottom, defaultJoint('dado')));
    doc.transact('b', () => addJoint(doc, side, rail, defaultJoint('dado')));
    const ops = readMachining(side.attributes.machining)!.ops;
    expect(ops.map((o) => o.kind)).toEqual(['rabbet', 'dado']);
    expect(ops[0].offset).toBe(0);
    expect(ops[1].through).toBeUndefined();
    expect([ops[1].length, ops[1].from2, ops[1].offset2]).toEqual([4, 'front edge', 2]);
    expect(shared(side, bottom) + shared(side, rail)).toBe(0);
    solidVolume(side.mesh);
  });

  it('cuts a mortise and tenon that fit each other, with room for glue', () => {
    const doc = new WorkbenchDocument();
    const stile = board(doc, 'Stile', [0, 0, 0], [2.5, 0.75, 30]);
    const rail = board(doc, 'Rail', [2.5, 0, 5], [15, 0.75, 3]);
    const { warnings } = doc.transact('Joint', () => addJoint(doc, stile, rail, defaultJoint('mortise')));
    expect(warnings).toEqual([]);
    expect(shared(stile, rail)).toBe(0);
    const [mortise] = readMachining(stile.attributes.machining)!.ops;
    const [tenon] = readMachining(rail.attributes.machining)!.ops;
    expect(mortise).toMatchObject({ kind: 'mortise', width: 0.25, length: 2, depth: 1.0625, from2: 'bottom edge', offset2: 5.5 });
    expect(tenon).toMatchObject({ kind: 'tenon', face: 'left end', width: 0.25, length: 2, depth: 1, offset2: 0.5 });
    expect(solidVolume(rail.mesh)).toBeCloseTo(15 * 0.75 * 3 + 0.25 * 2);
    expect(solidVolume(stile.mesh)).toBeCloseTo(2.5 * 0.75 * 30 - 1.0625 * 0.25 * 2);
  });

  it('dowels give matching holes in both parts without changing their shape', () => {
    const { doc, side, shelf } = sideAndShelf();
    const before = solidVolume(shelf.mesh);
    doc.transact('Joint', () => addJoint(doc, side, shelf, { ...defaultJoint('dowel'), depth: 0.5, count: 3 }));
    const [a] = readMachining(side.attributes.machining)!.ops;
    const [b] = readMachining(shelf.attributes.machining)!.ops;
    expect([a.count, a.spacing, a.offset2]).toEqual([b.count, b.spacing, b.offset2]);
    expect(a.offset).toBeCloseTo(10.375);
    expect(b.offset).toBeCloseTo(0.375);
    expect(solidVolume(shelf.mesh)).toBe(before);
    expect(() => addJoint(doc, side, shelf, defaultJoint('dowel'))).toThrow(/shorter dowel/);
  });

  it('works on turned parts and refuses what it can’t cut, changing nothing', () => {
    const { doc, side, shelf } = sideAndShelf();
    const turn = new Matrix4().makeRotationZ(Math.PI / 2);
    for (const g of [side, shelf]) g.matrix.premultiply(turn);
    doc.transact('Joint', () => addJoint(doc, side, shelf, defaultJoint('dado')));
    expect(shared(side, shelf)).toBeLessThan(1e-9);
    expect(readMachining(side.attributes.machining)!.ops[0].face).toBe('back face');

    const other = sideAndShelf();
    const state = other.doc.serialize();
    const attempt = (change: () => void, spec = defaultJoint('dado')) => () => other.doc.transact('x', () => { change(); addJoint(other.doc, other.doc.findGroup(1)!, other.doc.findGroup(2)!, spec); });
    expect(attempt(() => other.doc.findGroup(2)!.matrix.setPosition(3, 0, 10))).toThrow(/touch/);
    expect(attempt(() => other.doc.findGroup(2)!.matrix.multiply(new Matrix4().makeRotationZ(0.2)))).toThrow(/square/);
    expect(attempt(() => {}, { ...defaultJoint('dado'), depth: 0.75 })).toThrow(/as deep/);
    expect(attempt(() => {}, { ...defaultJoint('dado'), fit: Number.NaN })).toThrow(/clearance/);
    expect(attempt(() => {}, defaultJoint('mortise'))).toThrow(/far side/);
    expect(other.doc.serialize()).toBe(state);
  });

  it('changes this copy of a component only, and earlier measurements follow a part that grew', () => {
    const { doc, side, shelf } = sideAndShelf();
    doc.groupToComponent(side);
    const twin = doc.duplicateGroup(side);
    twin.matrix.setPosition(20.75, 0, 0);
    doc.transact('Dowel into the shelf first', () => {
      const cleat = board(doc, 'Cleat', [5, 0, 10.75], [0.75, 12, 4]);
      addJoint(doc, shelf, cleat, { ...defaultJoint('dowel'), depth: 0.5 });
      addJoint(doc, side, shelf, defaultJoint('dado'));
    });
    expect(twin.attributes.machining).toBeUndefined();
    expect(solidVolume(twin.mesh)).toBeCloseTo(0.75 * 12 * 30);
    expect(side.componentId).not.toBe(twin.componentId);
    const hole = readMachining(shelf.attributes.machining)!.ops[0];
    expect(hole.from).toBe('left edge');
    expect(hole.offset).toBeCloseTo(5.375 - 0.75 + 0.25);
    expect(findContact(shelf, twin).host).toBe(twin);
  });
});

describe('machining data', () => {
  it('drops damaged operations and notices a part resized afterwards', () => {
    const op = { kind: 'dado', face: 'inside face', width: 0.75, depth: 0.25, length: 12, from: 'bottom edge', offset: 3 };
    expect(readMachining({ size: [1, 2, 3], ops: [op, { ...op, depth: -1 }, { ...op, kind: 'constructor' }, 7, { ...op, offset: '3' }] })!.ops).toEqual([op]);
    for (const bad of [null, 'x', { ops: [op] }, { size: [1, 2, null], ops: [op] }, { size: [1, 2, 3], ops: [] }]) expect(readMachining(bad)).toBeNull();
    const m = solidFromBoxes([boxAt([0, 0, 0], [1, 2, 3])]);
    expect(machiningIsCurrent({ size: [1, 2, 3], ops: [op as never] }, m)).toBe(true);
    expect(machiningIsCurrent({ size: [1, 2, 4], ops: [op as never] }, m)).toBe(false);
  });

  it('gives sizes a shop can use: 1/64" where it is exact, bits in mm', () => {
    expect(fmt(0.765625)).toBe('49/64"');
    expect(fmt(37 / 25.4)).toBe('1.457"');
    expect(shopLength(37 / 25.4, { ...imperial, system: 'metric' })).toBe('37 mm');
    const text = describeOp({ kind: 'drill', face: 'inside face', width: 5 / 25.4, depth: 10 / 25.4, length: 0, from: 'front edge', offset: 3, from2: 'bottom edge', offset2: 4.75, count: 12, spacing: 32 / 25.4 }, fmt);
    expect(text).toBe('Drill 5 mm × 10 mm deep, inside face: centre 3" from front edge, 4 3/4" from bottom edge, 12 holes 32 mm apart');
  });
});

const dado: CabinetRecipe = { ...CABINET_DEFAULTS.base, joinery: 'dado', backJoint: 'groove', shelfMount: 'fixed', hardware: true };

describe('cabinet joinery', () => {
  for (const type of ['base', 'wall', 'tall'] as const) for (const backJoint of ['captured', 'rabbet', 'groove'] as const) for (const shelfMount of ['adjustable', 'fixed'] as const) {
    it(`${type}, back ${backJoint}, ${shelfMount} shelves: parts fit their dados with no overlap and the outside size holds`, () => {
      const r: CabinetRecipe = { ...CABINET_DEFAULTS[type], joinery: 'dado', backJoint, shelfMount, doorStyle: 'shaker', hardware: true };
      expect(validateCabinet(r)).toEqual([]);
      const doc = new WorkbenchDocument();
      const cab = doc.transact('Cabinet', () => insertCabinet(doc, r));
      const solid = cab.children.filter((g) => g.mesh.faces.size);
      for (const g of solid) solidVolume(g.mesh);
      for (let i = 0; i < solid.length; i++) for (let k = i + 1; k < solid.length; k++) expect(shared(solid[i], solid[k]), `${solid[i].name} / ${solid[k].name}`).toBe(0);
      const b = cab.worldBounds().getSize(new Vector3());
      expect(b.x).toBeCloseTo(r.width);
      expect(b.z).toBeCloseTo(r.height);
    });
  }

  it('cut sizes include the dados: exact numbers for a 24" base cabinet', () => {
    const parts = cabinetParts(dado);
    const p = (n: string) => parts.find((x) => x.name === n)!;
    expect(p('Left side').size).toEqual([0.75, 24, 30.5]);
    expect(p('Bottom').size).toEqual([23, 23.25, 0.75]); // 22 1/2 + two 1/4" dados; stops at the back
    expect(p('Shelf').size).toEqual([23, 23.25, 0.75]);
    expect(p('Back').size[0]).toBeCloseTo(23 - 1 / 32);
    const ops = p('Left side').ops!;
    expect(ops.map((o) => `${o.kind} ${o.note}`)).toEqual(['rabbet Bottom', 'rabbet Stretchers', 'dado Shelf', 'groove Back', 'drill hinge plates, lower screws', 'drill hinge plates, upper screws']);
    expect(p('Right side').ops!.filter((o) => o.kind === 'drill')).toHaveLength(0); // one door, hinged left
    expect(p('Left side').component).toBeUndefined(); // mirrored, not copies
  });

  it('plate holes line up with the hinge cups on every door height', () => {
    for (const height of [30, 34.5, 60, 84]) {
      const r: CabinetRecipe = { ...CABINET_DEFAULTS.tall, height, shelves: 1, hardware: true };
      const parts = cabinetParts(r);
      const [door, side] = [parts.find((p) => p.name === 'Left door')!, parts.find((p) => p.name === 'Left side')!];
      const cup = door.ops![0];
      const plates = side.ops!.filter((o) => o.note!.startsWith('hinge plates'));
      for (let i = 0; i < cup.count!; i++) {
        const z = door.at[2] + cup.offset2! + i * cup.spacing!;
        const holes = plates.map((o) => side.at[2] + o.offset2! + i * o.spacing!);
        expect((holes[0] + holes[1]) / 2).toBeCloseTo(z);
      }
      expect(cup.offset2! + (cup.count! - 1) * cup.spacing!).toBeCloseTo(door.size[2] - cup.offset2!);
      for (const o of side.ops!.filter((x) => x.kind === 'drill')) expect(o.offset2! + ((o.count ?? 1) - 1) * (o.spacing ?? 0)).toBeLessThan(side.size[2]);
      expect(cabinetHardware(r)).toEqual([{ name: expect.stringContaining('hinge'), qty: 2 * cup.count! }, { name: 'Shelf pin, 5 mm', qty: 4 }]);
      expect(holeCount(door.ops!)).toBe(cup.count);
    }
  });

  it('refuses joints that can’t be cut', () => {
    const bad = (x: Partial<CabinetRecipe>) => validateCabinet({ ...dado, doorStyle: 'shaker', ...x }).join(' ');
    expect(bad({ dadoDepth: 0.5 })).toMatch(/at most half the sheet/);
    expect(bad({ fitClearance: 0.2 })).toMatch(/Fit clearance/);
    expect(bad({ backInset: 9 })).toMatch(/back groove/);
    expect(bad({ dadoDepth: Number.NaN })).toMatch(/isn’t a number/);
    expect(bad({ doorJoint: 'mortise', tenonLength: 2.25 })).toMatch(/at most 1 15\/16"/);
    expect(bad({ doorJoint: 'mortise', tenonLength: 0.25 })).toMatch(/longer than/);
    expect(bad({ panelClearance: 1 })).toMatch(/falls out/);
    expect(bad({ midRails: 1.5 })).toMatch(/Middle rails/);
    expect(bad({ hingeInset: 16 })).toMatch(/hinges/);
  });

  it('warns about clashes instead of hiding them', () => {
    const notes = (x: Partial<CabinetRecipe>) => cabinetNotes({ ...dado, doorStyle: 'shaker', ...x }).join(' ');
    expect(notes({})).toMatch(/Measure yours/);
    expect(notes({ stileWidth: 1.5 })).toMatch(/wider than/);
    expect(notes({ stileWidth: 1.75 })).toMatch(/panel groove/);
    expect(notes({ doorJoint: 'mortise', hingeInset: 2 })).toMatch(/meets a rail mortise/);
    expect(notes({ doorJoint: 'mortise', hingeInset: 4 })).not.toMatch(/meets a rail mortise/);
    expect(notes({ height: 54, shelves: 1 })).toMatch(/lands on shelf 1/);
    expect(notes({ joinery: 'butt' })).toMatch(/fasteners/);
    expect(cabinetNotes(CABINET_DEFAULTS.base)).toEqual(['Edge banding thickness is not taken off part sizes.']);
  });

  it('changing the recipe rebuilds it, and plain recipes still build exactly as before', () => {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Cabinet', () => insertCabinet(doc, dado));
    const again = new WorkbenchDocument();
    again.load(doc.serialize());
    expect(recipeOf(again.root.children[0])).toEqual(dado);
    doc.transact('Edit', () => buildCabinetInto(doc, cab, { ...recipeOf(cab)!, joinery: 'butt', backJoint: 'captured', shelfMount: 'adjustable', hardware: false }));
    const plain = new WorkbenchDocument();
    plain.transact('Cabinet', () => insertCabinet(plain, CABINET_DEFAULTS.base));
    const rows = (d: WorkbenchDocument) => collectRows({ doc: d, THREE }).map(({ ids: _ids, ...r }) => r);
    expect(rows(doc)).toEqual(rows(plain));
    expect(sharedChoices(dado)).toMatchObject({ joinery: 'dado', material: 'Plywood' });
    expect(sharedChoices(dado)).not.toHaveProperty('width');
  });
});

describe('frame and panel doors (WB-027)', () => {
  const r: CabinetRecipe = { ...CABINET_DEFAULTS.tall, doorStyle: 'shaker', doorThickness: 0.875, bottomRailWidth: 4, midRails: 1, panelMaterial: 'MDF', backThickness: 0.5, backMaterial: 'Birch', doorJoint: 'mortise' };

  it('makes every piece at cutting size, on its own stock', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Cabinet', () => insertCabinet(doc, { ...r, doors: 1 }));
    const rows = collectRows({ doc, THREE });
    const row = (n: string) => rows.filter((x) => x.name === n);
    const w = 24 - 0.125;
    const h = 80 - 0.125;
    expect(row('Stile')).toMatchObject([{ qty: 2, t: 0.875, w: 2.25, material: 'Poplar' }]);
    expect(row('Stile')[0].l).toBeCloseTo(h);
    expect(row('Rail').map((x) => x.w).sort()).toEqual([2.25, 4]);
    expect(row('Middle rail')).toHaveLength(1);
    for (const x of [...row('Rail'), ...row('Middle rail')]) expect(x.l).toBeCloseTo(w - 4.5 + 2.5);
    expect(row('Panel')).toMatchObject([{ qty: 2, t: 0.25, material: 'MDF' }]);
    // two panels + three rails, less four groove engagements and two clearances, fill the door
    expect(2 * row('Panel')[0].l + 2 * (1 / 16) - 4 * 0.375 + 4 + 2.25 + 2.25).toBeCloseTo(h);
    expect(row('Back')[0]).toMatchObject({ t: 0.5, material: 'Birch', stock: '1/2" birch' });
    expect(row('Bottom')[0].w).toBe(22.5);
  });

  it('tenons match their mortises in size and height', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Cabinet', () => insertCabinet(doc, { ...r, doors: 1 }));
    const door = doc.root.children[0].children.find((g) => g.name === 'Door')!;
    const mortises = readMachining(door.children[0].attributes.machining)!.ops.filter((o) => o.kind === 'mortise');
    const rails = door.children.filter((g) => /rail/i.test(g.name));
    expect(mortises).toHaveLength(3);
    rails.forEach((rail, i) => {
      const tenon = readMachining(rail.attributes.machining)!.ops.find((o) => o.kind === 'tenon')!;
      expect(tenon.length).toBeCloseTo(mortises[i].length);
      expect(mortises[i].depth - tenon.depth).toBeCloseTo(1 / 16);
      const z = boxesOfMesh(rail.mesh)!.filter((b) => b.min[0] < 2.25 - 1.25 + 1e-6);
      expect(Math.min(...z.map((b) => b.min[2]))).toBeCloseTo(mortises[i].offset2!);
      expect(Math.max(...z.map((b) => b.max[2]))).toBeCloseTo(mortises[i].offset2! + mortises[i].length);
      solidVolume(rail.mesh);
    });
  });
});

it('the sample cabinet run through the cut list: quantities, joinery, hardware and notes agree in PDF and CSV', () => {
  const doc = new WorkbenchDocument();
  const recipe: CabinetRecipe = { ...dado, shelfMount: 'adjustable', doors: 2, width: 30, doorStyle: 'shaker', doorJoint: 'mortise' };
  const cab = doc.transact('Cabinet', () => insertCabinet(doc, recipe));
  const s: Settings = { ...readNestingSettings(null), quotes: {}, meta: {}, staleDays: 30 };
  const rows = collectRows({ doc, THREE });
  const f = (n: number) => formatLength(n, imperial);
  const groups = stockGroups(rows, s, f);
  const plans = groups.map((g) => planGroup(g, s));
  expect(plans.every((p) => !p.layout.tooBig.length)).toBe(true);
  const pieces = cab.children.reduce((n, g) => n + (g.children.length || 1), 0);
  expect(rows.reduce((n, r) => n + r.qty, 0)).toBe(pieces);
  expect(plans.reduce((n, p) => n + p.layout.pieces.reduce((a, x) => a + x.placements.length, 0), 0)).toBe(pieces);
  const shop = { fmt, ...shopNotes(doc) };
  const pdf = new TextDecoder('latin1').decode(buildPdf(groups, plans.map((p) => p.layout), rows, s, f, 'Test', '', shop));
  const csv = shopCsv(rows, groups, s, shop);
  for (const text of ['Joinery and drilling', 'Hinge stile', 'Mortise 1/4" wide', 'Hardware', 'Check before cutting']) expect(pdf).toContain(text);
  expect(csv).toContain('"Shelf pin, 5 mm",4');
  expect(csv.split('\n').filter((l) => /,(dado|rabbet|groove|mortise|tenon|drill),/.test(l))).toHaveLength(rows.reduce((n, r) => n + (r.machining?.ops.length ?? 0), 0));
  // stretch a side by hand: the list says its joinery is out of date
  const side = cab.children.find((g) => g.name === 'Left side')!;
  side.mesh = solidFromBoxes([boxAt([0, 0, 0], [0.75, 24, 40])]);
  expect(collectRows({ doc, THREE }).find((r) => r.name === 'Left side')!.stale).toBe(true);
});
