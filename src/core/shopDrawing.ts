import { Box3, Vector3 } from 'three';
import { Group, type SectionPlane } from './document';
import { PdfDoc, type RGB } from './pdf';
import { formatLength, type UnitSettings } from './units';

type Axis = 'x' | 'y' | 'z';
export interface DrawingEdge { start: Vector3; end: Vector3 }
export interface ShopDrawingData {
  edges: DrawingEdge[];
  /** Where the active section cuts through faces; empty without a section. */
  cut: DrawingEdge[];
  /** The whole visible model, also when a section cuts part of it away, so views keep their origin and scale. */
  bounds: Box3;
  /** Denominator of the actual print ratio, e.g. 8 means 1:8 when printed at 100%. */
  scale: number;
}

const INK: RGB = [0.12, 0.17, 0.24];
const MUTED: RGB = [0.38, 0.43, 0.5];
const SECTION: RGB = [0.75, 0.1, 0.1];
const PANEL = { width: 220, height: 348 };
const VIEW_MAX_W = 180;
const VIEW_MAX_H = 270;
const PRINT_SCALES = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256];
const axes: { name: string; horizontal: Axis; vertical: Axis }[] = [
  { name: 'Top — XY', horizontal: 'x', vertical: 'y' },
  { name: 'Front — XZ', horizontal: 'x', vertical: 'z' },
  { name: 'Right — YZ', horizontal: 'y', vertical: 'z' },
];

/** A section as the document stores it: what lies on the side the normal points to is cut away. */
export type SectionCut = Pick<SectionPlane, 'point' | 'normal'>;
interface CutPlane { point: Vector3; normal: Vector3; distance(p: Vector3): number }

// Geometry this close to the plane lies on it, and is kept.
const ON_PLANE = 1e-6;

function sectionPlane(s: SectionCut): CutPlane {
  const point = new Vector3(...s.point);
  const normal = new Vector3(...s.normal);
  if (![...point.toArray(), ...normal.toArray()].every(Number.isFinite) || normal.lengthSq() < 1e-12)
    throw new Error('The active section plane is damaged; delete it and place it again');
  normal.normalize();
  const d = normal.dot(point);
  return { point, normal, distance: (p) => normal.dot(p) - d };
}

/** Where an edge that passes through the plane meets it, or null. */
function crossing(a: Vector3, b: Vector3, plane: CutPlane): Vector3 | null {
  const [da, db] = [plane.distance(a), plane.distance(b)];
  if (da > ON_PLANE === db > ON_PLANE) return null;
  return a.clone().lerp(b, Math.min(1, Math.max(0, da / (da - db))));
}

/** The part of an edge on the kept side, or null. */
function clipEdge(start: Vector3, end: Vector3, plane: CutPlane): DrawingEdge | null {
  const at = crossing(start, end, plane);
  const startCut = plane.distance(start) > ON_PLANE;
  if (!at) return startCut ? null : { start, end };
  const kept = startCut ? { start: at, end } : { start, end: at };
  return kept.start.distanceToSquared(kept.end) < 1e-12 ? null : kept;
}

/** The lines a plane cuts across a face, skipping its holes. */
function cutFace(loops: Vector3[][], plane: CutPlane): DrawingEdge[] {
  const hits: Vector3[] = [];
  for (const loop of loops) loop.forEach((p, i) => {
    const at = crossing(p, loop[(i + 1) % loop.length], plane);
    if (at) hits.push(at);
  });
  if (hits.length < 2) return [];
  // all hits lie on one line; walking along it goes in and out of the face by turns
  const far = hits.reduce((a, b) => (b.distanceToSquared(hits[0]) > a.distanceToSquared(hits[0]) ? b : a));
  const dir = far.clone().sub(hits[0]);
  hits.sort((a, b) => a.dot(dir) - b.dot(dir));
  const out: DrawingEdge[] = [];
  for (let i = 0; i + 1 < hits.length; i += 2)
    if (hits[i].distanceToSquared(hits[i + 1]) > 1e-12) out.push({ start: hits[i], end: hits[i + 1] });
  return out;
}

