import { Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { shopCsv } from '../addons/cutlist';
import { assemblyParts, checkAssembly, movePart, renderAssembly, suggestSteps, updateAssembly } from '../src/core/assembly';
import { CABINET_DEFAULTS, buildCabinetInto, insertCabinet } from '../src/core/cabinetBuilder';
import { type Group, WorkbenchDocument } from '../src/core/document';
import { exportProfileDXF, layoutProfiles } from '../src/core/exportProfile';
import { exportFabricationCSV, profileSize } from '../src/core/fabrication';
import { boundsOf, collectSolids, cutSolids, projectSolids } from '../src/core/hiddenLine';
import { addJoint, defaultJoint } from '../src/core/joinery';
import { DEFAULT_STYLE, MARGIN, type Sheet, TITLE_HEIGHT, editPlans, newView, paperSize, readPlans, standardSheet } from '../src/core/plans';
import { collectProfiles } from '../src/core/profile';
import { type Page, type Prim, drawCaps, modelRevision, partId, renderSheet, viewBasis } from '../src/core/sheetDrawing';
import { pageToDXF, pageToSVG, pagesToPDF } from '../src/core/sheetExport';
import { defaultUnits } from '../src/core/units';

type P3 = [number, number, number];
function box(doc: WorkbenchDocument, name: string, at: P3, size: P3, parent: Group = doc.root): Group {
  const g = doc.newGroup(name);
  const [w, d, h] = size;
  const f = g.mesh.addPolygon([new Vector3(0, 0, 0), new Vector3(w, 0, 0), new Vector3(w, d, 0), new Vector3(0, d, 0)])!;
  g.mesh.pushPull(f.id, -h);
  g.matrix.makeTranslation(...at);
  parent.add(g);
  return g;
}
const len = (ss: { a: [number, number]; b: [number, number] }[]) => ss.reduce((n, s) => n + Math.hypot(s.a[0] - s.b[0], s.a[1] - s.b[1]), 0);
const O = { units: defaultUnits, project: 'Test', date: '2026-01-01' };
const lines = (p: Page, layer: string) => p.prims.filter((q): q is Extract<Prim, { k: 'line' }> => q.k === 'line' && q.layer === layer);
const texts = (p: Page) => p.prims.flatMap((q) => (q.k === 'text' ? [q.text] : []));
const hw = { ...CABINET_DEFAULTS.base, hardware: true, joinery: 'dado' } as const;
function cabinet(recipe: Parameters<typeof insertCabinet>[1] = CABINET_DEFAULTS.base) {
  const doc = new WorkbenchDocument();
  const g = doc.transact('Cabinet', () => insertCabinet(doc, recipe));
  return { doc, g };
}

describe('WB-030 hidden lines', () => {
  it('hides exactly the part of a box behind another', () => {
    const doc = new WorkbenchDocument();
    box(doc, 'Back', [0, 5, 0], [10, 1, 10]);
    box(doc, 'Front', [4, 0, -1], [3, 1, 6]);
    const p = projectSolids(collectSolids(doc.root), viewBasis('front'), { hidden: true });
    const back = doc.root.children[0].id;
    // the back board's bottom edge is covered from x = 4 to 7; its front and rear edges both show there
    const bottom = p.visible.filter((s) => s.part === back && Math.abs(s.a[1]) < 1e-6 && Math.abs(s.b[1]) < 1e-6);
    expect(Math.max(...bottom.flatMap((s) => [s.a[0], s.b[0]]))).toBeCloseTo(10, 6);
    for (const s of bottom) expect((s.a[0] + s.b[0]) / 2 < 4 || (s.a[0] + s.b[0]) / 2 > 7).toBe(true);
    expect(len(p.hidden.filter((s) => s.part === back && Math.abs(s.a[1]) < 1e-6 && Math.abs(s.b[1]) < 1e-6))).toBeGreaterThan(2.99);
  });

  it('draws nine edges of a box from the corner, and sees through a hole', () => {
    const doc = new WorkbenchDocument();
    box(doc, 'Cube', [0, 0, 0], [4, 4, 4]);
    const iso = projectSolids(collectSolids(doc.root), viewBasis('iso'), { hidden: true });
    const edge = 4 * Math.sqrt(2 / 3);
    expect(len(iso.visible)).toBeCloseTo(9 * edge, 3);
    expect(len(iso.hidden)).toBeCloseTo(3 * edge, 3);

    const holed = new WorkbenchDocument();
    const g = holed.newGroup('Frame');
    holed.root.add(g);
    const at = (z: number, a: number, b: number) => [[a, a], [b, a], [b, b], [a, b]].map(([x, y]) => g.mesh.newVertex(new Vector3(x, y, z)));
    g.mesh.addFace(at(5, 0, 10), [at(5, 3, 7)]);
    box(holed, 'Below', [4, 4, 0], [2, 2, 1]);
    const top = projectSolids(collectSolids(holed.root), viewBasis('top'));
    expect(top.visible.some((s) => s.part === holed.root.children[1].id)).toBe(true);
  });

  it('draws a round part by its outline, without facet lines', () => {
    const doc = new WorkbenchDocument();
    const g = doc.newGroup('Post');
    doc.root.add(g);
    const f = g.mesh.addPolygon(Array.from({ length: 24 }, (_, i) => new Vector3(2 * Math.cos((i * Math.PI) / 12), 2 * Math.sin((i * Math.PI) / 12), 0)))!;
    g.mesh.pushPull(f.id, -10);
    const p = projectSolids(collectSolids(doc.root), viewBasis('front'));
    expect(p.visible.filter((s) => Math.abs(s.a[1] - s.b[1]) > 1)).toHaveLength(2);
  });

  it('leaves out hidden groups and tags, and finishes a 1000-part model quickly', () => {
    const doc = new WorkbenchDocument();
    for (let i = 0; i < 1000; i++) box(doc, 'B', [(i % 10) * 12, Math.floor(i / 100) * 12, (Math.floor(i / 10) % 10) * 12], [10, 8, 6]);
    doc.root.children[0].hidden = true;
    const solids = collectSolids(doc.root);
    expect(solids).toHaveLength(999);
    const t = performance.now();
    for (const d of ['front', 'iso'] as const) projectSolids(solids, viewBasis(d), { hidden: true });
    expect(performance.now() - t).toBeLessThan(5000);
  });
});

describe('WB-038 section cuts', () => {
  const at = (z: number, up = 1) => ({ point: [0, 0, z] as P3, normal: [0, 0, up] as P3 });
  const area = (loops: Vector3[][]) => Math.abs(loops.reduce((s, l) => s + l.reduce((a, p, i) => { const q = l[(i + 1) % l.length]; return a + p.x * q.y - q.x * p.y; }, 0) / 2, 0));

  it('caps a closed part with one clean loop, at any corner of the mesh', () => {
    const doc = new WorkbenchDocument();
    box(doc, 'Box', [0, 0, 0], [4, 6, 8]);
    for (const z of [3, 0.001, 7.999]) {
      const c = cutSolids(collectSolids(doc.root), at(z));
      expect(c.warnings).toEqual([]);
      expect(c.caps[0].loops).toHaveLength(1);
      expect(c.caps[0].loops[0]).toHaveLength(4);
      expect(area(c.caps[0].loops)).toBeCloseTo(24, 6);
    }
  });

  it('does not cap parts that only touch the plane', () => {
    const doc = new WorkbenchDocument();
    box(doc, 'Under', [0, 0, 0], [4, 4, 5]);
    box(doc, 'Over', [0, 0, 5], [4, 4, 5]);
    const c = cutSolids(collectSolids(doc.root), at(5));
    expect(c.caps).toHaveLength(0);
    expect(c.solids.map((s) => s.name)).toEqual(['Under']);
  });

  it('outlines an open part without filling it, and says so', () => {
    const doc = new WorkbenchDocument();
    const g = box(doc, 'Leaky', [0, 0, 0], [4, 4, 4]);
    const side = [...g.mesh.faces.values()].find((f) => Math.abs(g.mesh.normal(f).x) > 0.9)!;
    g.mesh.faces.delete(side.id);
    const c = cutSolids(collectSolids(doc.root), at(2));
    expect(c.caps).toHaveLength(0);
    expect(c.open).toHaveLength(3);
    expect(c.warnings[0]).toMatch(/“Leaky” isn’t a closed solid/);
  });

  it('cuts joinery without lines inside the wood', () => {
    const { doc } = cabinet(hw);
    const all = collectSolids(doc.root);
    const c = cutSolids(all, at(15));
    expect(c.warnings).toEqual([]);
    const side = c.caps.find((q) => /left side/i.test(q.name))!;
    // a groove or rabbet for the back leaves an L or U shape: only right angles and no extra points
    expect(side.loops).toHaveLength(1);
    expect(side.loops[0].length).toBeLessThanOrEqual(8);
  });

  it('keeps a section view in place when the model grows or the plane moves', () => {
    const doc = new WorkbenchDocument();
    box(doc, 'Box', [0, 0, 0], [10, 10, 10]);
    doc.transact('Section', () => doc.sections.push({ id: doc.nextItemId++, point: [5, 5, 5], normal: [1, 0, 0], active: false }));
    const sheet = editPlans(doc, (p) => { const s = standardSheet(doc, p, 'letter'); s.views = [newView(doc, p, s, 'section', doc.sections[0].id)]; s.views[0].scale = 4; p.sheets.push(s); return s; });
    const corner = () => { const p = renderSheet(doc, readPlans(doc), sheet, O); const xs = lines(p, 'CUT').flatMap((l) => [l.a, l.b]); return [Math.min(...xs.map((q) => q[0])), Math.max(...xs.map((q) => q[1]))]; };
    const before = corner();
    box(doc, 'Far', [0, 40, 0], [2, 2, 2]);
    doc.sections[0].point = [7, 5, 5];
    corner().forEach((v, i) => expect(v).toBeCloseTo(before[i], 6));
  });
});

describe('WB-031 section styles', () => {
  const sq = (x: number, y: number, s: number): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
  const cap = (part: number, tag: string, loop: [number, number][]) => ({ cap: { part, name: 'x', tag, loops: [], color: '#112233' }, loops: [loop] });

  it('lets the higher priority win an overlap, whichever part comes first', () => {
    const a = cap(1, 'steel', sq(0, 0, 2));
    const b = cap(2, '', sq(1, 1, 2));
    const style = (t: string) => ({ ...DEFAULT_STYLE, fill: 'part', color: t ? '#ff0000' : '#0000ff', priority: t ? 5 : 0 });
    for (const order of [[a, b], [b, a]]) {
      const p = drawCaps(order, style);
      const low = p.filter((q): q is Extract<Prim, { k: 'line' }> => q.k === 'line' && q.color === '#0000ff');
      expect(low.length).toBeGreaterThan(5);
      for (const l of low) { const [x, y] = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2]; expect(x < 2 - 1e-6 && y < 2 - 1e-6).toBe(false); }
      const fills = p.filter((q) => q.k === 'fill');
      expect((fills[fills.length - 1] as { loops: unknown }).loops).toBe(a.loops); // painted last, on top
    }
  });

  it('gives nested parts the style of the tag above them, the same in PDF, SVG and DXF', () => {
    const doc = new WorkbenchDocument();
    const frame = doc.newGroup('Frame');
    frame.tag = 'Steel';
    doc.tags.push({ name: 'Steel', visible: true });
    doc.root.add(frame);
    box(doc, 'Tube', [0, 0, 0], [4, 4, 10], frame);
    doc.sections.push({ id: doc.nextItemId++, point: [0, 0, 5], normal: [0, 0, 1], active: false });
    editPlans(doc, (p) => {
      p.styles.Steel = { ...DEFAULT_STYLE, color: '#00aa00', fill: '#ffee00', weight: 2 };
      const s = standardSheet(doc, p, 'a4');
      s.views = [newView(doc, p, s, 'section', doc.sections[0].id)];
      p.sheets.push(s);
    });
    const plans = readPlans(doc);
    const page = renderSheet(doc, plans, plans.sheets[0], O);
    expect(lines(page, 'CUT').every((l) => l.color === '#00aa00' && l.w === 2)).toBe(true);
    const pdf = new TextDecoder('latin1').decode(pagesToPDF([page]));
    expect(pdf).toContain('0 0.67 0 RG 2 w');
    expect(pdf).toContain('1 0.93 0 rg');
    const svg = pageToSVG(page, 'mm');
    expect(svg).toContain('width="297mm" height="210mm" viewBox="0 0 297 210"');
    expect(svg).toMatch(/id="HATCH"[\s\S]*stroke="#00aa00"/);
    expect(pageToDXF(page, 'mm')).toContain('HATCH');
  });
});

