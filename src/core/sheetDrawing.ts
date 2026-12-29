// Turns a saved sheet into lines, fills and text on paper. The preview, PDF, SVG and DXF are all written
// from this one list, so they can't disagree. Paper coordinates are inches from the top left, y down.
import { dimensionText } from './document';
import { Box3, Vector3 } from 'three';
import type { Group, WorkbenchDocument } from './document';
import { planeBasis } from './geom';
import {
  type Cap, type P2, type Seg, type Solid, type ViewBasis, boundsOf, clipToLoops, collectSolids, cutSolids, fingerprint, layerLines, planeOf, projectSolids,
} from './hiddenLine';
import { MARGIN, PAPERS, type Plans, type SectionStyle, type Sheet, type SheetView, TITLE_HEIGHT, VIEW_NAMES, type ViewDir, paperSize, scaleText, styleFor } from './plans';
import { textWidth } from './pdf';
import { type UnitSettings, formatLength } from './units';

export type SheetLayer = 'FILL' | 'HATCH' | 'HIDDEN' | 'VISIBLE' | 'CUT' | 'CENTER' | 'DIM' | 'TEXT' | 'FRAME';
export const SHEET_LAYERS: SheetLayer[] = ['FILL', 'HATCH', 'HIDDEN', 'VISIBLE', 'CUT', 'CENTER', 'DIM', 'TEXT', 'FRAME'];
/** Widths are points; everything else is paper inches. */
export type Prim =
  | { k: 'line'; layer: SheetLayer; a: P2; b: P2; w: number; color: string; dash?: number[] }
  | { k: 'fill'; layer: 'FILL'; loops: P2[][]; color: string }
  | { k: 'text'; layer: 'TEXT' | 'DIM'; at: P2; text: string; size: number; color: string; bold?: boolean; align?: 'left' | 'center' | 'right'; rotate?: number };
export interface Page { name: string; width: number; height: number; prims: Prim[]; warnings: string[]; /** Where each view landed, for picking and dragging. */ frames: { view: number; x0: number; y0: number; x1: number; y1: number }[] }

export const INK = '#1f2b3d';
export const GREY = '#616e80';
export const RED = '#bf1a1a';
const DASH = [0.09, 0.045];
const CHAIN = [0.25, 0.05, 0.05, 0.05];
export const NOT_CERTIFIED = 'Informative plan, not a certified fabrication drawing. Check sizes before cutting.';

/** How a part is named on paper. It is the part's own id, so it stays the same when the model is saved, reordered or renamed. */
export const partId = (g: number | Group) => `P${typeof g === 'number' ? g : g.id}`;

export function modelRevision(doc: WorkbenchDocument, root: Group = doc.root): string {
  const parts = [...root.walk()].filter((g) => g.mesh.faces.size && doc.isGroupShown(g));
  return fingerprint(parts.map((group) => ({ group, matrix: group.worldMatrix() }))).slice(0, 6);
}

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const neg = (v: Vector3) => v.clone().negate();
export function viewBasis(dir: ViewDir, section?: { normal: Vector3 }): ViewBasis {
  switch (dir) {
    case 'front': return { u: X, v: Z, n: neg(Y) };
    case 'back': return { u: neg(X), v: Z, n: Y };
    case 'right': return { u: Y, v: Z, n: X };
    case 'left': return { u: neg(Y), v: Z, n: neg(X) };
    case 'top': return { u: X, v: Y, n: Z };
    case 'bottom': return { u: X, v: neg(Y), n: neg(Z) };
    case 'section': if (section) return { ...planeBasis(section.normal), n: section.normal.clone() };
    // falls through: a section whose plane is gone is drawn from the corner
    case 'iso': {
      const n = new Vector3(1, -1, 1).normalize();
      const v = Z.clone().addScaledVector(n, -n.z).normalize();
      return { u: new Vector3().crossVectors(v, n), v, n };
    }
  }
}

const hatchDirs: Record<SectionStyle['hatch'], { angle: number; gap: number }[]> = {
  none: [], diagonal: [{ angle: 45, gap: 0.08 }], wide: [{ angle: 45, gap: 0.16 }], cross: [{ angle: 45, gap: 0.1 }, { angle: 135, gap: 0.1 }],
};