/** The section plane seen edge-on in a view, as a line across the model's bounds; null when it isn't edge-on or misses them. */
export function sectionTrace(section: SectionCut, bounds: Box3, horizontal: 'x' | 'y' | 'z', vertical: 'x' | 'y' | 'z'): [[number, number], [number, number]] | null {
  const { normal, point } = sectionPlane(section);
  const depth = (['x', 'y', 'z'] as const).find((a) => a !== horizontal && a !== vertical)!;
  if (Math.abs(normal[depth]) > 1e-6) return null;
  const [nh, nv] = [normal[horizontal], normal[vertical]];
  const d = nh * point[horizontal] + nv * point[vertical];
  const [h0, h1, v0, v1] = [bounds.min[horizontal], bounds.max[horizontal], bounds.min[vertical], bounds.max[vertical]];
  const hits: [number, number][] = [];
  const add = (h: number, v: number) => {
    if (h < h0 - 1e-6 || h > h1 + 1e-6 || v < v0 - 1e-6 || v > v1 + 1e-6) return;
    if (!hits.some((q) => Math.hypot(q[0] - h, q[1] - v) < 1e-6)) hits.push([h, v]);
  };
  if (Math.abs(nv) > 1e-9) for (const h of [h0, h1]) add(h, (d - nh * h) / nv);
  if (Math.abs(nh) > 1e-9) for (const v of [v0, v1]) add((d - nv * v) / nh, v);
  return hits.length >= 2 ? [hits[0], hits[1]] : null;
}

/** Visible world-space edges, including loose geometry. Does not flatten or change the model. */
export function collectShopDrawing(root: Group, isTagVisible: (tag: string) => boolean = () => true, section: SectionCut | null = null): ShopDrawingData {
  const plane = section ? sectionPlane(section) : null;
  const edges: DrawingEdge[] = [];
  const cut: DrawingEdge[] = [];
  let total = 0;
  const bounds = new Box3().makeEmpty();
  const visit = (g: Group): void => {
    if (g.hidden || (g.tag && !isTagVisible(g.tag))) return;
    const matrix = g.worldMatrix();
    for (const [, [a, b]] of g.mesh.allEdges()) {
      const start = g.mesh.v(a).clone().applyMatrix4(matrix);
      const end = g.mesh.v(b).clone().applyMatrix4(matrix);
      if (![...start.toArray(), ...end.toArray()].every(Number.isFinite)) throw new Error('Cannot draw a model with non-finite coordinates');
      if (start.distanceToSquared(end) < 1e-12) continue;
      if (++total > 100_000) throw new Error('Too many edges for a printable drawing');
      bounds.expandByPoint(start);
      bounds.expandByPoint(end);
      const kept = plane ? clipEdge(start, end, plane) : { start, end };
      if (kept) edges.push(kept);
    }
    if (plane) {
      for (const face of g.mesh.faces.values()) {
        const loops = [face.outer, ...face.holes].map((loop) => loop.map((id) => g.mesh.v(id).clone().applyMatrix4(matrix)));
        cut.push(...cutFace(loops, plane));
      }
    }
    for (const child of g.children) visit(child);
  };
  visit(root);
  if (total === 0 || bounds.isEmpty()) throw new Error('Model has no visible edges to draw');
  if (edges.length === 0) throw new Error('The active section cuts away the whole model. Move it, or turn off Section Cut');
  return { edges, cut, bounds, scale: pickScale(bounds) };
}

