import { Vector2 } from 'three';
import { ProfileItem, ProfilePath, ProfileSet } from './profile';
import { formatLength, MM_PER_INCH, UnitSettings } from './units';

/**
 * Writes cutting profiles as DXF (AutoCAD 2000) or SVG at true size. The unit is stated in the file
 * ($INSUNITS in DXF; a physical width, height and matching viewBox in SVG), so 1 unit is always 1 mm or 1 inch.
 */
export type ProfileUnit = 'mm' | 'in';

export interface ProfileFileOptions {
  unit: ProfileUnit;
  /** Write runs of short segments that lie on a circle as real arcs and circles. */
  arcs?: boolean;
  /** Add part names and sizes on a NOTES layer. Needs `units` for the sizes. */
  notes?: boolean;
  units?: UnitSettings;
}

export type Shape =
  | { kind: 'circle'; c: Vector2; r: number }
  /** bulge = tan(sweep / 4) of the piece that starts at the point; 0 for a straight line. */
  | { kind: 'path'; closed: boolean; pts: { p: Vector2; bulge: number }[] };

export interface Placed {
  layer: string;
  shape: Shape;
}

/** Biggest turn between neighbouring segments that still counts as a curve (a 16-sided circle). */
const MAX_TURN = (23 * Math.PI) / 180;
const MIN_ARC_SEGMENTS = 4;
const FIT = 5e-4;

function circleOf(a: Vector2, b: Vector2, c: Vector2): { c: Vector2; r: number } | null {
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y;
  const d = 2 * (bx * cy - by * cx);
  if (Math.abs(d) < 1e-9) return null;
  const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const o = new Vector2((cy * b2 - by * c2) / d, (bx * c2 - cx * b2) / d);
  return { c: o.clone().add(a), r: o.length() };
}

const turnAt = (a: Vector2, b: Vector2, c: Vector2) => {
  const u = b.clone().sub(a), v = c.clone().sub(b);
  return Math.atan2(u.x * v.y - u.y * v.x, u.dot(v));
};

/** Recover circles and arcs from the segments the modeler stores. */
export function fitShape(points: Vector2[], closed: boolean, arcs = true): Shape {
  const n = points.length;
  const straight: Shape = { kind: 'path', closed, pts: points.map((p) => ({ p, bulge: 0 })) };
  if (!arcs || n < MIN_ARC_SEGMENTS + 1) return straight;
  if (closed && n >= 16) {
    const k = circleOf(points[0], points[Math.floor(n / 3)], points[Math.floor((2 * n) / 3)]);
    if (k && points.every((p, i) => Math.abs(p.distanceTo(k.c) - k.r) < FIT && Math.abs(turnAt(points[(i + n - 1) % n], p, points[(i + 1) % n])) < MAX_TURN)) return { kind: 'circle', ...k };
  }
  // the longest run of points from i that lies on one circle, turning one way in small steps
  const at = (i: number) => points[closed ? i % n : i];
  const run = (i: number, limit: number): { end: number; sweep: number } | null => {
    if (i + 2 > limit) return null;
    const k = circleOf(at(i), at(i + 1), at(i + 2));
    if (!k) return null;
    const first = turnAt(at(i), at(i + 1), at(i + 2));
    let end = i;
    let sweep = 0;
    while (end < limit) {
      const a = at(end), b = at(end + 1);
      if (Math.abs(b.distanceTo(k.c) - k.r) >= FIT) break;
      const ca = a.clone().sub(k.c), cb = b.clone().sub(k.c);
      const s = Math.atan2(ca.x * cb.y - ca.y * cb.x, ca.dot(cb));
      if (Math.sign(s) !== Math.sign(first) || Math.abs(s) > MAX_TURN) break;
      sweep += s;
      end++;
    }
    return end - i >= MIN_ARC_SEGMENTS ? { end, sweep } : null;
  };
  // begin a closed loop at a corner, not halfway along an arc
  let start = 0;
  if (closed)
    for (let i = 0; i < n; i++) {
      const p = [n - 2, n - 1, 0, 1, 2].map((d) => points[(i + d) % n]);
      const k = circleOf(p[0], p[2], p[4]);
      if (!k || p.some((q) => Math.abs(q.distanceTo(k.c) - k.r) >= FIT)) { start = i; break; }
    }
  const limit = closed ? start + n : n - 1;
  const pts: { p: Vector2; bulge: number }[] = [];
  let i = start;
  while (i < limit) {
    const r = run(i, limit);
    pts.push({ p: at(i), bulge: r ? Math.tan(r.sweep / 4) : 0 });
    i = r ? r.end : i + 1;
  }
  if (!closed) pts.push({ p: at(limit), bulge: 0 });
  return { kind: 'path', closed, pts };
}

