// Assembly instructions: ordered steps that name parts by their stable ids, drawn exploded, with a warning
// when a part has changed, moved or gone since its step was written.
import { Vector3 } from 'three';
import type { Group, WorkbenchDocument } from './document';
import { type CollectOptions, boundsOf, collectSolids, fingerprint, layerLines, type P2, projectSolids, type Seg } from './hiddenLine';
import { describeOp, readMachining, shopLength } from './joinery';
import { type AssemblyPlan, type AssemblyStep, MARGIN, type Plans, SCALES, type StepPart, TITLE_HEIGHT, scaleText } from './plans';
import { textWidth } from './pdf';
import { GREY, INK, type Page, type Prim, RED, frame, line, modelRevision, partId, viewBasis } from './sheetDrawing';
import { type UnitSettings, formatLength } from './units';

/** Visible parts (groups with faces of their own) in an assembly, in model order. */
export function assemblyParts(doc: WorkbenchDocument, group: Group): Group[] {
  return [...group.walk()].filter((g) => g.mesh.faces.size > 0 && (g !== doc.root) && doc.isGroupShown(g));
}

/** Shape and place inside the assembly, so moving the whole cabinet changes nothing. */
export function partSignature(assembly: Group, part: Group): string {
  return fingerprint([{ group: part, matrix: assembly.worldMatrix().invert().multiply(part.worldMatrix()) }]);
}

const stepPart = (assembly: Group, g: Group): StepPart => ({ id: g.id, sig: partSignature(assembly, g) });

/**
 * A first order to edit: from the ground up, the biggest pieces first, copies together. Pieces of a
 * subassembly (a door) share a step, and those come last because they cover the rest.
 */
export function suggestSteps(doc: WorkbenchDocument, group: Group, p: Plans): AssemblyStep[] {
  const parts = assemblyParts(doc, group);
  if (!parts.length) throw new Error('There are no visible parts to assemble');
  // open single wrappers, so a model holding one cabinet is split into the cabinet's parts
  let top = group;
  while (top.children.length === 1 && !top.mesh.faces.size && top.children[0].children.length) top = top.children[0];
  const steps = new Map<string, { title: string; parts: Group[]; sub: boolean; z: number; size: number }>();
  for (const g of parts) {
    let child = g;
    while (child.parent && child.parent !== top && child !== top) child = child.parent;
    const sub = child !== g || (child.children.length > 0 && child !== top);
    const name = doc.partName(sub ? child : g);
    const key = sub ? `s${child.id}` : `p${name}`;
    const b = g.worldBounds();
    const d = b.getSize(new Vector3()).toArray().sort((x, y) => y - x);
    const s = steps.get(key);
    if (s) { s.parts.push(g); s.z = Math.min(s.z, b.min.z); s.size = Math.max(s.size, d[0] * d[1]); }
    else steps.set(key, { title: sub ? `Assemble ${name}` : '', parts: [g], sub, z: b.min.z, size: d[0] * d[1] });
  }
  return [...steps.values()]
    .sort((a, b) => Number(a.sub) - Number(b.sub) || (Math.abs(a.z - b.z) > 0.01 ? a.z - b.z : b.size - a.size))
    .map((s, i) => ({
      id: p.nextId++, note: '', parts: s.parts.map((g) => stepPart(group, g)),
      title: s.title || `${i ? 'Add' : 'Start with'} ${doc.partName(s.parts[0])}${s.parts.length > 1 ? ` (${s.parts.length})` : ''}`,
    }));
}

export interface PlanCheck {
  /** Per step id: parts that are gone, hidden, or different from when the step was written. */
  steps: Map<number, { missing: number[]; changed: number[] }>;
  /** Parts no step uses. */
  unused: Group[];
  stale: boolean;
}

export function checkAssembly(doc: WorkbenchDocument, plan: AssemblyPlan): PlanCheck {
  const group = doc.findGroup(plan.group);
  const parts = new Map((group ? assemblyParts(doc, group) : []).map((g) => [g.id, g]));
  const steps: PlanCheck['steps'] = new Map();
  const used = new Set<number>();
  let stale = !group;
  for (const s of plan.steps) {
    const r = { missing: [] as number[], changed: [] as number[] };
    for (const p of s.parts) {
      const g = parts.get(p.id);
      used.add(p.id);
      if (!g) r.missing.push(p.id);
      else if (partSignature(group!, g) !== p.sig) r.changed.push(p.id);
    }
    if (r.missing.length || r.changed.length) stale = true;
    steps.set(s.id, r);
  }
  const unused = [...parts.values()].filter((g) => !used.has(g.id));
  return { steps, unused, stale: stale || unused.length > 0 };
}