describe('WB-030 sheets', () => {
  const pages = (doc: WorkbenchDocument) => { const p = readPlans(doc); return p.sheets.map((s) => renderSheet(doc, p, s, O)); };
  const add = (doc: WorkbenchDocument, paper: Sheet['paper'] = 'letter', landscape = true) => doc.transact('Add Sheet', () => editPlans(doc, (p) => { const s = standardSheet(doc, p, paper, landscape); p.sheets.push(s); return s.id; }));

  it('fits four views inside the frame on every paper, true to the stated scale', () => {
    for (const [paper, land] of [['letter', true], ['letter', false], ['a4', true], ['a3', true], ['archD', true]] as const) {
      const { doc } = cabinet();
      add(doc, paper, land);
      const [p] = pages(doc);
      const sheet = readPlans(doc).sheets[0];
      const [W, H] = paperSize(sheet);
      expect(p.warnings).toEqual([]);
      for (const f of p.frames) {
        expect(f.x0).toBeGreaterThan(MARGIN); expect(f.y0).toBeGreaterThan(MARGIN);
        expect(f.x1).toBeLessThan(W - MARGIN); expect(f.y1).toBeLessThan(H - MARGIN - TITLE_HEIGHT);
      }
      const front = p.frames.find((f) => f.view === sheet.views.find((v) => v.dir === 'front')!.id)!;
      const d = boundsOf(collectSolids(doc.root)).getSize(new Vector3());
      expect((front.x1 - front.x0) * sheet.views[0].scale).toBeCloseTo(d.x, 6);
      expect((front.y1 - front.y0) * sheet.views[0].scale).toBeCloseTo(d.z, 6);
    }
  });

  it('saves with the model, undoes in one step and keeps add-on data', () => {
    const { doc } = cabinet();
    doc.root.attributes = { other: 1 };
    add(doc);
    const again = new WorkbenchDocument();
    again.load(doc.serialize());
    expect(readPlans(again)).toEqual(readPlans(doc));
    expect(pages(again)).toEqual(pages(doc));
    expect(again.root.attributes.other).toBe(1);
    doc.undo();
    expect(readPlans(doc).sheets).toEqual([]);
    doc.redo();
    expect(readPlans(doc).sheets).toHaveLength(1);
  });

  it('drops damaged entries and refuses plans from a newer version without touching them', () => {
    const doc = new WorkbenchDocument();
    doc.root.attributes.plans = { version: 1, nextId: 1, sheets: [{ id: 4, name: 'A', paper: 'napkin', views: [{ id: 9, dir: 'front', scale: -1, at: [0, 0], anchor: [0, 0, 0] }, { id: 7, dir: 'top', scale: 8, at: [1, 2], anchor: [0, 0, 0] }] }, 5], styles: { x: { weight: 1e9, color: 'red' } } };
    const p = readPlans(doc);
    expect(p.sheets).toHaveLength(1);
    expect(p.sheets[0].paper).toBe('letter');
    expect(p.sheets[0].views.map((v) => v.id)).toEqual([7]);
    expect(p.nextId).toBe(8);
    expect(p.styles.x).toEqual({ ...DEFAULT_STYLE, weight: 6 });
    const future = { version: 2, sheets: 'new' };
    doc.root.attributes.plans = future;
    expect(() => doc.transact('x', () => editPlans(doc, () => {}))).toThrow(/newer version/);
    expect(doc.root.attributes.plans).toEqual(future);
  });

  it('says when a section plane or part is gone, and marks the cut on the other views', () => {
    const { doc, g } = cabinet();
    add(doc);
    doc.sections.push({ id: doc.nextItemId++, point: [12, 10, 15], normal: [1, 0, 0], active: false });
    const sid = doc.sections[0].id;
    doc.transact('View', () => editPlans(doc, (p) => p.sheets[0].views.push(newView(doc, p, p.sheets[0], 'section', sid))));
    let [p] = pages(doc);
    expect(texts(p).filter((t) => t === 'A')).toHaveLength(4); // two arrows on the front and the top
    expect(texts(p).some((t) => t.startsWith('Section A-A'))).toBe(true);
    doc.deleteSections(new Set([sid]));
    doc.transact('Focus', () => editPlans(doc, (q) => (q.sheets[0].views[0].group = 9999)));
    [p] = pages(doc);
    expect(p.warnings.join()).toMatch(/section plane was deleted/);
    expect(p.warnings.join()).toMatch(/part it showed was deleted/);
    expect(g.id).toBeGreaterThan(0);
  });

  it('prints model dimensions only where they are true size', () => {
    const doc = new WorkbenchDocument();
    box(doc, 'Box', [0, 0, 0], [30, 20, 10]);
    doc.dimensions.push({ id: doc.nextItemId++, a: [3, 0, 0], b: [20, 0, 0], offset: [0, 0, -3] });
    add(doc);
    const [p] = pages(doc);
    expect(texts(p).filter((t) => t === '1\' 5"' || t === '17"')).toHaveLength(1);
  });

  it('writes a DXF at paper size with unique handles', () => {
    const { doc } = cabinet();
    add(doc);
    const [p] = pages(doc);
    const l = pageToDXF(p, 'in').split('\r\n');
    const pairs = l.slice(0, -1).reduce<[number, string][]>((a, v, i) => (i % 2 ? (a[a.length - 1][1] = v) : a.push([Number(v), '']), a), []);
    const handles = pairs.filter(([c]) => c === 5).map(([, v]) => v);
    const drawn = pairs.slice(pairs.findIndex(([, v]) => v === 'ENTITIES'));
    expect(new Set(handles).size).toBe(handles.length);
    expect(Math.max(...drawn.filter(([c]) => c === 10).map(([, v]) => +v))).toBeCloseTo(11 - MARGIN, 4);
    expect(pageToDXF(p, 'mm')).toContain('279.4');
  });

  it('gives the same model revision until a part changes', () => {
    const { doc, g } = cabinet();
    const r = modelRevision(doc);
    g.name = 'Other';
    expect(modelRevision(doc)).toBe(r);
    g.children[0].matrix.multiply(new Matrix4().makeTranslation(0.01, 0, 0));
    expect(modelRevision(doc)).not.toBe(r);
  });
});