function arcGeometry(a: Vector2, b: Vector2, bulge: number): { c: Vector2; r: number; from: number; sweep: number } {
  const sweep = 4 * Math.atan(bulge);
  const chord = b.clone().sub(a);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const h = (1 - bulge * bulge) / (4 * bulge); // centre, left of the chord, in chord lengths
  const c = new Vector2(mid.x - chord.y * h, mid.y + chord.x * h);
  return { c, r: c.distanceTo(a), from: Math.atan2(a.y - c.y, a.x - c.x), sweep };
}

class Extents {
  min = new Vector2(Infinity, Infinity);
  max = new Vector2(-Infinity, -Infinity);
  add(p: Vector2) {
    this.min.min(p);
    this.max.max(p);
  }
  shape(s: Shape) {
    if (s.kind === 'circle') {
      this.add(s.c.clone().subScalar(s.r));
      this.add(s.c.clone().addScalar(s.r));
      return;
    }
    s.pts.forEach(({ p, bulge }, i) => {
      this.add(p);
      if (!bulge) return;
      const g = arcGeometry(p, s.pts[(i + 1) % s.pts.length].p, bulge);
      for (let q = -8; q <= 8; q++) {
        const t = ((q * Math.PI) / 2 - g.from) / g.sweep;
        if (t > 0 && t < 1) this.add(new Vector2(g.c.x + g.r * Math.cos((q * Math.PI) / 2), g.c.y + g.r * Math.sin((q * Math.PI) / 2)));
      }
    });
  }
}

function move(s: Shape, d: Vector2, k: number): Shape {
  const f = (p: Vector2) => p.clone().add(d).multiplyScalar(k);
  return s.kind === 'circle' ? { kind: 'circle', c: f(s.c), r: s.r * k } : { ...s, pts: s.pts.map((v) => ({ p: f(v.p), bulge: v.bulge })) };
}

/** Layer names are plain ASCII with no dots, which some CAM programs reject: POCKET_6_35MM. */
export function layerName(p: ProfilePath, unit: ProfileUnit): string {
  const size = (v = 0) => `${String(+(v * (unit === 'mm' ? MM_PER_INCH : 1)).toFixed(unit === 'mm' ? 2 : 4)).replace('.', '_')}${unit.toUpperCase()}`;
  if (p.layer === 'DRILL') return `DRILL_D${size((p.circle?.r ?? 0) * 2)}_Z${size(p.depth)}`;
  return p.layer === 'POCKET' ? `POCKET_${size(p.depth)}` : p.layer;
}

export interface ProfileLayout {
  shapes: Placed[];
  notes: { at: Vector2; height: number; text: string }[];
  /** Overall size in file units; the drawing starts at 0,0. */
  width: number;
  height: number;
  parts: { name: string; width: number; height: number }[];
}

/** Lay the parts out in rows from 0,0, in file units. This spaces them out; it doesn't save material. */
export function layoutProfiles(set: ProfileSet, o: ProfileFileOptions): ProfileLayout {
  const k = o.unit === 'mm' ? MM_PER_INCH : 1;
  const gap = 1;
  const built = set.items.map((item: ProfileItem) => {
    const shapes = item.paths.map((p) => ({ layer: layerName(p, o.unit), shape: p.circle ? ({ kind: 'circle', ...p.circle } as Shape) : fitShape(p.points, p.closed, o.arcs !== false) }));
    const e = new Extents();
    // centre lines and holes don't count towards the part's size
    for (const s of shapes) if (s.layer !== 'CENTER' && !s.layer.startsWith('DRILL')) e.shape(s.shape);
    return { item, shapes, min: e.min, w: e.max.x - e.min.x, h: e.max.y - e.min.y };
  });
  const rowWidth = Math.max(96, ...built.map((b) => b.w));
  const out: ProfileLayout = { shapes: [], notes: [], width: 0, height: 0, parts: [] };
  const noteSize = 0.35;
  let x = 0, y = 0, rowH = 0;
  for (const b of built) {
    const lines = o.notes ? [b.item.id === undefined ? b.item.name : `P${b.item.id} ${b.item.name}`, sizeText(b.w, b.h, b.item.thickness, o)] : [];
    const noteH = lines.length ? noteSize * 1.5 * lines.length + noteSize * 0.5 : 0;
    if (x > 0 && x + b.w > rowWidth + 1e-6) {
      x = 0;
      y += rowH + gap;
      rowH = 0;
    }
    const d = new Vector2(x - b.min.x, y + noteH - b.min.y);
    for (const s of b.shapes) out.shapes.push({ layer: s.layer, shape: move(s.shape, d, k) });
    lines.forEach((text, i) => out.notes.push({ at: new Vector2(x, y + noteH - noteSize * 1.5 * (i + 1)).multiplyScalar(k), height: noteSize * k, text }));
    out.parts.push({ name: b.item.name, width: b.w * k, height: b.h * k });
    out.width = Math.max(out.width, (x + b.w) * k);
    out.height = Math.max(out.height, (y + noteH + b.h) * k);
    x += b.w + gap;
    rowH = Math.max(rowH, b.h + noteH);
  }
  return out;
}