/**
 * Fill, hatch and outline the cut faces (paper coordinates). Where parts overlap, the one with the higher
 * priority wins; at the same priority the earlier part does, so the result never depends on drawing luck.
 */
export function drawCaps(caps: readonly { cap: Cap; loops: P2[][] }[], style: (tag: string) => SectionStyle): Prim[] {
  const order = caps.map((c, i) => ({ ...c, i, s: style(c.cap.tag) })).sort((a, b) => b.s.priority - a.s.priority || a.i - b.i);
  const box = (loops: P2[][]) => loops.flat().reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
  const boxes = order.map((o) => box(o.loops));
  const fills: Prim[] = [], hatch: Prim[] = [], lines: Prim[] = [];
  // neighbours lean opposite ways, so a joint between two parts shows
  const lean = new Map<number, number>();
  for (const [k, o] of order.entries()) {
    const over = order.slice(0, k).filter((_, j) => boxes[j][0] < boxes[k][2] && boxes[j][2] > boxes[k][0] && boxes[j][1] < boxes[k][3] && boxes[j][3] > boxes[k][1]);
    const trim = (s: Seg) => over.reduce((left, h) => left.flatMap((q) => clipToLoops(q, h.loops, 'outside')), [s]);
    const fill = o.s.fill === 'part' ? o.cap.color ?? '#e6e9ed' : o.s.fill;
    // painted back to front: the winner goes on last, and white covers a loser's fill when it has none
    fills.unshift({ k: 'fill', layer: 'FILL', loops: o.loops, color: fill === 'none' ? '#ffffff' : fill });
    const near = order.slice(0, k).filter((_, j) => boxes[j][0] <= boxes[k][2] + 0.02 && boxes[j][2] >= boxes[k][0] - 0.02 && boxes[j][1] <= boxes[k][3] + 0.02 && boxes[j][3] >= boxes[k][1] - 0.02);
    const votes = near.reduce((n, h) => n + (lean.get(h.i) ? 1 : -1), 0);
    const flip = near.length > 0 && votes <= 0 ? 1 : 0;
    lean.set(o.i, flip);
    const [x0, y0, x1, y1] = boxes[k];
    for (const { angle, gap } of hatchDirs[o.s.hatch]) {
      const a = ((angle + flip * 90) * Math.PI) / 180;
      const [dx, dy] = [Math.cos(a), Math.sin(a)];
      const at = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => x * dy - y * dx);
      const reach = Math.hypot(x1 - x0, y1 - y0);
      const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
      const along = cx * dx + cy * dy;
      for (let n = Math.ceil(Math.min(...at) / gap); n * gap < Math.max(...at); n++) {
        const q = n * gap + gap * 0.013; // off round numbers, where corners are
        const [ox, oy] = [q * dy + along * dx, -q * dx + along * dy];
        const s: Seg = { a: [ox - dx * reach, oy - dy * reach], b: [ox + dx * reach, oy + dy * reach], part: o.cap.part };
        for (const piece of clipToLoops(s, o.loops, 'inside').flatMap(trim)) hatch.push({ k: 'line', layer: 'HATCH', a: piece.a, b: piece.b, w: 0.3, color: o.s.color });
      }
    }
    for (const l of o.loops) l.forEach((a, i) => {
      for (const s of trim({ a, b: l[(i + 1) % l.length], part: o.cap.part })) lines.push({ k: 'line', layer: 'CUT', a: s.a, b: s.b, w: o.s.weight, color: o.s.color });
    });
  }
  return [...fills, ...hatch, ...lines];
}

export interface SheetOptions {
  units: UnitSettings;
  project: string;
  date: string;
  /** "2 of 5". */
  number?: string;
  /** Keeps worked-out views between redraws; clear it when the model changes. */
  cache?: Map<string, unknown>;
}

interface ViewGeometry { visible: Seg[]; hidden: Seg[]; labels: { part: number; at: P2 }[]; caps: { cap: Cap; loops: P2[][] }[]; open: Seg[]; box: Box3; warnings: string[] }

export function line(a: P2, b: P2, layer: SheetLayer, w: number, color = INK, dash?: number[]): Prim {
  return { k: 'line', layer, a, b, w, color, ...(dash ? { dash } : {}) };
}