/** Smallest standard print-scale denominator at which all three views fit their panels. */
export function pickScale(bounds: Box3): number {
  const dims = bounds.getSize(new Vector3());
  const limit = Math.max(
    dims.x * 72 / VIEW_MAX_W,
    dims.y * 72 / VIEW_MAX_W,
    dims.y * 72 / VIEW_MAX_H,
    dims.z * 72 / VIEW_MAX_H,
  );
  return PRINT_SCALES.find((n) => n >= limit) ?? Math.ceil(limit);
}

export interface ShopPart {
  name: string;
  material: string;
  qty: number;
  /** Part IDs of every copy, as on sheets and assembly steps. */
  ids: number[];
  edges: DrawingEdge[];
  bounds: Box3;
  scale: number;
}

const key64 = (n: number) => Math.round(n * 64);

/**
 * One entry per unique part (same name, material and size), with the part's own local
 * geometry so each fabrication sheet shows the piece square to its axes.
 */
export function collectShopParts(
  root: Group,
  isTagVisible: (tag: string) => boolean = () => true,
  partName: (g: Group) => string = (g) => g.name,
): ShopPart[] {
  const out: ShopPart[] = [];
  const visit = (g: Group): void => {
    if (g.hidden || (g.tag && !isTagVisible(g.tag))) return;
    if (g !== root && g.mesh.faces.size > 0) {
      const edges: DrawingEdge[] = [];
      const bounds = new Box3().makeEmpty();
      for (const [, [a, b]] of g.mesh.allEdges()) {
        const start = g.mesh.v(a).clone();
        const end = g.mesh.v(b).clone();
        if (start.distanceToSquared(end) < 1e-12) continue;
        edges.push({ start, end });
        bounds.expandByPoint(start);
        bounds.expandByPoint(end);
      }
      if (edges.length && !bounds.isEmpty()) {
        const name = partName(g) || 'Part';
        const material = String(g.attributes.material ?? '');
        const size = bounds.getSize(new Vector3()).toArray().map(key64).sort((x, y) => x - y).join('x');
        const twin = out.find((p) => p.name === name && p.material === material && p.bounds.getSize(new Vector3()).toArray().map(key64).sort((x, y) => x - y).join('x') === size);
        if (twin) { twin.qty++; twin.ids.push(g.id); }
        else out.push({ name, material, qty: 1, ids: [g.id], edges, bounds, scale: pickScale(bounds) });
      }
    }
    for (const child of g.children) visit(child);
  };
  visit(root);
  return out;
}

export interface ShopDrawingOptions {
  /** Document units for labels; omitted means decimal inches. */
  units?: UnitSettings;
  /** Printed in the title block; defaults to today (YYYY-MM-DD). */
  date?: string;
  /** Name used to group identical parts, e.g. the component name. */
  partName?: (g: Group) => string;
  /** The active section: the assembly views are cut there, and it is marked where it is seen edge-on. */
  section?: SectionCut | null;
}