describe('WB-029 assembly steps', () => {
  const plan = (doc: WorkbenchDocument, g: Group) => doc.transact('Steps', () => editPlans(doc, (p) => { const a = { group: g.id, steps: suggestSteps(doc, g, p) }; p.assemblies.push(a); return a; }));

  it('uses every part once, doors last, and prints ids, joints and the revision', () => {
    const { doc, g } = cabinet({ ...hw, doorStyle: 'shaker' });
    const a = plan(doc, g);
    const used = a.steps.flatMap((s) => s.parts.map((q) => q.id));
    expect(new Set(used).size).toBe(used.length);
    expect(used.sort((x, y) => x - y)).toEqual(assemblyParts(doc, g).map((q) => q.id).sort((x, y) => x - y));
    expect(a.steps[a.steps.length - 1].title).toMatch(/^Assemble .*door/i);
    const pages = renderAssembly(doc, a, O);
    const all = pages.flatMap(texts);
    for (const id of used) expect(all.filter((t) => t.startsWith(partId(id))).length).toBeGreaterThan(1);
    expect(all.some((t) => t.startsWith('Rabbet'))).toBe(true);
    expect(all.some((t) => t.includes(modelRevision(doc, g)))).toBe(true);
    expect(pages.flatMap((p) => p.warnings)).toEqual([]);
    expect(new TextDecoder('latin1').decode(pagesToPDF(pages))).toContain('not a certified fabrication drawing');
  });

  it('flags changed, missing and new parts, but not a moved cabinet, and can be brought up to date', () => {
    const { doc, g } = cabinet();
    const a = plan(doc, g);
    g.matrix.makeTranslation(100, 0, 0);
    expect(checkAssembly(doc, a).stale).toBe(false);
    const [first, second] = g.children;
    first.matrix.multiply(new Matrix4().makeTranslation(1, 0, 0));
    g.remove(second);
    const extra = box(doc, 'Cleat', [0, 0, 0], [1, 1, 1], g);
    const c = checkAssembly(doc, a);
    const flat = [...c.steps.values()];
    expect(flat.flatMap((s) => s.changed)).toEqual([first.id]);
    expect(flat.flatMap((s) => s.missing)).toEqual([second.id]);
    expect(c.unused.map((q) => q.id)).toEqual([extra.id]);
    expect(renderAssembly(doc, a, O).flatMap((p) => p.warnings).join()).toMatch(/OUT OF DATE/);
    editPlans(doc, (p) => updateAssembly(doc, a, p));
    expect(checkAssembly(doc, a).stale).toBe(false);
    movePart(a, extra.id, a.steps[0].id);
    expect(a.steps[0].parts.map((q) => q.id)).toContain(extra.id);
    expect(a.steps.flatMap((s) => s.parts).filter((q) => q.id === extra.id)).toHaveLength(1);
  });

  it('knows a rebuilt cabinet has new parts', () => {
    const { doc, g } = cabinet();
    const a = plan(doc, g);
    buildCabinetInto(doc, g, { ...CABINET_DEFAULTS.base, width: 30 });
    expect(checkAssembly(doc, a).stale).toBe(true);
  });
});