/** Accept the model as it is now: forget missing parts, re-read changed ones, and put new parts in a last step. */
export function updateAssembly(doc: WorkbenchDocument, plan: AssemblyPlan, p: Plans): void {
  const group = doc.findGroup(plan.group);
  if (!group) throw new Error('The assembly was deleted from the model');
  const parts = new Map(assemblyParts(doc, group).map((g) => [g.id, g]));
  const { unused } = checkAssembly(doc, plan);
  for (const s of plan.steps) s.parts = s.parts.filter((q) => parts.has(q.id)).map((q) => stepPart(group, parts.get(q.id)!));
  plan.steps = plan.steps.filter((s) => s.parts.length || s.note);
  if (unused.length) plan.steps.push({ id: p.nextId++, title: 'Add the remaining parts', note: '', parts: unused.map((g) => stepPart(group, g)) });
}

/** Put a part in another step, once. */
export function movePart(plan: AssemblyPlan, part: number, toStep: number): void {
  const to = plan.steps.find((s) => s.id === toStep);
  const held = plan.steps.flatMap((s) => s.parts).find((q) => q.id === part);
  if (!to || !held) return;
  for (const s of plan.steps) s.parts = s.parts.filter((q) => q.id !== part);
  to.parts.push(held);
}

export interface AssemblyOptions { units: UnitSettings; project: string; date: string }

const ROW = 0.17;