function drawViews(pdf: PdfDoc, edges: DrawingEdge[], bounds: Box3, scale: number, fmt: (n: number) => string, cut: DrawingEdge[] = [], section: SectionCut | null = null): void {
  const pt = 72 / scale;
  const size = bounds.getSize(new Vector3());
  for (let i = 0; i < axes.length; i++) {
    const view = axes[i];
    const left = 40 + i * 237;
    const top = 105;
    pdf.rect(left, top, PANEL.width, PANEL.height, { stroke: [0.75, 0.78, 0.83], lineWidth: 0.5 });
    pdf.text(view.name, left + 9, top + 20, { size: 12, bold: true, color: INK });

    const originX = left + 18;
    const originY = top + 45;
    const minH = bounds.min[view.horizontal];
    const maxV = bounds.max[view.vertical];
    const width = size[view.horizontal];
    const height = size[view.vertical];
    const projected = (point: Vector3): [number, number] => [
      originX + (point[view.horizontal] - minH) * pt,
      originY + (maxV - point[view.vertical]) * pt,
    ];
    for (const edge of edges) {
      const [x1, y1] = projected(edge.start);
      const [x2, y2] = projected(edge.end);
      if (Math.hypot(x2 - x1, y2 - y1) > 0.05) pdf.line(x1, y1, x2, y2, INK, 0.45);
    }
    for (const edge of cut) {
      const [x1, y1] = projected(edge.start);
      const [x2, y2] = projected(edge.end);
      if (Math.hypot(x2 - x1, y2 - y1) > 0.05) pdf.line(x1, y1, x2, y2, INK, 1.2);
    }
    const trace = section && sectionTrace(section, bounds, view.horizontal, view.vertical);
    if (trace) {
      const [[x1, y1], [x2, y2]] = trace.map(([h, v]) => [originX + (h - minH) * pt, originY + (maxV - v) * pt]);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const [ux, uy] = [((x2 - x1) / len) * 6, ((y2 - y1) / len) * 6];
      pdf.line(x1 - ux, y1 - uy, x2 + ux, y2 + uy, SECTION, 0.9, [8, 3, 2, 3]);
    }

    const right = originX + width * pt;
    const bottom = originY + height * pt;
    // Dimension extension lines and labels use the exact bounding extents.
    pdf.line(originX, bottom + 12, originX, bottom + 27, MUTED, 0.45);
    pdf.line(right, bottom + 12, right, bottom + 27, MUTED, 0.45);
    pdf.line(originX, bottom + 20, right, bottom + 20, MUTED, 0.45);
    pdf.text(fmt(width), (originX + right) / 2, bottom + 34, { size: 8, align: 'center', color: INK });

    pdf.line(right + 10, originY, right + 23, originY, MUTED, 0.45);
    pdf.line(right + 10, bottom, right + 23, bottom, MUTED, 0.45);
    pdf.line(right + 17, originY, right + 17, bottom, MUTED, 0.45);
    pdf.text(fmt(height), right + 22, (originY + bottom) / 2, { size: 8, rotate: 90, align: 'center', color: INK });
  }
}

function titleBlock(pdf: PdfDoc, project: string, date: string, unitsLabel: string, scale: number, sheet: number, sheets: number): void {
  const x = 520;
  const y = 470;
  const w = 232;
  const rows: [string, string][] = [
    ['Project', project],
    ['Date', date],
    ['Units', unitsLabel],
    ['Scale', `1:${scale}`],
    ['Sheet', `${sheet} of ${sheets}`],
  ];
  pdf.rect(x, y, w, rows.length * 18 + 4, { stroke: INK, lineWidth: 0.75 });
  rows.forEach(([k, v], i) => {
    const ry = y + 14 + i * 18;
    if (i) pdf.line(x, ry - 13, x + w, ry - 13, [0.75, 0.78, 0.83], 0.4);
    pdf.text(k, x + 8, ry, { size: 8, color: MUTED });
    pdf.text(v.length > 40 ? `${v.slice(0, 39)}…` : v, x + 62, ry, { size: 9, bold: i === 0, color: INK });
  });
}

/** Where a section is, in model coordinates: "at Z = 10", or its origin and direction when it is tilted. */
function describeSection(s: SectionCut, fmt: (n: number) => string): string {
  const { point, normal } = sectionPlane(s);
  const axis = (['x', 'y', 'z'] as const).find((a) => Math.abs(normal[a]) > 1 - 1e-6);
  if (axis) return `at ${axis.toUpperCase()} = ${fmt(point[axis])}, ${normal[axis] > 0 ? '+' : '-'}${axis.toUpperCase()} side removed`;
  return `through (${point.toArray().map(fmt).join(', ')}), facing (${normal.toArray().map((n) => n.toFixed(3)).join(', ')})`;
}

/**
 * Letter landscape PDF: an assembly sheet with three aligned, dimensioned orthographic
 * wireframe views, then one fabrication sheet per unique part (views, size, material, qty).
 * Every sheet carries a title block. Each sheet uses one fixed paper scale for its views.
 * Not a hidden-line drawing or a manufacturing sign-off document.
 */