describe('WB-032 fabrication data', () => {
  const get = (doc: WorkbenchDocument, g: Group) => collectProfiles({ groups: [g] }, { drilling: true, verify: true, partName: (q) => doc.partName(q) });

  it('exports the drilled side of a cabinet side at the full size of the part', () => {
    const { doc, g } = cabinet(hw);
    for (const side of g.children.filter((c) => /side/i.test(c.name))) {
      const set = get(doc, side);
      expect(set.warnings).toEqual([]);
      const [item] = set.items;
      const s = side.mesh.bounds().getSize(new Vector3());
      const p = profileSize(item);
      expect([p.width, p.height].sort((a, b) => a - b)[0]).toBeCloseTo(Math.min(s.y, s.z), 6);
      expect(Math.max(p.width, p.height)).toBeCloseTo(Math.max(s.y, s.z), 6);
      expect(item.paths.some((q) => q.layer === 'POCKET')).toBe(true);
      expect(item.holes!.length).toBeGreaterThan(4);
      // measured the way the cut list says: from the front edge and the bottom edge
      const op = (side.attributes.machining as { ops: { kind: string; offset: number; offset2: number }[] }).ops.find((o) => o.kind === 'drill')!;
      const h = item.holes![0];
      expect(Math.min(h.x, p.width - h.x)).toBeCloseTo(op.offset, 6);
      expect(h.y).toBeCloseTo(op.offset2, 6);
    }
  });

  it('writes holes as circles with diameter and depth in the layer, in real units', () => {
    const { doc, g } = cabinet(hw);
    const set = get(doc, g);
    const dxf = exportProfileDXF(set, { unit: 'mm', drilling: true } as never);
    expect(dxf).toMatch(/DRILL_D5MM_Z\d/);
    expect(dxf).toContain('CENTER_LINE');
    expect(dxf).toMatch(/CIRCLE[\s\S]{0,200}? 40\r\n2\.5\r\n/);
    const csv = exportFabricationCSV(set, { unit: 'mm', project: '=Bad', date: '2026-01-01', revision: 'ABC123' });
    expect(csv).toContain('Units,millimetres');
    expect(csv).toContain(`"'=Bad"`);
    const cells = csv.split('\r\n').find((l) => l.includes('DRILL_D5MM'))!.split(',');
    expect(cells[0]).toMatch(/^P\d+$/);
    expect(cells[4]).toBe('5');
    expect(layoutProfiles(set, { unit: 'in' }).parts).toHaveLength(set.items.length);
  });

  it('places dowel holes on both parts so they meet, also after a mirror', () => {
    const doc = new WorkbenchDocument();
    const side = box(doc, 'Side', [0, 0, 0], [0.75, 12, 30]);
    const shelf = box(doc, 'Shelf', [0.75, 0, 10], [20, 12, 0.75]);
    const holes = (g: Group) => {
      const o = (g.attributes.machining as { ops: { count: number; pos: { at: P3; step: P3; dir: P3 } }[] }).ops[0];
      const w = g.worldMatrix();
      return Array.from({ length: o.count }, (_, i) => new Vector3(...o.pos.at).add(g.mesh.bounds().min).addScaledVector(new Vector3(...o.pos.step), i).applyMatrix4(w));
    };
    doc.transact('Join', () => addJoint(doc, side, shelf, { ...defaultJoint('dowel'), depth: 0.5, count: 3 }));
    holes(side).forEach((p, i) => expect(p.distanceTo(holes(shelf)[i])).toBeLessThan(1e-9));
    const before = holes(side);
    side.matrix.premultiply(new Matrix4().makeScale(1, -1, 1));
    doc.bakeScale(side);
    holes(side).forEach((p, i) => { expect(p.y).toBeCloseTo(-before[i].y, 9); expect(p.z).toBeCloseTo(before[i].z, 9); });
    expect(get(doc, side).items[0].holes).toHaveLength(3);
    expect(get(doc, shelf).warnings.join()).toMatch(/holes in its edges/);
  });

  it('leaves out drilling that no longer fits, and warns about stepped outlines', () => {
    const { doc, g } = cabinet(hw);
    const side = g.children.find((c) => /side/i.test(c.name))!;
    side.mesh.applyMatrix(side.mesh.verts.keys(), new Matrix4().makeScale(1, 1, 1.1));
    const set = get(doc, side);
    expect(set.warnings.join()).toMatch(/resized after its drilling/);
    expect(set.items[0].holes).toEqual([]);
    expect(shopCsv([], [], {} as never, { fmt: String } as never)).toBe('');
  });
});
