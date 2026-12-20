import { Box3, Vector3 } from 'three';
import { Group } from './document';
import { PdfDoc, type RGB } from './pdf';
import { formatLength, type UnitSettings } from './units';

type Axis = 'x' | 'y' | 'z';
export interface DrawingEdge { start: Vector3; end: Vector3 }
export interface ShopDrawingData {
  edges: DrawingEdge[];
  bounds: Box3;
  /** Denominator of the actual print ratio, e.g. 8 means 1:8 when printed at 100%. */
  scale: number;
}

const INK: RGB = [0.12, 0.17, 0.24];
const MUTED: RGB = [0.38, 0.43, 0.5];
const PANEL = { width: 220, height: 348 };
const VIEW_MAX_W = 180;
const VIEW_MAX_H = 270;
const PRINT_SCALES = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256];
const axes: { name: string; horizontal: Axis; vertical: Axis }[] = [
  { name: 'Top — XY', horizontal: 'x', vertical: 'y' },
  { name: 'Front — XZ', horizontal: 'x', vertical: 'z' },
  { name: 'Right — YZ', horizontal: 'y', vertical: 'z' },
];

/** Visible world-space edges, including loose geometry. Does not flatten or change the model. */
export function collectShopDrawing(root: Group, isTagVisible: (tag: string) => boolean = () => true): ShopDrawingData {
  const edges: DrawingEdge[] = [];
  const bounds = new Box3().makeEmpty();
  const visit = (g: Group): void => {
    if (g.hidden || (g.tag && !isTagVisible(g.tag))) return;
    const matrix = g.worldMatrix();
    for (const [, [a, b]] of g.mesh.allEdges()) {
      const start = g.mesh.v(a).clone().applyMatrix4(matrix);
      const end = g.mesh.v(b).clone().applyMatrix4(matrix);
      if (![...start.toArray(), ...end.toArray()].every(Number.isFinite)) throw new Error('Cannot draw a model with non-finite coordinates');
      if (start.distanceToSquared(end) < 1e-12) continue;
      edges.push({ start, end });
      if (edges.length > 100_000) throw new Error('Too many edges for a printable drawing');
      bounds.expandByPoint(start);
      bounds.expandByPoint(end);
    }
    for (const child of g.children) visit(child);
  };
  visit(root);
  if (edges.length === 0 || bounds.isEmpty()) throw new Error('Model has no visible edges to draw');
  return { edges, bounds, scale: pickScale(bounds) };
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
        if (twin) twin.qty++;
        else out.push({ name, material, qty: 1, edges, bounds, scale: pickScale(bounds) });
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
}

function drawViews(pdf: PdfDoc, edges: DrawingEdge[], bounds: Box3, scale: number, fmt: (n: number) => string): void {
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
  const { edges, bounds, scale } = collectShopDrawing(root, isTagVisible);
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
  drawViews(pdf, edges, bounds, scale, fmt);
  pdf.text(`Overall envelope: ${fmt(size.x)} W × ${fmt(size.y)} D × ${fmt(size.z)} H`, 40, 490, { size: 11, bold: true });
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
    pdf.text('Part shown in its own axes. Check grain direction and edge treatment before cutting.', 40, 508, { size: 9, color: MUTED });
    titleBlock(pdf, title, date, unitsLabel, part.scale, i + 2, sheets);
  });
  return pdf.bytes();
}
