// Writes drawn sheets as vector files at their real paper size.
import { Vector2 } from 'three';
import { type Placed, num, writeDXF, xml } from './exportProfile';
import { PdfDoc, type RGB } from './pdf';
import { type Page, SHEET_LAYERS, type SheetLayer } from './sheetDrawing';
import { MM_PER_INCH } from './units';

const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as RGB;

/** Every page of a set in one PDF. Each page has its own paper size. */
export function pagesToPDF(pages: readonly Page[]): Uint8Array {
  if (!pages.length) throw new Error('There are no sheets to export');
  const pdf = new PdfDoc();
  for (const p of pages) {
    pdf.page(p.width * 72, p.height * 72);
    for (const q of p.prims) {
      if (q.k === 'line') pdf.line(q.a[0] * 72, q.a[1] * 72, q.b[0] * 72, q.b[1] * 72, rgb(q.color), q.w, q.dash?.map((d) => d * 72));
      else if (q.k === 'fill') pdf.area(q.loops.map((l) => l.map(([x, y]) => [x * 72, y * 72] as [number, number])), rgb(q.color));
      else pdf.text(q.text, q.at[0] * 72, q.at[1] * 72, { size: q.size * 72, bold: q.bold, align: q.align, rotate: q.rotate, color: rgb(q.color) });
    }
  }
  return pdf.bytes();
}

/** One sheet at paper size: the file's width and height are the paper's, and 1 unit is 1 mm or 1 inch. */
export function pageToSVG(p: Page, unit: 'mm' | 'in'): string {
  const k = unit === 'mm' ? MM_PER_INCH : 1;
  const n = (v: number) => num(+(v * k).toFixed(4));
  const pt = (v: number) => num(+((v / 72) * k).toFixed(4));
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${n(p.width)}${unit}" height="${n(p.height)}${unit}" viewBox="0 0 ${n(p.width)} ${n(p.height)}">`,
    `<title>${xml(p.name)}</title>`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
  ];
  for (const layer of SHEET_LAYERS) {
    const own = p.prims.filter((q) => q.layer === layer);
    if (!own.length) continue;
    out.push(`<g id="${layer}" inkscape:groupmode="layer" inkscape:label="${layer}" stroke-linecap="round" font-family="Helvetica, Arial, sans-serif">`);
    // lines that look the same share one path
    const paths = new Map<string, string[]>();
    for (const q of own) {
      if (q.k === 'fill') out.push(`<path fill="${q.color}" fill-rule="evenodd" d="${q.loops.map((l) => `M${l.map(([x, y]) => `${n(x)} ${n(y)}`).join('L')}Z`).join('')}"/>`);
      else if (q.k === 'line') {
        const look = `stroke="${q.color}" stroke-width="${pt(q.w)}"${q.dash ? ` stroke-dasharray="${q.dash.map(n).join(' ')}" stroke-linecap="butt"` : ''}`;
        paths.set(look, [...(paths.get(look) ?? []), `M${n(q.a[0])} ${n(q.a[1])}L${n(q.b[0])} ${n(q.b[1])}`]);
      } else {
        const anchor = q.align === 'center' ? ' text-anchor="middle"' : q.align === 'right' ? ' text-anchor="end"' : '';
        out.push(`<text x="${n(q.at[0])}" y="${n(q.at[1])}" font-size="${n(q.size)}" fill="${q.color}"${anchor}${q.bold ? ' font-weight="bold"' : ''}${q.rotate ? ` transform="rotate(${num(-q.rotate)} ${n(q.at[0])} ${n(q.at[1])})"` : ''}>${xml(q.text)}</text>`);
      }
    }
    for (const [look, d] of paths) out.push(`<path fill="none" ${look} d="${d.join('')}"/>`);
    out.push('</g>');
  }
  out.push('</svg>');
  return out.join('\n') + '\n';
}

const DXF_LAYERS: Record<SheetLayer, { aci: number; weight: number }> = {
  FILL: { aci: 9, weight: 0 }, HATCH: { aci: 8, weight: 9 }, HIDDEN: { aci: 8, weight: 13 }, VISIBLE: { aci: 7, weight: 20 }, CUT: { aci: 7, weight: 40 },
  CENTER: { aci: 1, weight: 30 }, DIM: { aci: 8, weight: 13 }, TEXT: { aci: 7, weight: 18 }, FRAME: { aci: 7, weight: 35 },
};

/** One sheet at paper size for CAD. Solid fills are left out; hatches are lines. */
export function pageToDXF(p: Page, unit: 'mm' | 'in'): string {
  const k = unit === 'mm' ? MM_PER_INCH : 1;
  const at = ([x, y]: readonly [number, number]) => new Vector2(x * k, (p.height - y) * k);
  const shapes: Placed[] = [];
  const texts: Parameters<typeof writeDXF>[0]['texts'] = [];
  const dashes = new Map<SheetLayer, number[]>();
  for (const q of p.prims) {
    if (q.k === 'line') {
      // short plain strokes on a dashed layer (arrow heads) are shorter than a dash, so they stay solid
      if (q.dash) dashes.set(q.layer, q.dash.map((d) => d * k));
      shapes.push({ layer: q.layer, shape: { kind: 'path', closed: false, pts: [q.a, q.b].map((v) => ({ p: at(v), bulge: 0 })) } });
    } else if (q.k === 'text') texts.push({ at: at(q.at), height: q.size * 0.72 * k, text: q.text, layer: q.layer, align: q.align, rotate: q.rotate });
  }
  const used = new Set([...shapes, ...texts].map((s) => s.layer));
  return writeDXF({
    title: `Workbench3D sheet ${p.name.replace(/[\r\n]/g, ' ')}, paper size, 1 unit = 1 ${unit}`, unit, width: p.width * k, height: p.height * k,
    layers: SHEET_LAYERS.filter((l) => used.has(l)).map((name) => ({ name, ...DXF_LAYERS[name], ...(dashes.has(name) ? { dash: dashes.get(name) } : {}) })),
    shapes, texts,
  });
}