function sizeText(w: number, h: number, t: number, o: ProfileFileOptions): string {
  const f = (v: number) => (o.units ? formatLength(v, o.units) : `${num(v * (o.unit === 'mm' ? MM_PER_INCH : 1))} ${o.unit}`);
  return [w, h, ...(t > 1e-3 ? [t] : [])].map(f).join(' x ');
}

export const num = (v: number) => String(+v.toFixed(6) + 0);
const COLORS: Record<string, { aci: number; css: string }> = {
  CUT_OUTER: { aci: 1, css: '#ff0000' },
  CUT_INNER: { aci: 5, css: '#0000ff' },
  POCKET: { aci: 3, css: '#00a000' },
  MARK: { aci: 7, css: '#000000' },
  NOTES: { aci: 8, css: '#808080' },
  DRILL: { aci: 6, css: '#c000c0' },
  CENTER: { aci: 4, css: '#0090a0' },
};
const colorOf = (layer: string) => COLORS[layer] ?? (layer.startsWith('DRILL') ? COLORS.DRILL : COLORS.POCKET);
const layersOf = (l: ProfileLayout) => [...new Set([...l.shapes.map((s) => s.layer), ...(l.notes.length ? ['NOTES'] : [])])];

export function exportProfileSVG(set: ProfileSet, o: ProfileFileOptions): string {
  const l = layoutProfiles(set, o);
  const Y = (y: number) => num(l.height - y); // SVG's y axis points down
  const P = (p: Vector2) => `${num(p.x)} ${Y(p.y)}`;
  const draw = (s: Shape): string => {
    if (s.kind === 'circle') return `<circle cx="${num(s.c.x)}" cy="${Y(s.c.y)}" r="${num(s.r)}"/>`;
    let d = `M${P(s.pts[0].p)}`;
    const last = s.closed ? s.pts.length : s.pts.length - 1;
    for (let i = 0; i < last; i++) {
      const { p, bulge } = s.pts[i];
      const q = s.pts[(i + 1) % s.pts.length].p;
      if (bulge) {
        const g = arcGeometry(p, q, bulge);
        d += `A${num(g.r)} ${num(g.r)} 0 ${Math.abs(g.sweep) > Math.PI ? 1 : 0} ${g.sweep > 0 ? 0 : 1} ${P(q)}`;
      } else if (i < s.pts.length - 1) d += `L${P(q)}`;
    }
    return `<path d="${d}${s.closed ? 'Z' : ''}"/>`;
  };
  const stroke = num(o.unit === 'mm' ? 0.1 : 0.004);
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${num(l.width)}${o.unit}" height="${num(l.height)}${o.unit}" viewBox="0 0 ${num(l.width)} ${num(l.height)}">`,
    `<title>Workbench3D profiles, true size, 1 unit = 1 ${o.unit}</title>`,
  ];
  for (const layer of layersOf(l)) {
    const css = colorOf(layer).css;
    const style = layer === 'NOTES' ? `fill="${css}" font-family="sans-serif"` : `fill="none" stroke="${css}" stroke-width="${stroke}"`;
    out.push(`<g id="${layer}" inkscape:groupmode="layer" inkscape:label="${layer}" ${style}>`);
    if (layer === 'NOTES') for (const n of l.notes) out.push(`<text x="${num(n.at.x)}" y="${Y(n.at.y)}" font-size="${num(n.height)}">${xml(n.text)}</text>`);
    else for (const s of l.shapes) if (s.layer === layer) out.push(draw(s.shape));
    out.push('</g>');
  }
  out.push('</svg>');
  return out.join('\n') + '\n';
}

export const xml = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** DXF text is one line of ASCII; anything else is written as \U+XXXX. */
const dxfText = (s: string) => s.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f]/g, '').replace(/[^\x20-\x7e]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);