function geometryOf(doc: WorkbenchDocument, w: SheetView, basis: ViewBasis): ViewGeometry {
  const root = w.group == null ? doc.root : doc.findGroup(w.group);
  const warnings: string[] = [];
  const all = root ? collectSolids(root, { isTagVisible: (t) => doc.isTagVisible(t), partName: (g) => doc.partName(g) }) : [];
  const plane = w.section == null ? undefined : doc.sections.find((s) => s.id === w.section);
  let solids: Solid[] = all;
  const flat = (p: Vector3): P2 => [p.dot(basis.u), p.dot(basis.v)];
  let caps: ViewGeometry['caps'] = [];
  let open: Seg[] = [];
  if (plane) {
    const cut = cutSolids(all, plane);
    solids = cut.solids;
    warnings.push(...cut.warnings);
    if (all.length && !solids.length) warnings.push('The section cuts away everything in this view.');
    // nothing is left in front of a cut face seen from its open side, so it is never hidden
    if (planeOf(plane).normal.dot(basis.n) > 1e-6) caps = cut.caps.map((cap) => ({ cap, loops: cap.loops.map((l) => l.map(flat)) }));
    open = cut.open.map((s) => ({ a: flat(s.a), b: flat(s.b), part: s.part }));
  }
  const p = projectSolids(solids, basis, { hidden: w.hidden !== 'hide', labels: w.ids });
  let hidden = p.hidden;
  for (const c of caps) hidden = hidden.flatMap((s) => clipToLoops(s, c.loops, 'outside'));
  // the outline of a cut is drawn once, by the cut
  const outline = caps.flatMap((c) => c.loops.flatMap((l) => l.map((a, i) => ({ a, b: l[(i + 1) % l.length], part: c.cap.part }))));
  const [, visible, rest] = layerLines([...outline, ...open], p.visible, hidden);
  return { visible, hidden: rest, labels: p.labels, caps, open, box: boundsOf(all), warnings };
}

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
/** Section planes used on a sheet, in order: the first is A. */
export function sectionLetters(sheet: Sheet): Map<number, string> {
  const out = new Map<number, string>();
  for (const w of sheet.views) if (w.section != null && !out.has(w.section)) out.set(w.section, LETTERS[out.size % LETTERS.length] + (out.size >= LETTERS.length ? '2' : ''));
  return out;
}