/** Letter pages: the whole assembly with its parts list, then one page per step. */
export function renderAssembly(doc: WorkbenchDocument, plan: AssemblyPlan, o: AssemblyOptions): Page[] {
  const group = doc.findGroup(plan.group);
  if (!group) throw new Error('The assembly was deleted from the model');
  const parts = new Map(assemblyParts(doc, group).map((g) => [g.id, g]));
  if (!parts.size) throw new Error('There are no visible parts to assemble');
  const check = checkAssembly(doc, plan);
  const fmt = (n: number) => formatLength(n, o.units);
  const exact = (n: number) => shopLength(n, o.units);
  const opts: CollectOptions = { isTagVisible: (t) => doc.isTagVisible(t), partName: (g) => doc.partName(g) };
  const [W, H] = [11, 8.5];
  const revision = modelRevision(doc, group);
  const pages: Page[] = [];
  const page = (name: string): Page => { const p: Page = { name, width: W, height: H, prims: [], warnings: [], frames: [] }; pages.push(p); return p; };
  const text = (p: Page, s: string, at: P2, size: number, t: Partial<Extract<Prim, { k: 'text' }>> = {}) => p.prims.push({ k: 'text', layer: 'TEXT', at, text: s, size, color: INK, ...t });
  const fit = (s: string, size: number, max: number, bold = false) => { let c = s; while (c.length > 1 && textWidth(c, size, bold) > max) c = c.slice(0, -1); return c === s ? s : `${c.slice(0, -1)}…`; };
  const wrap = (s: string, size: number, max: number): string[] => {
    const out: string[] = [];
    for (const para of s.split(/\r?\n/)) {
      let cur = '';
      for (const word of para.split(/\s+/)) {
        const next = cur ? `${cur} ${word}` : word;
        if (cur && textWidth(next, size) > max) { out.push(cur); cur = word; } else cur = next;
      }
      if (cur) out.push(cur);
    }
    return out.map((l) => fit(l, size, max));
  };
  const basis = viewBasis('iso');
  const bottom = H - MARGIN - TITLE_HEIGHT - 0.15;

  /** Draw parts from the corner inside a box on the page. Returns the scale used. */
  const picture = (p: Page, box: [number, number, number, number], shown: Set<number>, fresh: Set<number>, moved: Map<number, Vector3>, labels: Set<number>): number => {
    const solids = collectSolids(group, { ...opts, include: (g) => shown.has(g.id), offset: (g) => moved.get(g.id) });
    const flat = (v: Vector3): P2 => [v.dot(basis.u), v.dot(basis.v)];
    const pts = solids.flatMap((s) => s.verts.map(flat));
    if (!pts.length) return 1;
    const ext = (k: 0 | 1) => pts.reduce(([a, b], q) => [Math.min(a, q[k]), Math.max(b, q[k])], [Infinity, -Infinity]);
    const [[x0, x1], [y0, y1]] = [ext(0), ext(1)];
    const need = Math.max((x1 - x0) / (box[2] - box[0]), (y1 - y0) / (box[3] - box[1]), 1e-6);
    const scale = SCALES.find((s) => s >= need) ?? Math.ceil(need);
    const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const to = ([x, y]: P2): P2 => [cx + (x - (x0 + x1) / 2) / scale, cy - (y - (y0 + y1) / 2) / scale];
    const pr = projectSolids(solids, basis, { labels: true });
    const [heavy, light] = layerLines(pr.visible.filter((s) => fresh.has(s.part)), pr.visible.filter((s) => !fresh.has(s.part)));
    const draw = (s: Seg, w: number, color: string) => p.prims.push(line(to(s.a), to(s.b), 'VISIBLE', w, color));
    for (const s of light) draw(s, 0.35, GREY);
    for (const s of heavy) draw(s, 0.8, INK);
    // where each part goes
    for (const [id, v] of moved) if (shown.has(id) && v.length() > 1e-6) {
      const c = boundsOf(solids.filter((s) => s.part === id)).getCenter(new Vector3());
      p.prims.push(line(to(flat(c)), to(flat(c.clone().sub(v))), 'CENTER', 0.45, RED, [0.08, 0.05]));
    }
    const seen = new Map(pr.labels.map((l) => [l.part, l.at]));
    for (const id of labels) {
      const mine = solids.filter((s) => s.part === id);
      if (!mine.length) continue;
      const [x, y] = to(seen.get(id) ?? flat(boundsOf(mine).getCenter(new Vector3())));
      const t = partId(id);
      const half = textWidth(t, 0.1, true) / 2 + 0.03;
      p.prims.push({ k: 'fill', layer: 'FILL', loops: [[[x - half, y - 0.075], [x + half, y - 0.075], [x + half, y + 0.055], [x - half, y + 0.055]]], color: '#ffffff' });
      // a part that can't be seen in this view is still named, in grey
      text(p, t, [x, y + 0.025], 0.1, { bold: true, align: 'center', color: seen.has(id) ? INK : GREY });
    }
    return scale;
  };

  const all = new Set(parts.keys());
  const stepOf = new Map<number, number>();
  plan.steps.forEach((s, i) => s.parts.forEach((q) => stepOf.set(q.id, i + 1)));
  const name = group === doc.root ? o.project : doc.partName(group);
  const info = (g: Group) => {
    const [t, w, l] = g.mesh.bounds().getSize(new Vector3()).toArray().sort((a, b) => a - b);
    return { size: `${fmt(t)} × ${fmt(w)} × ${fmt(l)}`, material: String(g.attributes.material ?? '') };
  };

  // ----- cover: the finished assembly and what goes into it
  const cover = page('Overview');
  text(cover, fit(`Assembly: ${name}`, 0.24, W - 1, true), [MARGIN + 0.15, MARGIN + 0.35], 0.24, { bold: true });
  text(cover, `${parts.size} part${parts.size === 1 ? '' : 's'}, ${plan.steps.length} step${plan.steps.length === 1 ? '' : 's'}. Model revision ${revision}.`, [MARGIN + 0.15, MARGIN + 0.58], 0.12, { color: GREY });
  const problems: string[] = [];
  const stale = [...check.steps.values()].some((r) => r.missing.length || r.changed.length);
  if (stale) problems.push('OUT OF DATE: parts changed after these steps were written. See the steps marked in red.');
  if (check.unused.length) problems.push(`Not in any step: ${check.unused.map(partId).join(', ')}`);
  let y = MARGIN + 0.8;
  for (const l of problems.flatMap((t) => wrap(t, 0.11, W - 1.2)).slice(0, 6)) { text(cover, l, [MARGIN + 0.15, y], 0.11, { bold: true, color: RED }); y += 0.16; }
  cover.warnings.push(...problems);
  const scaleAll = picture(cover, [MARGIN + 0.3, y + 0.1, 5.2, bottom - 0.1], all, all, new Map(), all);
  const cols: [string, number][] = [['ID', 0], ['Part', 0.55], ['T × W × L', 2.0], ['Material', 3.75], ['Step', 4.75]];
  let p = cover;
  let x = 5.45;
  let top = y + 0.1;
  const header = () => { for (const [t, dx] of cols) text(p, t, [x + dx, top], 0.09, { bold: true, color: GREY }); p.prims.push(line([x, top + 0.05], [x + 5.05, top + 0.05], 'FRAME', 0.5, GREY)); y = top + ROW + 0.03; };
  header();
  for (const g of parts.values()) {
    if (y > bottom) {
      // the list goes on in two columns on pages of its own
      if (p === cover || x > 5) { p = page('Parts list'); text(p, 'Parts list, continued', [MARGIN + 0.15, MARGIN + 0.35], 0.18, { bold: true }); x = MARGIN + 0.05; } else x = 5.52;
      top = MARGIN + 0.65;
      header();
    }
    const { size, material } = info(g);
    const cells = [partId(g), doc.partName(g), size, material || '-', String(stepOf.get(g.id) ?? '-')];
    cells.forEach((c, i) => text(p, fit(c, 0.09, (cols[i + 1]?.[1] ?? 5.05) - cols[i][1] - 0.06), [x + cols[i][1], y], 0.09, i ? {} : { bold: true }));
    y += ROW;
  }
  const scales = new Map<Page, string>([[cover, scaleText(scaleAll)]]);

  // ----- steps
  const placed = new Set<number>();
  plan.steps.forEach((s, i) => {
    const pg = page(`Step ${i + 1}`);
    const r = check.steps.get(s.id)!;
    text(pg, fit(`${i + 1}. ${s.title}`, 0.22, W - 1, true), [MARGIN + 0.15, MARGIN + 0.35], 0.22, { bold: true });
    let ty = MARGIN + 0.58;
    const alerts = [
      ...(r.missing.length ? [`Out of date: ${r.missing.map(partId).join(', ')} ${r.missing.length === 1 ? 'is' : 'are'} no longer in the model.`] : []),
      ...(r.changed.length ? [`Out of date: ${r.changed.map(partId).join(', ')} changed after this step was written.`] : []),
    ];
    pg.warnings.push(...alerts);
    for (const l of alerts.flatMap((t) => wrap(t, 0.11, W - 1.2)).slice(0, 4)) { text(pg, l, [MARGIN + 0.15, ty], 0.11, { bold: true, color: RED }); ty += 0.17; }
    const notes = wrap(s.note, 0.12, W - 1.2);
    for (const l of notes.slice(0, 8)) { text(pg, l, [MARGIN + 0.15, ty], 0.12); ty += 0.18; }
    if (notes.length > 8) pg.warnings.push('The note is too long for the page; the end is left out.');
    const here = s.parts.map((q) => parts.get(q.id)).filter((g): g is Group => !!g);
    const fresh = new Set(here.map((g) => g.id));
    const shown = new Set([...placed, ...fresh]);
    const moved = explode(here, [...shown].map((q) => parts.get(q)!), placed.size > 0);
    const listTop = ty + 0.1;
    if (here.length) scales.set(pg, scaleText(picture(pg, [MARGIN + 0.3, ty + 0.1, 6.5, bottom - 0.1], shown, fresh, moved, fresh)));
    let ly = listTop + 0.1;
    let cut = 0;
    const put = (t: string, size: number, dx: number, more: Partial<Extract<Prim, { k: 'text' }>> = {}) => {
      for (const l of wrap(t, size, 3.75 - dx)) { if (ly > bottom) { cut++; return; } text(pg, l, [6.75 + dx, ly], size, more); ly += size * 1.45; }
    };
    for (const g of here) {
      const { size, material } = info(g);
      put(`${partId(g)} ${doc.partName(g)}`, 0.12, 0, { bold: true });
      put(`${size}${material ? `, ${material}` : ''}`, 0.1, 0.15, { color: GREY });
      for (const op of readMachining(g.attributes.machining)?.ops ?? []) put(describeOp(op, exact), 0.09, 0.15);
      ly += 0.06;
    }
    if (cut) { text(pg, 'More joinery is listed in the Cut List.', [6.75, bottom + 0.1], 0.09, { color: GREY }); }
    for (const q of fresh) placed.add(q);
  });
  pages.forEach((q, i) => q.prims.push(...frame(q, { project: o.project, title: `Assembly of ${name}: ${q.name}`, date: o.date, number: `${i + 1} of ${pages.length}`, scale: scales.get(q) ?? '-', paper: 'Letter (ANSI A)', units: o.units, revision })));
  return pages;
}