export function exportProfileDXF(set: ProfileSet, o: ProfileFileOptions): string {
  const l = layoutProfiles(set, o);
  return writeDXF({
    title: `Workbench3D profiles, true size, 1 unit = 1 ${o.unit}`, unit: o.unit, width: l.width, height: l.height,
    layers: layersOf(l).map((name) => ({ name, aci: colorOf(name).aci, ...(name === 'CENTER' ? { dash: CENTER_DASH.map((d) => (o.unit === 'mm' ? d * MM_PER_INCH : d)) } : {}) })),
    shapes: l.shapes, texts: l.notes.map((n) => ({ ...n, layer: 'NOTES' })),
  });
}

/** Long and short dashes, in inches. */
const CENTER_DASH = [0.5, 0.1, 0.1, 0.1];

export interface DxfLayer {
  name: string;
  /** AutoCAD colour number. */
  aci: number;
  /** Dash and gap lengths, in file units. */
  dash?: number[];
  /** Line weight in 1/100 mm; one of the sizes the format allows. */
  weight?: number;
}
export interface DxfText { at: Vector2; height: number; text: string; layer: string; align?: 'left' | 'center' | 'right'; rotate?: number }
export interface DxfDrawing { title: string; unit: ProfileUnit; width: number; height: number; layers: DxfLayer[]; shapes: Placed[]; texts: DxfText[] }