export function renderSheet(doc: WorkbenchDocument, plans: Plans, sheet: Sheet, o: SheetOptions): Page {
  const [width, height] = paperSize(sheet);
  const page: Page = { name: sheet.name, width, height, prims: [], warnings: [], frames: [] };
  const fmt = (n: number) => formatLength(n, o.units);
  const letters = sectionLetters(sheet);
  for (const w of sheet.views) {
    const plane = w.section == null ? undefined : doc.sections.find((s) => s.id === w.section);
    const title = `${w.dir === 'section' ? '' : VIEW_NAMES[w.dir]}${w.section == null ? '' : `${w.dir === 'section' ? 'Section' : ', section'} ${letters.get(w.section)}-${letters.get(w.section)}`}`;
    const put = page.prims;
    const warn = (t: string) => page.warnings.push(`${title}: ${t}`);
    if (w.group != null && !doc.findGroup(w.group)) warn('the part it showed was deleted. Choose another or remove the view.');
    const basis = viewBasis(w.dir, plane && planeOf(plane));
    // the plane may have been deleted: say so instead of drawing something else under its name
    const lost = w.section != null && !plane;
    if (lost) warn('its section plane was deleted. Choose another or remove the view.');
    const key = JSON.stringify([w.dir, w.section, w.hidden !== 'hide', w.ids, w.group]);
    const g = (o.cache?.get(key) as ViewGeometry | undefined)
      ?? (lost && w.dir === 'section' ? { visible: [], hidden: [], labels: [], caps: [], open: [], box: new Box3().makeEmpty(), warnings: [] } : geometryOf(doc, w, basis));
    o.cache?.set(key, g);
    g.warnings.forEach(warn);
    const anchor = new Vector3(...w.anchor);
    const [au, av] = [anchor.dot(basis.u), anchor.dot(basis.v)];
    const to = ([x, y]: P2): P2 => [w.at[0] + (x - au) / w.scale, w.at[1] - (y - av) / w.scale];
    const at = (p: Vector3) => to([p.dot(basis.u), p.dot(basis.v)]);
    const seg = (s: Seg, layer: SheetLayer, pt: number, dash?: number[], color = INK) => {
      const [a, b] = [to(s.a), to(s.b)];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 5e-4) put.push(line(a, b, layer, pt, color, dash));
    };
    put.push(...drawCaps(g.caps.map((c) => ({ cap: c.cap, loops: c.loops.map((l) => l.map(to)) })), (tag) => styleFor(plans, tag)));
    for (const s of g.hidden) seg(s, 'HIDDEN', 0.3, w.hidden === 'dash' ? DASH : undefined, GREY);
    for (const s of g.visible) seg(s, 'VISIBLE', 0.55);
    if (w.section != null) for (const s of g.open) seg(s, 'CUT', styleFor(plans, '').weight, undefined, styleFor(plans, '').color);

    // the view's extent on paper, from the whole model so it doesn't jump when a section moves
    const corners: P2[] = [];
    const b = g.box;
    if (!b.isEmpty()) for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) corners.push(at(new Vector3(x, y, z)));
    else corners.push([w.at[0] - 0.5, w.at[1] - 0.3], [w.at[0] + 0.5, w.at[1] + 0.3]);
    const [x0, x1] = [Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0]))];
    const [y0, y1] = [Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))];
    page.frames.push({ view: w.id, x0, y0, x1, y1 });
    if (x0 < 0 || y0 < 0 || x1 > width || y1 > height) warn('it runs off the paper. Move it, or use a smaller scale or bigger paper.');
    if (lost && w.dir === 'section') put.push({ k: 'text', layer: 'TEXT', at: w.at, text: 'Section plane deleted', size: 0.12, color: RED, align: 'center' });

    for (const l of g.labels) {
      const [x, y] = to(l.at);
      put.push({ k: 'text', layer: 'TEXT', at: [x, y + 0.035], text: partId(l.part), size: 0.1, bold: true, color: INK, align: 'center' });
    }
    const flatView = w.dir !== 'iso' && !b.isEmpty() && !lost;
    // mark where the sheet's other views are cut
    const marks = flatView && w.dir !== 'section' ? [...letters].flatMap(([sid, letter]) => {
      const s = sid === w.section ? undefined : doc.sections.find((q) => q.id === sid);
      return s ? sectionMark(planeOf(s), b, basis, at, letter) : [];
    }) : [];
    put.push(...marks);
    if (w.dims && flatView && (w.dir !== 'section' || isSquare(basis))) {
      put.push(...dimension([x0, y1], [x1, y1], [0, 0.22], fmt((x1 - x0) * w.scale), marks.length ? 0.25 : 0.5), ...dimension([x1, y1], [x1, y0], [0.22, 0], fmt((y1 - y0) * w.scale), marks.length ? 0.25 : 0.5));
    }
    if (w.dims && flatView && w.group == null) for (const d of doc.dimensions) {
      if (d.detached || !doc.isTagVisible(d.tag ?? '')) continue;
      const [p, q, off] = [new Vector3(...d.a), new Vector3(...d.b), new Vector3(...d.offset)];
      // only dimensions seen true size: one leaning away would print a length that doesn't match the drawing
      if (Math.abs(q.clone().sub(p).dot(basis.n)) > 1e-3 || Math.abs(off.dot(basis.n)) > 1e-3 * Math.max(1, off.length())) continue;
      if (plane && [p, q].some((r) => planeOf(plane).distance(r) > 1e-3)) continue;
      const [a, c] = [at(p), at(q)];
      if (Math.hypot(a[0] - c[0], a[1] - c[1]) < 0.02) continue;
      put.push(...dimension(a, c, [off.dot(basis.u) / w.scale, -off.dot(basis.v) / w.scale], dimensionText(d, fmt(p.distanceTo(q)))));
    }
    const under = y1 + (marks.length ? 0.15 : 0) + (w.dims && w.dir !== 'iso' ? 0.5 : 0.25);
    put.push({ k: 'text', layer: 'TEXT', at: [(x0 + x1) / 2, under], text: `${title}   ${scaleText(w.scale)}`, size: 0.12, bold: true, color: INK, align: 'center' });
  }
  const scales = [...new Set(sheet.views.map((w) => scaleText(w.scale)))];
  page.prims.push(...frame(page, {
    project: o.project, title: sheet.name, date: o.date, number: o.number ?? '1 of 1', scale: scales.length === 1 ? scales[0] : scales.length ? 'As noted' : '-',
    paper: PAPERS[sheet.paper].name, units: o.units, revision: modelRevision(doc), note: sheet.note,
  }));
  return page;
}