/** Pull a step's parts away from the middle, each along the axis it is furthest out on. */
function explode(fresh: Group[], shown: Group[], onto: boolean): Map<number, Vector3> {
  const out = new Map<number, Vector3>();
  if (!shown.length || (!onto && fresh.length < 2)) return out;
  const box = shown[0].worldBounds();
  for (const g of shown) box.union(g.worldBounds());
  const own = fresh.length ? fresh[0].worldBounds() : box.clone();
  for (const g of fresh) own.union(g.worldBounds());
  const size = box.getSize(new Vector3());
  const reach = Math.max(size.x, size.y, size.z) * 0.22;
  const c = (onto ? box : own).getCenter(new Vector3());
  for (const g of fresh) {
    const d = g.worldBounds().getCenter(new Vector3()).sub(c);
    const rel = [d.x / Math.max(size.x, 1e-6), d.y / Math.max(size.y, 1e-6), d.z / Math.max(size.z, 1e-6)];
    let k = 2;
    for (const i of [0, 1, 2]) if (Math.abs(rel[i]) > Math.abs(rel[k]) + 0.02) k = i;
    // something in the middle goes in from the front
    const v = new Vector3();
    if (Math.abs(rel[k]) < 0.05) v.y = -reach * 1.6;
    else v.setComponent(k, Math.sign(rel[k]) * reach);
    out.set(g.id, v);
  }
  return out;
}