export function exportShopDrawing(
  root: Group,
  title = 'Workbench3D model',
  isTagVisible: (tag: string) => boolean = () => true,
  opts: ShopDrawingOptions = {},
): Uint8Array {
  const section = opts.section ?? null;
  const { edges, cut, bounds, scale } = collectShopDrawing(root, isTagVisible, section);
  const parts = collectShopParts(root, isTagVisible, opts.partName);
  const fmt = opts.units ? (n: number) => formatLength(n, opts.units) : (n: number) => `${n.toFixed(3)} in`;
  const unitsLabel = !opts.units ? 'Decimal inches' : opts.units.system === 'metric' ? 'Millimeters' : 'Feet & inches';
  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  const sheets = 1 + parts.length;
  const size = bounds.getSize(new Vector3());

  const pdf = new PdfDoc().page();
  pdf.text('Workbench3D — orthographic shop views', 40, 45, { size: 18, bold: true });
  pdf.text(title, 40, 65, { size: 11 });
  pdf.text(`Scale 1:${scale} (print at 100%, no fit-to-page) | Dimensions in ${opts.units ? unitsLabel.toLowerCase() : 'inches'}`, 40, 82, { size: 9, color: MUTED });
  if (section) pdf.text(`Section cut ${describeSection(section, fmt)}. Cut edges are heavy; the dash-dot line marks the cut.`, 40, 96, { size: 9, color: SECTION });
  drawViews(pdf, edges, bounds, scale, fmt, cut, section);
  pdf.text(`Overall envelope${section ? ' (before the cut)' : ''}: ${fmt(size.x)} W × ${fmt(size.y)} D × ${fmt(size.z)} H`, 40, 490, { size: 11, bold: true });
  pdf.text(`${parts.length} unique part${parts.length === 1 ? '' : 's'}, ${parts.reduce((n, p) => n + p.qty, 0)} pieces; one fabrication sheet each follows.`, 40, 506, { size: 9, color: INK });
  pdf.text('Wireframe projections. Overlapping/hidden edges may show. Verify dimensions and joinery before fabrication.', 40, 524, { size: 9, color: MUTED });
  pdf.text('This drawing represents visible model geometry only; no allowances for fasteners, saw kerf or tolerances.', 40, 540, { size: 9, color: MUTED });
  titleBlock(pdf, title, date, unitsLabel, scale, 1, sheets);

  parts.forEach((part, i) => {
    const ps = part.bounds.getSize(new Vector3());
    const [t, w, l] = [ps.x, ps.y, ps.z].sort((a, b) => a - b);
    pdf.page();
    pdf.text(`Part: ${part.name}`, 40, 45, { size: 18, bold: true });
    pdf.text(`Qty ${part.qty} | Material: ${part.material || 'Unspecified'}`, 40, 65, { size: 11 });
    pdf.text(`Scale 1:${part.scale} (print at 100%, no fit-to-page)`, 40, 82, { size: 9, color: MUTED });
    drawViews(pdf, part.edges, part.bounds, part.scale, fmt);
    pdf.text(`Cut size: ${fmt(t)} T × ${fmt(w)} W × ${fmt(l)} L`, 40, 490, { size: 11, bold: true });
    const ids = part.ids.slice(0, 24).map((n) => `P${n}`).join(', ') + (part.ids.length > 24 ? ` and ${part.ids.length - 24} more` : '');
    pdf.text(`Part ID${part.ids.length === 1 ? '' : 's'}: ${ids}`, 40, 524, { size: 9, color: INK });
    pdf.text('Part shown in its own axes. Check grain direction and edge treatment before cutting.', 40, 508, { size: 9, color: MUTED });
    titleBlock(pdf, title, date, unitsLabel, part.scale, i + 2, sheets);
  });
  return pdf.bytes();
}