const isSquare = (b: ViewBasis) => [b.u, b.v].every((d) => d.toArray().filter((x) => Math.abs(x) > 1e-6).length === 1);

/** A dimension between two paper points, `off` away from them, with its text `t` of the way along. */
export function dimension(a: P2, b: P2, off: P2, text: string, t = 0.5): Prim[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-6) return [];
  const o = Math.hypot(...off);
  const e: P2 = o > 1e-6 ? [off[0] / o, off[1] / o] : [0, 0];
  const [p, q]: P2[] = [[a[0] + off[0], a[1] + off[1]], [b[0] + off[0], b[1] + off[1]]];
  const out: Prim[] = [];
  const thin = (s: P2, t: P2) => out.push(line(s, t, 'DIM', 0.35, GREY));
  if (o > 0.08) for (const [s, t] of [[a, p], [b, q]]) thin([s[0] + e[0] * 0.05, s[1] + e[1] * 0.05], [t[0] + e[0] * 0.05, t[1] + e[1] * 0.05]);
  thin(p, q);
  const d: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const tick: P2 = [(d[0] - d[1]) * 0.035, (d[1] + d[0]) * 0.035];
  for (const e of [p, q]) out.push(line([e[0] - tick[0], e[1] - tick[1]], [e[0] + tick[0], e[1] + tick[1]], 'DIM', 0.7, INK));
  let angle = (-Math.atan2(d[1], d[0]) * 180) / Math.PI;
  if (angle > 90 - 1e-6) angle -= 180;
  if (angle <= -90 - 1e-6) angle += 180;
  if (Math.abs(angle + 90) < 1e-6) angle = 90;
  const r = (angle * Math.PI) / 180;
  const up: P2 = [-Math.sin(r) * 0.045, -Math.cos(r) * 0.045];
  out.push({ k: 'text', layer: 'DIM', at: [p[0] + (q[0] - p[0]) * t + up[0], p[1] + (q[1] - p[1]) * t + up[1]], text, size: 0.1, color: INK, align: 'center', ...(angle ? { rotate: angle } : {}) });
  return out;
}

/** The cutting plane seen edge-on, with arrows the way its view looks. */
function sectionMark(plane: { point: Vector3; normal: Vector3 }, b: Box3, basis: ViewBasis, at: (p: Vector3) => P2, letter: string): Prim[] {
  if (Math.abs(plane.normal.dot(basis.n)) > 1e-6) return [];
  const [nu, nv] = [plane.normal.dot(basis.u), plane.normal.dot(basis.v)];
  const dir = basis.u.clone().multiplyScalar(-nv).addScaledVector(basis.v, nu);
  // clip the line to the model's box
  let [lo, hi] = [-Infinity, Infinity];
  for (const k of ['x', 'y', 'z'] as const) {
    if (Math.abs(dir[k]) < 1e-9) continue;
    const t = [b.min[k], b.max[k]].map((e) => (e - plane.point[k]) / dir[k]).sort((p, q) => p - q);
    lo = Math.max(lo, t[0]); hi = Math.min(hi, t[1]);
  }
  if (!(hi > lo)) return [];
  const centre = b.getCenter(new Vector3()).sub(plane.point);
  const half = b.getSize(new Vector3()).multiplyScalar(0.5);
  const reach = ['x', 'y', 'z'].reduce((s, k) => s + Math.abs(plane.normal[k as 'x']) * half[k as 'x'], 0);
  if (Math.abs(centre.dot(plane.normal)) > reach + 1e-6) return [];
  const [p, q] = [lo, hi].map((t) => at(plane.point.clone().addScaledVector(dir, t)));
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const [ux, uy] = [((q[0] - p[0]) / len) * 0.32, ((q[1] - p[1]) / len) * 0.32];
  const look: P2 = [-nu * 0.16, nv * 0.16];
  const ends: P2[] = [[p[0] - ux, p[1] - uy], [q[0] + ux, q[1] + uy]];
  const out: Prim[] = [line(ends[0], ends[1], 'CENTER', 0.8, RED, CHAIN)];
  for (const e of ends) {
    const tip: P2 = [e[0] + look[0], e[1] + look[1]];
    out.push(line(e, tip, 'CENTER', 0.8, RED));
    for (const s of [1, -1]) out.push(line(tip, [tip[0] - look[0] * 0.35 + s * look[1] * 0.25, tip[1] - look[1] * 0.35 - s * look[0] * 0.25], 'CENTER', 0.8, RED));
    out.push({ k: 'text', layer: 'TEXT', at: [tip[0] + look[0] * 0.55, tip[1] + look[1] * 0.55 + 0.04], text: letter, size: 0.13, bold: true, color: RED, align: 'center' });
  }
  return out;
}