/** An AutoCAD 2000 file in real units, y up from 0,0. */
export function writeDXF(l: DxfDrawing): string {
  const mm = l.unit === 'mm';
  const out: string[] = [];
  const w = (...pairs: (string | number)[]) => {
    for (let i = 0; i < pairs.length; i += 2) out.push(String(pairs[i]).padStart(3), typeof pairs[i + 1] === 'number' ? num(pairs[i + 1] as number) : String(pairs[i + 1]));
  };
  let handle = 0x100;
  const h = () => (handle++).toString(16).toUpperCase();
  const MODEL = '1F', PAPER = '1B', ROOT = 'C';

  const table = (name: string, id: string, rows: (() => void)[], extra: (string | number)[] = []) => {
    w(0, 'TABLE', 2, name, 5, id, 330, '0', 100, 'AcDbSymbolTable', 70, rows.length, ...extra);
    for (const r of rows) r();
    w(0, 'ENDTAB');
  };
  {
    w(0, 'SECTION', 2, 'CLASSES', 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES');
    table('VPORT', '8', [
      () => w(0, 'VPORT', 5, h(), 330, '8', 100, 'AcDbSymbolTableRecord', 100, 'AcDbViewportTableRecord', 2, '*Active', 70, 0,
        10, 0, 20, 0, 11, 1, 21, 1, 12, l.width / 2, 22, l.height / 2, 13, 0, 23, 0, 14, 1, 24, 1, 15, 1, 25, 1, 16, 0, 26, 0, 36, 1, 17, 0, 27, 0, 37, 0,
        40, Math.max(l.height, l.width / 1.5) * 1.1, 41, 1.5, 42, 50, 43, 0, 44, 0, 50, 0, 51, 0, 71, 0, 72, 100, 73, 1, 74, 3, 75, 0, 76, 0, 77, 0, 78, 0),
    ]);
    const ltype = (id: string, name: string, about = '', dash: number[] = []) => () => {
      w(0, 'LTYPE', 5, id, 330, '5', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLinetypeTableRecord', 2, name, 70, 0, 3, about, 72, 65, 73, dash.length, 40, dash.reduce((a, d) => a + d, 0));
      dash.forEach((d, i) => w(49, i % 2 ? -d : d, 74, 0));
    };
    table('LTYPE', '5', [ltype('14', 'ByBlock'), ltype('15', 'ByLayer'), ltype('16', 'Continuous', 'Solid line'), ...l.layers.filter((y) => y.dash).map((y) => ltype(h(), `${y.name}_LINE`, 'Dashed', y.dash))]);
    const layer = (id: string, name: string, color: number, line = 'Continuous', weight = -3) => () => w(0, 'LAYER', 5, id, 330, '2', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord', 2, name, 70, 0, 62, color, 6, line, 370, weight, 390, 'F');
    table('LAYER', '2', [layer('10', '0', 7), ...l.layers.map((y) => layer(h(), y.name, y.aci, y.dash ? `${y.name}_LINE` : 'Continuous', y.weight))]);
    table('STYLE', '3', [() => w(0, 'STYLE', 5, '11', 330, '3', 100, 'AcDbSymbolTableRecord', 100, 'AcDbTextStyleTableRecord', 2, 'Standard', 70, 0, 40, 0, 41, 1, 50, 0, 71, 0, 42, 2.5, 3, 'txt', 4, '')]);
    table('VIEW', '6', []);
    table('UCS', '7', []);
    table('APPID', '9', [() => w(0, 'APPID', 5, '12', 330, '9', 100, 'AcDbSymbolTableRecord', 100, 'AcDbRegAppTableRecord', 2, 'ACAD', 70, 0)]);
    table('DIMSTYLE', 'A', [() => w(0, 'DIMSTYLE', 105, '27', 330, 'A', 100, 'AcDbSymbolTableRecord', 100, 'AcDbDimStyleTableRecord', 2, 'Standard', 70, 0, 340, '11')], [100, 'AcDbDimStyleTable']);
    const rec = (id: string, name: string) => () => w(0, 'BLOCK_RECORD', 5, id, 330, '1', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, name);
    table('BLOCK_RECORD', '1', [rec(MODEL, '*Model_Space'), rec(PAPER, '*Paper_Space')]);
    w(0, 'ENDSEC', 0, 'SECTION', 2, 'BLOCKS');
    for (const [id, name] of [[MODEL, '*Model_Space'], [PAPER, '*Paper_Space']]) {
      const paper = id === PAPER ? [67, 1] : [];
      w(0, 'BLOCK', 5, h(), 330, id, 100, 'AcDbEntity', ...paper, 8, '0', 100, 'AcDbBlockBegin', 2, name, 70, 0, 10, 0, 20, 0, 30, 0, 3, name, 1, '');
      w(0, 'ENDBLK', 5, h(), 330, id, 100, 'AcDbEntity', ...paper, 8, '0', 100, 'AcDbBlockEnd');
    }
    w(0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
    for (const { layer: name, shape: s } of l.shapes) {
      const head = (type: string) => w(0, type, 5, h(), 330, MODEL, 100, 'AcDbEntity', 8, name);
      if (s.kind === 'circle') {
        head('CIRCLE');
        w(100, 'AcDbCircle', 10, s.c.x, 20, s.c.y, 30, 0, 40, s.r);
      } else {
        head('LWPOLYLINE');
        w(100, 'AcDbPolyline', 90, s.pts.length, 70, s.closed ? 1 : 0, 43, 0);
        for (const { p, bulge } of s.pts) w(10, p.x, 20, p.y, ...(bulge ? [42, bulge] : []));
      }
    }
    for (const n of l.texts) {
      const side = n.align === 'center' ? 1 : n.align === 'right' ? 2 : 0;
      w(0, 'TEXT', 5, h(), 330, MODEL, 100, 'AcDbEntity', 8, n.layer, 100, 'AcDbText', 10, n.at.x, 20, n.at.y, 30, 0, 40, n.height, 1, dxfText(n.text),
        ...(n.rotate ? [50, n.rotate] : []), ...(side ? [72, side, 11, n.at.x, 21, n.at.y, 31, 0] : []), 100, 'AcDbText');
    }
    w(0, 'ENDSEC', 0, 'SECTION', 2, 'OBJECTS');
    w(0, 'DICTIONARY', 5, ROOT, 330, '0', 100, 'AcDbDictionary', 281, 1, 3, 'ACAD_GROUP', 350, 'D', 3, 'ACAD_PLOTSTYLENAME', 350, 'E');
    w(0, 'DICTIONARY', 5, 'D', 330, ROOT, 100, 'AcDbDictionary', 281, 1);
    w(0, 'ACDBDICTIONARYWDFLT', 5, 'E', 330, ROOT, 100, 'AcDbDictionary', 281, 1, 3, 'Normal', 350, 'F', 100, 'AcDbDictionaryWithDefault', 340, 'F');
    w(0, 'ACDBPLACEHOLDER', 5, 'F', 330, 'E');
    w(0, 'ENDSEC', 0, 'EOF');
  }
  const rest = out.splice(0);
  // the header goes last because it needs the next free handle
  w(999, l.title);
  w(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$DWGCODEPAGE', 3, 'ANSI_1252', 9, '$HANDSEED', 5, h());
  w(9, '$INSUNITS', 70, mm ? 4 : 1, 9, '$MEASUREMENT', 70, mm ? 1 : 0, 9, '$LUNITS', 70, 2);
  w(9, '$EXTMIN', 10, 0, 20, 0, 30, 0, 9, '$EXTMAX', 10, l.width, 20, l.height, 30, 0, 0, 'ENDSEC');
  return [...out, ...rest].join('\r\n') + '\r\n';
}