export interface TitleInfo { project: string; title: string; date: string; number: string; scale: string; paper: string; units: UnitSettings; revision: string; note?: string }

/** Border, title block and a bar to check the printer with. */
export function frame(page: { width: number; height: number }, t: TitleInfo): Prim[] {
  const [W, H, M] = [page.width, page.height, MARGIN];
  const out: Prim[] = [];
  const box = (x0: number, y0: number, x1: number, y1: number, w: number) => {
    const c: P2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    c.forEach((p, i) => out.push(line(p, c[(i + 1) % 4], 'FRAME', w)));
  };
  box(M, M, W - M, H - M, 1);
  const top = H - M - TITLE_HEIGHT;
  out.push(line([M, top], [W - M, top], 'FRAME', 1));
  const col = Math.min(3.4, (W - 2 * M) * 0.42);
  const x = W - M - col;
  out.push(line([x, top], [x, H - M], 'FRAME', 0.6));
  const text = (s: string, at: P2, size: number, max: number, o: { bold?: boolean; color?: string } = {}) => {
    let cut = s;
    while (cut.length > 1 && textWidth(cut, size, o.bold) > max) cut = cut.slice(0, -1);
    out.push({ k: 'text', layer: 'TEXT', at, text: cut === s ? s : `${cut.slice(0, -1)}…`, size, color: o.color ?? INK, ...(o.bold ? { bold: true } : {}) });
  };
  const wide = x - M - 0.3;
  text(t.project, [M + 0.12, top + 0.24], 0.16, wide, { bold: true });
  text(t.title, [M + 0.12, top + 0.43], 0.13, wide);
  if (t.note) text(t.note.replace(/\s+/g, ' '), [M + 0.12, top + 0.59], 0.09, wide, { color: GREY });
  text(NOT_CERTIFIED, [M + 0.12, H - M - 0.08], 0.085, wide, { color: RED });
  const rows: [string, string, string, string][] = [['Scale', t.scale, 'Sheet', t.number], ['Date', t.date, 'Model', t.revision], ['Paper', t.paper, 'Units', t.units.system === 'metric' ? 'Millimetres' : 'Feet and inches']];
  rows.forEach((r, i) => {
    const y = top + 0.17 + i * 0.17;
    for (const [k, v, dx] of [[r[0], r[1], 0], [r[2], r[3], col * 0.52]] as const) {
      text(k, [x + 0.1 + dx, y], 0.08, 0.4, { color: GREY });
      text(v, [x + 0.48 + dx, y], 0.095, col * 0.5 - 0.5);
    }
  });
  const metric = t.units.system === 'metric';
  const bar = metric ? 50 / 25.4 : 2;
  const y = H - M - 0.12;
  out.push(line([x + 0.1, y], [x + 0.1 + bar, y], 'DIM', 0.8));
  for (const s of [0, bar / 2, bar]) out.push(line([x + 0.1 + s, y - 0.05], [x + 0.1 + s, y + 0.05], 'DIM', 0.8));
  if (col > bar + 1) text(`${metric ? '50 mm' : '2 in'} at 100%`, [x + 0.18 + bar, y + 0.03], 0.08, col - bar - 0.2, { color: GREY });
  return out;
}

export function renderSheets(doc: WorkbenchDocument, plans: Plans, o: Omit<SheetOptions, 'number'>): Page[] {
  return plans.sheets.map((s, i) => renderSheet(doc, plans, s, { ...o, number: `${i + 1} of ${plans.sheets.length}` }));
}
