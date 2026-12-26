import type { AddOn, WorkbenchAPI } from '../src/plugins/api';
import type { Group } from '../src/core/document';
import { LayoutPart, LayoutResult, StockPiece, StockSize, boardWidthFor, placementOutline } from '../src/core/cutlayout';
import { Machining, describeOp, holeCount, machiningIsCurrent, opsKey, readMachining, shopLength } from '../src/core/joinery';
import { Offcut, OffcutPlan, Strips, addOffcut, bandingPlan, glueStrips, keptLeftovers, offcutsFor, planWithOffcuts, rackAfterCut, readOffcuts, writeOffcuts } from '../src/core/offcuts';
import { cabinetHardware, cabinetNotes, recipeOf } from '../src/core/cabinetBuilder';
import { CutListRow, cutListCells, precisionNote, rowBoardFeet } from '../src/core/cutlistTable';
import { NestingSettings, readNestingSettings } from '../src/core/nestingSettings';
import { Notch, findNotch } from '../src/core/notch';
import { formatEditableLength } from '../src/core/units';
import { PdfDoc, RGB, textWidth } from '../src/core/pdf';
import {
  CostEstimate, PriceUnit, StockQuote, describeCostLine, estimateStockCost, isPriceUnit, money, parseStockPrice,
  priceUnitOption, readStockQuotes, stockQuoteKey, writeStockQuotes,
} from '../src/core/materialCost';
import {
  DEFAULT_STALE_DAYS, PriceMeta, checkPriceLinks, exportPriceBookCsv, importPriceBookCsv, isStale, isoDay, parseQuoteKey,
  priceAgeDays, readPriceMeta, safeUrl,
} from '../src/core/priceBook';
import { exportCutListCsv } from '../src/core/cutlistCsv';

export interface Row extends CutListRow {
  /** What the part is cut from, e.g. "2x4" or "3/4" plywood", when the Lumber add-on made it. */
  stock: string;
  band: number;
  notch: Notch | null;
  /** Part IDs, as printed on sheets and assembly plans. */
  ids?: number[];
  /** Joints and drilling recorded on the part. */
  machining: Machining | null;
  /** The part was resized after its joinery was worked out. */
  stale: boolean;
}

/** Parts of one material and thickness, cut from the same kind of stock. */
export interface StockGroup {
  key: string;
  label: string;
  material: string;
  t: number;
  rows: Row[];
  kind: 'sheet' | 'board';
  width: number;
  length: number;
  /** MDF and similar have no grain, so parts may turn. */
  grainless: boolean;
  /** Steel and similar, cut from sticks: never glued up. */
  metal: boolean;
}

export interface Settings extends NestingSettings {
  /** Local quotes keyed by stockQuoteKey(...). Unset is not zero. */
  quotes: Record<string, StockQuote>;
  /** Price book: source and date of each quote, keyed like quotes. */
  meta: Record<string, PriceMeta>;
  /** A quote older than this many days is flagged for re-checking. */
  staleDays: number;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every visible group that holds geometry of its own counts as a part, as in the printed shop views. */
function parts(doc: WorkbenchAPI['doc']): Group[] {
  const out: Group[] = [];
  for (const g of doc.root.walk()) if (g !== doc.root && g.mesh.faces.size > 0 && doc.isGroupShown(g)) out.push(g);
  return out;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const key64 = (n: number) => Math.round(n * 64);
const sameNotch = (a: Notch | null, b: Notch | null) => (a && b ? key64(a.width) === key64(b.width) && key64(a.length) === key64(b.length) : a === b);
/** Edge banding for every part, in feet (pieces × banded inches). */
export const totalBandFeet = (rows: readonly { band?: number; qty: number }[]) => rows.reduce((a, r) => a + (r.band ?? 0) * r.qty, 0) / 12;

export function collectRows(api: Pick<WorkbenchAPI, "doc" | "THREE">): Row[] {
  const rows: Row[] = [];
  for (const g of parts(api.doc)) {
    const s = g.mesh.bounds().getSize(new api.THREE.Vector3());
    const [t, w, l] = [s.x, s.y, s.z].sort((a, b) => a - b);
    const material = String(g.attributes.material ?? '');
    const stock = String(g.attributes.stock ?? '');
    // component copies are listed under the component's name, so twins land on one line
    const name = api.doc.partName(g);
    const band = Number(g.attributes.edgeBand) || 0;
    const notch = findNotch(g.mesh);
    const machining = readMachining(g.attributes.machining);
    const stale = !!machining && !machiningIsCurrent(machining, g.mesh);
    const ops = machining ? opsKey(machining.ops) : '';
    const existing = rows.find((r) => r.name === name && r.material === material && key64(r.t) === key64(t) && key64(r.w) === key64(w) && key64(r.l) === key64(l) && key64(r.band) === key64(band) && sameNotch(r.notch, notch) && r.stale === stale && (r.machining ? opsKey(r.machining.ops) : '') === ops);
    if (existing) { existing.qty++; existing.ids!.push(g.id); }
    else rows.push({ name, material, stock, t, w, l, qty: 1, band, notch, machining, stale, ids: [g.id] });
  }
  rows.sort((a, b) => a.material.localeCompare(b.material) || b.t - a.t || b.l - a.l);
  return rows;
}

export function stockGroups(rows: Row[], settings: Settings, fmt: (n: number) => string): StockGroup[] {
  const groups = new Map<string, StockGroup>();
  for (const r of rows) {
    const key = `${r.material}|${key64(r.t)}`;
    let g = groups.get(key);
    if (!g) {
      const sheetish = /plywood|mdf|osb|particle|sheet|melamine/i.test(`${r.stock} ${r.material}`);
      g = {
        key,
        label: `${r.material || 'Unnamed material'} ${fmt(r.t)}`,
        material: r.material,
        t: r.t,
        rows: [],
        kind: sheetish ? 'sheet' : 'board',
        width: 48,
        length: 96,
        grainless: /mdf|particle|melamine|hardboard/i.test(`${r.stock} ${r.material}`),
        metal: false,
      };
      groups.set(key, g);
    }
    g.rows.push(r);
  }
  for (const g of groups.values()) {
    const metal = g.rows.some((r) => /steel|alumin|metal|tube|angle|channel/i.test(`${r.stock} ${r.material}`));
    g.metal = metal;
    if (metal) {
      // bar stock and tube come in 20' sticks, cut to length (no grain, but a profile can't turn)
      g.kind = 'board';
      g.width = Math.max(...g.rows.map((r) => r.w));
      g.length = 240;
    }
    // wide parts can't come from boards unless they are glued up from strips
    else if (g.kind === 'board' && !settings.glue.enabled && g.rows.some((r) => r.w > 11.25 + 1e-6)) g.kind = 'sheet';
    if (g.kind === 'board' && !metal) {
      const single = g.rows.map((r) => r.w).filter((w) => !settings.glue.enabled || w <= 11.25 + 1e-6);
      g.width = boardWidthFor(single.length ? Math.max(...single) : 7.25);
      const longest = Math.max(...g.rows.map((r) => r.l + (r.w > g.width + 1e-6 ? settings.glue.oversize : 0)));
      g.length = [96, 120, 144, 192].find((L) => L >= longest - 1e-6) ?? Math.ceil(longest / 12) * 12;
    }
    const saved = settings.stock[g.key];
    if (saved) Object.assign(g, saved);
  }
  return [...groups.values()];
}

function costEstimate(groups: StockGroup[], layouts: LayoutResult[], settings: Settings): CostEstimate {
  return estimateStockCost(groups.map((g, i) => ({
    key: g.key, label: g.label, count: layouts[i].pieces.length,
    unitPrice: settings.quotes[stockQuoteKey(g.key, g.kind, g.width, g.length)]?.amount ?? null,
    unit: settings.quotes[stockQuoteKey(g.key, g.kind, g.width, g.length)]?.unit ?? 'piece',
    dims: { thickness: g.t, width: g.width, length: g.length },
    unplaced: layouts[i].tooBig.length,
  })));
}

/** Strips a wide part is glued from on this stock, or null when it comes out of one piece. */
export function stripsFor(g: StockGroup, r: Row, s: Settings): Strips | null {
  return g.kind === 'board' && !g.metal ? glueStrips({ width: r.w, length: r.l }, g.width - 2 * s.margin, s.glue) : null;
}

/** Parts on stock, offcuts first, with what would be needed without them. */
export function planGroup(g: StockGroup, s: Settings, rack: readonly Offcut[] = []): OffcutPlan {
  const stock = { width: g.width, length: g.length };
  try {
    const parts = g.rows.map((r): LayoutPart => {
      const strips = stripsFor(g, r, s);
      const canRotate = g.grainless || !s.respectGrain;
      return strips
        ? { name: `${r.name} strip`, width: strips.width, length: strips.length, qty: r.qty * strips.count, canRotate }
        : { name: r.name, width: r.w, length: r.l, qty: r.qty, notch: r.notch, canRotate };
    });
    return planWithOffcuts(parts, stock, { kerf: s.kerf, margin: s.margin }, s.useOffcuts ? offcutsFor(rack, g.material, g.t) : []);
  } catch (e) {
    // A setting this stock can't take (a trim margin wider than the board, say) must leave the
    // dialog usable so it can be corrected; the parts are reported as unplaced.
    const reason = (e as Error).message;
    const tooBig = g.rows.flatMap((r) => Array.from({ length: r.qty }, () => ({ name: r.name, width: r.w, length: r.l, reason })));
    return { layout: { stock, pieces: [], offcutPieces: [], tooBig }, withoutOffcuts: { pieces: 0, unplaced: tooBig.length } };
  }
}

export const layoutGroup = (g: StockGroup, s: Settings): LayoutResult => planGroup(g, s).layout;

/** What the offcut rack saves on each kind of stock, in words. Money only where there is a price. */
export function savingsLines(groups: StockGroup[], plans: OffcutPlan[], s: Settings): string[] {
  const now = costEstimate(groups, plans.map((p) => p.layout), s);
  return groups.flatMap((g, i) => {
    const { layout, withoutOffcuts: plain } = plans[i];
    const used = layout.offcutPieces.length;
    if (!used) return [];
    const placed = layout.offcutPieces.reduce((n, p) => n + p.placements.length, 0);
    const from = `${g.label}: ${placed} part${placed === 1 ? '' : 's'} from ${used} offcut${used === 1 ? '' : 's'}`;
    const saved = plain.pieces - layout.pieces.length;
    if (plain.unplaced > layout.tooBig.length) return [`${from}, including ${plain.unplaced - layout.tooBig.length} that new stock can’t hold`];
    if (saved < 1) return [`${from}, but you buy the same amount of stock`];
    const line = now.lines[i];
    const before = line.unitPrice === null ? null : estimateStockCost([{ ...line, count: plain.pieces }]).lines[0].extended;
    const noun = `${saved} ${g.kind}${saved === 1 ? '' : 's'}`;
    return [`${from}, ${noun} fewer to buy${before === null || line.extended === null ? ' (no price entered)' : `, saving ${money(Math.round((before - line.extended) * 100) / 100)}`}`];
  });
}

/** Hardware and checks from the cabinets in the model. */
export function shopNotes(doc: WorkbenchAPI['doc']): { hardware: { name: string; qty: number }[]; notes: string[] } {
  const hardware = new Map<string, number>();
  const notes = new Set<string>();
  for (const g of doc.root.walk()) {
    const recipe = g === doc.root ? null : recipeOf(g);
    if (!recipe || !doc.isGroupShown(g)) continue;
    // a recipe from a damaged file mustn't stop the cut list
    try {
      for (const h of cabinetHardware(recipe)) hardware.set(h.name, (hardware.get(h.name) ?? 0) + h.qty);
      for (const n of cabinetNotes(recipe)) notes.add(n);
    } catch {
      /* not a usable recipe */
    }
  }
  return { hardware: [...hardware].map(([name, qty]) => ({ name, qty })), notes: [...notes] };
}

// ---------- drawings ----------

const WOOD = '#ead7b0';
const WOOD_RGB: RGB = [0.918, 0.843, 0.69];

/** One piece of stock as SVG, length running left to right. */
function pieceSvg(stock: StockSize, piece: StockPiece, label: string, fmt: (n: number) => string, maxWidthPx = 640): string {
  const { width: W, length: L } = stock;
  const scale = Math.min(maxWidthPx / L, 220 / W);
  // Boards are drawn at least 28 px tall so their labels are readable (only across, never along).
  const sy = Math.max(scale, 28 / W);
  const pw = L * scale;
  const ph = W * sy;
  const rects = piece.placements
    .map((p) => {
      const x = p.y * scale;
      const y = p.x * sy;
      // an L is labelled in its solid strip, clear of the notch
      const w = p.length * scale;
      const h = (p.notch ? Math.max(p.width - p.notch.width, 0) : p.width) * sy;
      const label = `${p.name}`;
      const size = `${fmt(p.length)} × ${fmt(p.width)}`;
      const fs = Math.max(8, Math.min(12, h / 3));
      const showText = w > 40 && h > 14;
      const outline = placementOutline(p).map(([across, along]) => `${along * scale},${across * sy}`).join(' ');
      return `<g><polygon points="${outline}" fill="${WOOD}" stroke="#7a5a2e" stroke-width="1"/>${
        showText
          ? `<text x="${x + w / 2}" y="${y + h / 2 - (h > 2.4 * fs ? fs * 0.2 : -fs * 0.35)}" font-size="${fs}" text-anchor="middle" fill="#3b2a12">${esc(label)}</text>${
              h > 2.4 * fs ? `<text x="${x + w / 2}" y="${y + h / 2 + fs}" font-size="${fs * 0.85}" text-anchor="middle" fill="#6b5536">${esc(size)}</text>` : ''
            }`
          : ''
      }<title>${esc(label)}: ${esc(size)}${p.rotated ? ' (turned)' : ''}</title></g>`;
    })
    .join('');
  return `<svg class="cut-sheet" viewBox="-1 -1 ${pw + 2} ${ph + 2}" width="${pw + 2}" height="${ph + 2}" role="img" aria-label="${esc(label)}">
    <rect x="0" y="0" width="${pw}" height="${ph}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 3"/>${rects}</svg>`;
}

/** Extra lines for the printed plan. */
export interface ShopSheet {
  /** Lengths in joinery notes, finer than the cut list's. */
  fmt?: (n: number) => string;
  savings?: string[];
  hardware?: { name: string; qty: number }[];
  notes?: string[];
}

const bandText = (b: { net: number; buy: number; rolls: number; material: string; thickness: number }, s: Settings, fmt: (n: number) => string) =>
  `Edge banding for ${b.material || 'unnamed material'} ${fmt(b.thickness)}: ${b.net.toFixed(1)} ft of edges, buy ${b.buy.toFixed(1)} ft with ${s.bandWaste}% extra (${b.rolls} roll${b.rolls === 1 ? '' : 's'} of ${s.bandRoll} ft)`;

const stripText = (r: Row, x: Strips, fmt: (n: number) => string) => `${r.name}: glue up from ${x.count} strips ${fmt(x.width)} × ${fmt(x.length)}, then trim to ${fmt(r.w)} × ${fmt(r.l)}`;

export function buildPdf(groups: StockGroup[], layouts: LayoutResult[], rows: Row[], s: Settings, fmt: (n: number) => string, title: string, precision = '', shop: ShopSheet = {}): Uint8Array {
  const estimate = costEstimate(groups, layouts, s);
  const pdf = new PdfDoc();
  const M = 36;
  const PW = 792;
  const PH = 612;
  const ink: RGB = [0.1, 0.1, 0.1];
  const muted: RGB = [0.4, 0.4, 0.4];
  const footer = (n: number) => pdf.text(`${title}  ·  Workbench3D cutting plan  ·  page ${n}`, PW / 2, PH - 18, { size: 8, color: muted, align: 'center' });
  let pageNo = 1;

  // Page 1: the cut list and what to buy
  pdf.page(PW, PH);
  pdf.text(`Cut list: ${title}`, M, M + 8, { size: 16, bold: true });
  pdf.text(`Kerf ${fmt(s.kerf)}${s.margin ? `, trim ${fmt(s.margin)} on every edge` : ''}${s.respectGrain ? ', grain along each part\'s length' : ', parts may turn'}`, M, M + 26, {
    size: 9,
    color: muted,
  });
  const cols = [
    { h: 'Qty', w: 34 },
    { h: 'Part', w: 200 },
    { h: 'Material', w: 150 },
    { h: 'T', w: 70 },
    { h: 'W', w: 80 },
    { h: 'L', w: 80 },
    { h: 'Bd ft', w: 60 },
    { h: 'Band', w: 60 },
  ];
  let y = M + 50;
  const row = (cells: string[], bold = false) => {
    let x = M;
    cells.forEach((c, i) => {
      let t = c;
      let size = 9;
      const number = i === 0 || i >= 3;
      // a size is never cut short: shrink it to fit; only names lose their ends
      if (number) size = Math.min(9, (9 * (cols[i].w - 6)) / Math.max(1, textWidth(t, 9, bold)));
      else while (t.length > 1 && textWidth(t, 9, bold) > cols[i].w - 6) t = t.slice(0, -2) + '…';
      pdf.text(t, number ? x + cols[i].w - 6 : x, y, { size, bold, align: i === 0 || i >= 3 ? 'right' : 'left' });
      x += cols[i].w;
    });
    y += 14;
  };
  row(cols.map((c) => c.h), true);
  pdf.line(M, y - 10, M + cols.reduce((a, c) => a + c.w, 0), y - 10, muted, 0.5);
  for (const r of rows) {
    if (y > PH - 120) {
      footer(pageNo++);
      pdf.page(PW, PH);
      y = M + 10;
    }
    const c = cutListCells(r, fmt);
    row([c.qty, c.name, c.material, c.t, c.w, c.l, c.boardFeet, c.band]);
    if (c.notch) {
      pdf.text(`L-shaped: cut a ${c.notch} notch from one corner`, M + cols[0].w, y - 3, { size: 8, color: muted });
      y += 11;
    }
  }
  if (precision) pdf.text(precision, M, y, { size: 8, color: muted });
  y += 16;
  pdf.text('Stock to buy', M, y, { size: 12, bold: true });
  y += 16;
  const room = (h: number) => {
    if (y + h <= PH - 30) return;
    footer(pageNo++);
    pdf.page(PW, PH);
    y = M + 10;
  };
  const wrap = (text: string, size: number, color: RGB = ink, indent = 0) => {
    let line = '';
    const flush = () => {
      room(size + 4);
      pdf.text(line, M + indent, y, { size, color });
      y += size + 4;
    };
    for (const word of text.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (line && textWidth(next, size) > PW - 2 * M - indent) {
        flush();
        line = word;
      } else line = next;
    }
    flush();
  };
  for (const b of bandingPlan(rows, s.bandWaste, s.bandRoll)) wrap(bandText(b, s, fmt), 10);
  for (const line of shop.savings ?? []) wrap(line, 10);
  groups.forEach((g, i) => {
    room(14);
    const lay = layouts[i];
    const n = lay.pieces.length;
    const avg = n ? lay.pieces.reduce((a, p) => a + p.used, 0) / n : 0;
    const what = g.kind === 'sheet' ? `${n} sheet${n === 1 ? '' : 's'} ${fmt(g.width)} × ${fmt(g.length)}` : `${n} board${n === 1 ? '' : 's'} ${fmt(g.width)} wide × ${fmt(g.length)}`;
    pdf.text(`${g.label}: ${what}  (${Math.round(avg * 100)}% used)`, M, y, { size: 10 });
    y += 14;
    for (const b of lay.tooBig) {
      room(13);
      pdf.text(`  ${b.name} (${fmt(b.length)} × ${fmt(b.width)}) — ${b.reason}`, M, y, { size: 9, color: [0.7, 0.1, 0.1] });
      y += 13;
    }
    for (const r of g.rows) {
      const strips = stripsFor(g, r, s);
      if (strips) wrap(stripText(r, strips, shop.fmt ?? fmt), 9, muted, 10);
    }
  });
  footer(pageNo++);

  const machined = rows.filter((r) => r.machining);
  if (machined.length || shop.hardware?.length || shop.notes?.length) {
    pdf.page(PW, PH);
    pdf.text('Joinery and drilling', M, M + 8, { size: 16, bold: true });
    y = M + 30;
    for (const r of machined) {
      room(40);
      pdf.text(`${r.qty} × ${r.name}  (${fmt(r.t)} × ${fmt(r.w)} × ${fmt(r.l)})`, M, y, { size: 10, bold: true });
      y += 14;
      if (r.stale) wrap(STALE, 9, [0.7, 0.1, 0.1], 10);
      for (const o of r.machining!.ops) wrap(describeOp(o, shop.fmt ?? fmt), 9, ink, 10);
      y += 4;
    }
    if (shop.hardware?.length) {
      room(40);
      pdf.text('Hardware', M, y + 4, { size: 12, bold: true });
      y += 20;
      for (const h of shop.hardware) wrap(`${h.qty} × ${h.name}`, 10);
    }
    if (shop.notes?.length) {
      room(40);
      pdf.text('Check before cutting', M, y + 4, { size: 12, bold: true });
      y += 20;
      for (const n of shop.notes) wrap(n, 9);
    }
    footer(pageNo++);
  }

  // A separate pricing page avoids truncating longer cut lists.
  pdf.page(PW, PH);
  pdf.text('Stock purchase estimate (USD)', M, M + 8, { size: 16, bold: true });
  pdf.text('User-entered prices per sheet/board, board foot or linear foot of purchased stock; excludes tax, shipping, labor and hardware.', M, M + 28, { size: 9, color: muted });
  let costY = M + 54;
  for (const [i, line] of estimate.lines.entries()) {
    if (costY > PH - 86) { footer(pageNo++); pdf.page(PW, PH); costY = M + 18; }
    pdf.text(`${line.label}: ${describeCostLine(line, groups[i].kind)}`, M, costY, { size: 10 });
    costY += 18;
  }
  if (costY > PH - 84) { footer(pageNo++); pdf.page(PW, PH); costY = M + 18; }
  pdf.text(`Quoted subtotal: ${money(estimate.quotedSubtotal)}`, M, costY + 8, { size: 12, bold: true });
  pdf.text(estimate.grandTotal === null
    ? `Estimate incomplete: ${estimate.missingQuotes} unquoted stock group(s); ${estimate.unplacedParts} unplaced part(s)`
    : `Estimated material total: ${money(estimate.grandTotal)}`, M, costY + 26, { size: 10 });
  footer(pageNo++);

  // Then the diagrams: as many pieces per page as fit, length left to right
  let yy = PH; // start a new page
  groups.forEach((g, gi) => {
    const lay = layouts[gi];
    const all = [
      ...lay.offcutPieces.map((piece, i) => ({ piece, stock: piece.offcut as StockSize, title: `offcut ${i + 1} of ${lay.offcutPieces.length}, ${fmt(piece.offcut.width)} × ${fmt(piece.offcut.length)}` })),
      ...lay.pieces.map((piece, i) => ({ piece, stock: lay.stock, title: `${g.kind === 'sheet' ? 'sheet' : 'board'} ${i + 1} of ${lay.pieces.length}` })),
    ];
    all.forEach(({ piece, stock, title: what }) => {
    const { width: W, length: L } = stock;
    const scale = Math.min((PW - 2 * M) / L, g.kind === 'sheet' ? (PH - 2 * M - 60) / W : 1e9);
    const sy = Math.max(scale, 26 / W); // boards at least 26 pt tall so labels fit
    const h = W * sy;
      if (yy + h + 40 > PH - 30) {
        pdf.page(PW, PH);
        footer(pageNo++);
        yy = M;
      }
      const used = Math.round(piece.used * 100);
      pdf.text(`${g.label}: ${what}  (${used}% used)`, M, yy + 10, { size: 10, bold: true });
      const top = yy + 18;
      pdf.rect(M, top, L * scale, h, { stroke: [0.3, 0.3, 0.3], lineWidth: 0.75 });
      for (const p of piece.placements) {
        const x = M + p.y * scale;
        const y0 = top + p.x * sy;
        const w = p.length * scale;
        const hh = (p.width - (p.notch?.width ?? 0)) * sy; // label an L in its solid strip
        pdf.polygon(placementOutline(p).map(([across, along]) => [M + along * scale, top + across * sy]), { fill: WOOD_RGB, stroke: [0.48, 0.35, 0.18], lineWidth: 0.6 });
        const size = `${fmt(p.length)} x ${fmt(p.width)}`;
        const fs = Math.max(5, Math.min(9, hh / 3));
        if (w > 30 && hh > 9) {
          let name = p.name;
          while (name.length > 1 && textWidth(name, fs, true) > w - 4) name = name.slice(0, -2) + '…';
          pdf.text(name, x + w / 2, y0 + hh / 2 + (hh > 2.6 * fs ? -fs * 0.15 : fs * 0.35), { size: fs, bold: true, align: 'center' });
          if (hh > 2.6 * fs && textWidth(size, fs * 0.9) < w - 4) pdf.text(size, x + w / 2, y0 + hh / 2 + fs, { size: fs * 0.9, align: 'center', color: [0.35, 0.28, 0.18] });
        }
      }
      pdf.text(fmt(L), M + (L * scale) / 2, top + h + 12, { size: 8, color: muted, align: 'center' });
      pdf.text(fmt(W), M + L * scale + 6, top + h / 2 + 3, { size: 8, color: muted });
      yy = top + h + 26;
    });
  });
  void ink;
  return pdf.bytes();
}

const STALE = 'This part was resized after its joinery was worked out. Redo the joint or measure again before cutting.';

/** Joinery, hardware, savings and allowances as CSV sections under the cut list. */
export function shopCsv(rows: Row[], groups: StockGroup[], s: Settings, shop: ShopSheet): string {
  const q = (v: string) => '"' + v.replace(/"/g, '""') + '"';
  const n = (v: number | undefined) => (v === undefined ? '' : v.toFixed(4));
  const out: string[] = rows.some((r) => r.ids) ? ['', 'Part,Qty,Part IDs', ...rows.map((r) => `${q(r.name)},${r.qty},${q((r.ids ?? []).map((i) => `P${i}`).join(' '))}`)] : [];
  const machined = rows.filter((r) => r.machining);
  if (machined.length) {
    out.push('', 'Qty,Part,Operation,Face,Width or diameter (in),Depth (in),Length (in),From,Offset (in),From (2),Offset 2 (in),Count,Spacing (in),Clearance included (in),For,Check');
    for (const r of machined) for (const o of r.machining!.ops) out.push([
      r.qty, q(r.name), o.kind, q(o.face), n(o.width), n(o.depth), o.length ? n(o.length) : '', q(o.from), n(o.offset), q(o.from2 ?? ''), n(o.offset2),
      o.count ?? 1, n(o.spacing), n(o.fit), q(o.note ?? ''), r.stale ? q(STALE) : '',
    ].join(','));
  }
  const glued = groups.flatMap((g) => g.rows.flatMap((r) => { const x = stripsFor(g, r, s); return x ? [[q(r.name), r.qty * x.count, n(x.width), n(x.length)].join(',')] : []; }));
  if (glued.length) out.push('', 'Glue-up part,Strips,Strip width (in),Strip length (in)', ...glued);
  const band = bandingPlan(rows, s.bandWaste, s.bandRoll);
  if (band.length) out.push('', 'Banding for,Edge (in),Edges (ft),Buy (ft),Rolls', ...band.map((b) => [q(b.material), n(b.thickness), b.net.toFixed(2), b.buy.toFixed(2), b.rolls].join(',')));
  if (shop.hardware?.length) out.push('', 'Hardware,Qty', ...shop.hardware.map((h) => `${q(h.name)},${h.qty}`));
  if (shop.savings?.length) out.push('', 'Offcut savings', ...shop.savings.map(q));
  if (shop.notes?.length) out.push('', 'Check before cutting', ...shop.notes.map(q));
  return out.length ? `\n${out.join('\n')}` : '';
}

// ---------- the dialog ----------

const cutlist: AddOn = {
  id: 'workbench.cutlist',
  name: 'Cut List',
  version: '2.1.0',
  description: 'Lists every part with its thickness × width × length, lays the parts out on sheets and boards (with saw kerf and grain), and exports a printable cutting plan (PDF) and CSV.',
  activate(api) {
    const load = (): Settings => {
      try {
        const raw: unknown = JSON.parse(api.storage.get('settings') ?? '{}');
        const saved = isPlainObject(raw) ? raw : {};
        return {
          ...readNestingSettings(saved),
          quotes: readStockQuotes(saved.prices, saved.measuredPrices),
          meta: readPriceMeta(saved.priceMeta),
          staleDays: typeof saved.staleDays === 'number' && saved.staleDays > 0 ? saved.staleDays : DEFAULT_STALE_DAYS,
        };
      } catch {
        return { ...readNestingSettings(null), quotes: {}, meta: {}, staleDays: DEFAULT_STALE_DAYS };
      }
    };
    const save = (s: Settings) => api.storage.set('settings', JSON.stringify({
      version: 2, kerf: s.kerf, margin: s.margin, respectGrain: s.respectGrain, stock: s.stock, useOffcuts: s.useOffcuts, minOffcut: s.minOffcut, glue: s.glue, bandWaste: s.bandWaste, bandRoll: s.bandRoll, ...writeStockQuotes(s.quotes),
      priceMeta: s.meta, staleDays: s.staleDays,
    }));

    const loadRack = (): Offcut[] => {
      try {
        return readOffcuts(JSON.parse(api.storage.get('offcuts') ?? 'null'));
      } catch {
        return [];
      }
    };
    const saveRack = (rack: readonly Offcut[]) => api.storage.set('offcuts', JSON.stringify(writeOffcuts(rack)));

    const run = async () => {
      const rows = collectRows(api);
      if (!rows.length) {
        api.ui.dialog('Cut list', '<p>No parts yet. Each part needs to be its own group: select it and press Make Group.</p>');
        return;
      }
      const f = api.units.format;
      const edit = (n: number) => formatEditableLength(n, api.units.settings());
      const precision = precisionNote(api.units.settings());
      const settings = load();
      let groups = stockGroups(rows, settings, f);
      let rack = loadRack();
      // set while this cut is recorded: the plan keeps using the rack as it was before the cut
      let before: Offcut[] | null = null;
      const plan = () => groups.map((g) => planGroup(g, settings, before ?? rack));
      let plans = plan();
      let layouts = plans.map((p) => p.layout);
      const { hardware, notes } = shopNotes(api.doc);
      const exact = (n: number) => shopLength(n, api.units.settings());
      const sheet = (): ShopSheet => ({ fmt: exact, savings: savingsLines(groups, plans, settings), hardware, notes });
      const machined = rows.filter((r) => r.machining);
      const holes = machined.reduce((n, r) => n + r.qty * holeCount(r.machining!.ops), 0);
      let estimate = costEstimate(groups, layouts, settings);
      // a unit chosen while the price is blank; session-only so a re-render keeps the selection
      const pendingUnits = new Map<string, PriceUnit>();
      const quoteKeyOf = (g: StockGroup) => stockQuoteKey(g.key, g.kind, g.width, g.length);
      const selectedUnit = (qk: string): PriceUnit => settings.quotes[qk]?.unit ?? pendingUnits.get(qk) ?? 'piece';

      const totalBF = rows.reduce((s, r) => s + rowBoardFeet(r), 0);

      // a form, so Return in a field applies it instead of pressing the dialog's default button
      const root = document.createElement('form');
      root.className = 'cutlist-view';
      root.addEventListener('submit', (e) => e.preventDefault());
      root.innerHTML = `
        <div class="segmented" role="tablist">
          <button role="tab" data-tab="parts" aria-selected="true">Parts</button>
          <button role="tab" data-tab="layout" aria-selected="false">Layout</button>
          <button role="tab" data-tab="joinery" aria-selected="false">Joinery</button>
        </div>
        <section data-panel="parts">
          <table class="cutlist">
            <thead><tr><th>Qty</th><th>Part</th><th>Material</th><th>T</th><th>W</th><th>L</th><th>Bd ft</th><th>Band</th></tr></thead>
            <tbody>${rows
              .map((r) => cutListCells(r, f))
              .map((c) => `<tr><td>${c.qty}</td><td>${esc(c.name)}${c.notch ? ` <small class="muted">L-shaped, ${esc(c.notch)} notch</small>` : ''}</td><td>${esc(c.material)}</td><td>${c.t}</td><td>${c.w}</td><td>${c.l}</td><td>${c.boardFeet}</td><td>${c.band}</td></tr>`)
              .join('')}</tbody>
            <tfoot><tr><td colspan="6">Total board feet (all parts)</td><td>${totalBF.toFixed(2)}</td><td>${totalBandFeet(rows) ? totalBandFeet(rows).toFixed(1) + ' ft' : ''}</td></tr></tfoot>
          </table>
          <p class="muted">Sizes are each part's own bounding box: thickness, then width, then length (the grain runs along the length). ${esc(precision)}</p>
        </section>
        <section data-panel="layout" hidden>
          <div class="cut-settings">
            <label>Saw kerf <input name="kerf" type="text" value="${esc(edit(settings.kerf))}" size="6"></label>
            <label>Trim each edge <input name="margin" type="text" value="${esc(edit(settings.margin))}" size="6"></label>
            <label class="check"><input name="grain" type="checkbox" ${settings.respectGrain ? 'checked' : ''}> Keep grain along each part's length</label>
          </div>
          <details class="cut-extra"><summary>Glue-ups and edge banding</summary>
            <div class="cut-settings">
              <label class="check"><input name="glue" type="checkbox" ${settings.glue.enabled ? 'checked' : ''}> Glue up parts wider than the board from strips</label>
              <label>Jointing, each edge <input name="jointing" type="text" value="${esc(edit(settings.glue.jointing))}" size="6"></label>
              <label>Panel oversize <input name="oversize" type="text" value="${esc(edit(settings.glue.oversize))}" size="6"></label>
              <label>Narrowest strip <input name="minStrip" type="text" value="${esc(edit(settings.glue.minStrip))}" size="6"></label>
              <label>Extra banding % <input name="bandWaste" type="number" min="0" max="100" step="1" value="${settings.bandWaste}"></label>
              <label>Banding roll, ft <input name="bandRoll" type="number" min="1" max="5000" step="1" value="${settings.bandRoll}"></label>
            </div>
          </details>
          <details class="cut-extra cut-rack-box"><summary>Offcut rack</summary>
            <div class="cut-settings">
              <label class="check"><input name="useOffcuts" type="checkbox" ${settings.useOffcuts ? 'checked' : ''}> Use offcuts before new stock</label>
              <label>Keep leftovers at least <input name="minWidth" type="text" value="${esc(edit(settings.minOffcut.width))}" size="6" aria-label="Smallest leftover width"></label>
              × <input name="minLength" type="text" value="${esc(edit(settings.minOffcut.length))}" size="6" aria-label="Smallest leftover length">
            </div>
            <div class="cut-rack"></div>
          </details>
          <div class="cut-savings" aria-live="polite"></div>
          <div class="cut-groups"></div>
          <div class="cut-estimate" aria-live="polite"></div>
          <p class="muted">Prices are in USD per sheet or board, per board foot, or per linear foot of the purchased stock (board feet = actual thickness × stock width × stock length ÷ 144). They are saved in this browser for each stock size, with the date and source, and exclude tax, shipping, labor and hardware. A blank price is unknown, not free. Use Export prices to back up or share your price book, and Import prices to load a supplier quote (CSV). Check-price links only open a store search; Workbench3D never fetches retailer prices.</p>
        </section>
        <section data-panel="joinery" hidden>
          ${machined.length
            ? `<p class="muted">${holes ? `${holes} holes to drill. ` : ''}Distances are to the near side of a cut and to the centre of a hole.</p>
              ${machined.map((r) => `<div class="cut-joinery"><strong>${r.qty} × ${esc(r.name)}</strong> <span class="muted">${esc(f(r.t))} × ${esc(f(r.w))} × ${esc(f(r.l))}</span>
                ${r.stale ? `<p class="error">${esc(STALE)}</p>` : ''}
                <ul>${r.machining!.ops.map((o) => `<li>${esc(describeOp(o, exact))}</li>`).join('')}</ul></div>`).join('')}`
            : '<p>No joints or drilling yet. Choose dados or hardware in the Cabinet Builder, or select two touching parts and use Add Joint….</p>'}
          ${hardware.length ? `<h3>Hardware</h3><ul>${hardware.map((h) => `<li>${h.qty} × ${esc(h.name)}</li>`).join('')}</ul>` : ''}
          ${notes.length ? `<h3>Check before cutting</h3><ul class="cut-notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        </section>`;

      const groupsEl = root.querySelector<HTMLElement>('.cut-groups')!;
      const estimateEl = root.querySelector<HTMLElement>('.cut-estimate')!;
      const savingsEl = root.querySelector<HTMLElement>('.cut-savings')!;
      const rackEl = root.querySelector<HTMLElement>('.cut-rack')!;
      const renderRack = () => {
        const g = groups[0];
        rackEl.innerHTML = `
          ${rack.length
            ? `<table class="cutlist compact"><thead><tr><th>Qty</th><th>Material</th><th>T</th><th>W</th><th>L</th><th></th></tr></thead><tbody>${rack
                .map((o) => `<tr><td>${o.qty}</td><td>${esc(o.material)}</td><td>${esc(f(o.thickness))}</td><td>${esc(f(o.width))}</td><td>${esc(f(o.length))}</td><td>${before ? '' : `<button type="button" data-action="rack-remove" data-id="${esc(o.id)}" aria-label="Remove one ${esc(o.material)} offcut ${esc(f(o.width))} × ${esc(f(o.length))}">Remove one</button>`}</td></tr>`).join('')}</tbody></table>`
            : '<p class="muted">The rack is empty. Add pieces you have, or record a cut to keep its leftovers.</p>'}
          ${before ? '' : `<div class="cut-settings">
            <label>Material <input name="rackMaterial" type="text" size="10" value="${esc(g?.material ?? '')}"></label>
            <label>T <input name="rackT" type="text" size="6" value="${esc(g ? edit(g.t) : '')}" aria-label="Offcut thickness"></label>
            <label>W <input name="rackW" type="text" size="6" aria-label="Offcut width, across the grain"></label>
            <label>L <input name="rackL" type="text" size="6" aria-label="Offcut length, along the grain"></label>
            <label>Qty <input name="rackQty" type="number" min="1" max="999" step="1" value="1"></label>
            <button type="button" data-action="rack-add">Add offcut</button>
          </div>`}
          <p><button type="button" data-action="rack-record">${before ? 'Undo recorded cut' : 'Record this cut'}</button>
          <span class="muted">${before ? 'The rack shows what is left after this cut. The plan below still shows the cut itself.' : 'After cutting: takes the used offcuts off the rack and adds the leftovers worth keeping.'} The rack is saved in this browser, not in the model.</span></p>`;
      };
      const setRack = (next: Offcut[]) => {
        rack = next;
        saveRack(rack);
        renderRack();
        recompute();
      };
      const updateEstimate = () => {
        const kept = layouts.reduce((n, l) => n + keptLeftovers(l, settings.minOffcut).length, 0);
        savingsEl.innerHTML = [
          ...bandingPlan(rows, settings.bandWaste, settings.bandRoll).map((b) => bandText(b, settings, f)),
          ...savingsLines(groups, plans, settings),
          ...(kept ? [`${kept} leftover${kept === 1 ? '' : 's'} worth keeping after this cut`] : []),
        ].map((l) => `<p>${esc(l)}.</p>`).join('');
        estimate = costEstimate(groups, layouts, settings);
        estimateEl.textContent = estimate.grandTotal === null
          ? `Quoted subtotal ${money(estimate.quotedSubtotal)} — incomplete: ${estimate.missingQuotes} unquoted stock group(s), ${estimate.unplacedParts} unplaced part(s).`
          : `Estimated stock material total: ${money(estimate.grandTotal)} (${estimate.lines.reduce((n, line) => n + line.count, 0)} purchased stock units).`;
        const stale = groups.filter((g) => {
          const qk = quoteKeyOf(g);
          return settings.quotes[qk] && isStale(settings.meta[qk], new Date(), settings.staleDays);
        }).length;
        if (stale) estimateEl.textContent += ` ${stale} price(s) older than ${settings.staleDays} days — check before buying.`;
        const els = [...groupsEl.querySelectorAll<HTMLElement>('.cut-group')];
        groups.forEach((g, i) => {
          const costEl = els.find((el) => el.dataset.key === g.key)?.querySelector<HTMLElement>('.cut-cost');
          if (costEl) costEl.textContent = describeCostLine(estimate.lines[i], g.kind);
        });
      };
      const priceMetaHtml = (g: StockGroup, qk: string) => {
        const quote = settings.quotes[qk];
        const m = settings.meta[qk];
        const parts = parseQuoteKey(qk) ?? { material: g.label, thickness: 0.75, kind: g.kind, width: g.width, length: g.length };
        const links = checkPriceLinks(parts, m)
          .map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.name)}</a>`).join(' · ');
        let status = 'No saved price.';
        if (quote && m) {
          const age = priceAgeDays(m);
          status = `Price from ${esc(m.store ?? 'unspecified source')}, ${esc(m.updated)} (${age} day${age === 1 ? '' : 's'} ago).`;
        } else if (quote) status = 'Price date unknown.';
        const stale = quote && isStale(m, new Date(), settings.staleDays);
        return `<div class="cut-price-meta${stale ? ' stale' : ''}">
          <span class="muted">${status}</span>${stale ? ` <strong class="warn">Re-check this price.</strong>` : ''}
          ${quote ? `<button type="button" data-action="price-source" aria-label="Price source for ${esc(g.label)}">Source…</button>` : ''}
          <span class="muted">Check price: ${links}</span>
        </div>`;
      };
      const render = () => {
        groupsEl.innerHTML = groups
          .map((g, i) => {
            const lay = layouts[i];
            const n = lay.pieces.length;
            const avg = n ? Math.round((lay.pieces.reduce((a, p) => a + p.used, 0) / n) * 100) : 0;
            const qk = quoteKeyOf(g);
            const quote = settings.quotes[qk];
            const unit = selectedUnit(qk);
            const unitOptions = (['piece', 'board_ft', 'linear_ft'] as const)
              .map((u) => `<option value="${u}" ${u === unit ? 'selected' : ''}>${esc(priceUnitOption(u, g.kind))}</option>`).join('');
            return `<div class="cut-group" data-key="${esc(g.key)}">
              <div class="cut-group-head">
                <strong>${esc(g.label)}</strong>
                <select name="kind" aria-label="Stock type for ${esc(g.label)}">
                  <option value="sheet" ${g.kind === 'sheet' ? 'selected' : ''}>Sheets</option>
                  <option value="board" ${g.kind === 'board' ? 'selected' : ''}>Boards</option>
                </select>
                <label>${g.kind === 'sheet' ? 'Sheet' : 'Board'} <input name="width" type="text" size="6" value="${esc(edit(g.width))}" aria-label="Stock width"></label>
                × <input name="length" type="text" size="6" value="${esc(edit(g.length))}" aria-label="Stock length">
                <label>USD <input name="price" inputmode="decimal" type="text" size="8" aria-label="Price in USD for ${esc(g.label)}" value="${quote ? quote.amount.toFixed(2) : ''}"></label>
                <select name="priceUnit" aria-label="Price unit for ${esc(g.label)}">${unitOptions}</select>
                <span class="cut-cost"></span>
                <span class="muted">${n} ${g.kind === 'sheet' ? (n === 1 ? 'sheet' : 'sheets') : n === 1 ? 'board' : 'boards'}, ${avg}% used</span>
              </div>
              ${priceMetaHtml(g, qk)}
              ${lay.tooBig.map((b) => `<p class="error">${esc(b.name)} (${f(b.length)} × ${f(b.width)}) — ${esc(b.reason)}.</p>`).join('')}
              ${g.rows.map((r) => { const x = stripsFor(g, r, settings); return x ? `<p class="muted">${esc(stripText(r, x, exact))}.</p>` : ''; }).join('')}
              ${lay.offcutPieces.map((p, pi) => `<p class="muted">Offcut ${f(p.offcut.width)} × ${f(p.offcut.length)}</p>${pieceSvg(p.offcut, p, `Offcut ${pi + 1}`, f)}`).join('')}
              ${lay.pieces.map((p, pi) => pieceSvg(lay.stock, p, `Stock piece ${pi + 1}`, f)).join('')}
            </div>`;
          })
          .join('');
        updateEstimate();
      };
      const recompute = () => {
        // A blur-triggered change can occur while focus is moving to another
        // field. Capture the field that is active *after* the focus transition,
        // not necessarily the field whose change caused this recompute.
        const active = document.activeElement;
        const focused = active instanceof HTMLInputElement && active.type === 'text'
          && root.contains(active) ? active : null;
        const key = focused?.closest<HTMLElement>('.cut-group')?.dataset.key;
        const name = focused?.name ?? '';
        const value = focused?.value ?? '';
        const start = focused?.selectionStart ?? null;
        const end = focused?.selectionEnd ?? null;
        groups = stockGroups(rows, settings, f);
        plans = plan();
        layouts = plans.map((p) => p.layout);
        render();
        if (focused) {
          const group = key === undefined ? root : [...groupsEl.querySelectorAll<HTMLElement>('.cut-group')]
            .find((item) => item.dataset.key === key);
          const replacement = [...(group?.querySelectorAll<HTMLInputElement>('input[type="text"]') ?? [])]
            .find((item) => item.name === name);
          if (replacement) {
            replacement.value = value;
            replacement.focus();
            if (start !== null && end !== null) replacement.setSelectionRange(start, end);
          }
        }
      };
      render();
      renderRack();

      root.querySelectorAll<HTMLButtonElement>('[role=tab]').forEach((b) =>
        b.addEventListener('click', () => {
          root.querySelectorAll<HTMLButtonElement>('[role=tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
          root.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
        }),
      );
      root.addEventListener('change', (e) => {
        const t = e.target as HTMLInputElement | HTMLSelectElement;
        const len = (v: string, fallback: number) => {
          const n = api.units.parse(v);
          if (n !== null && n >= 0) return n;
          api.ui.toast(`“${v}” isn’t a length. Kept ${edit(fallback)}.`, 'error');
          return fallback;
        };
        if (t.name === 'kerf' || t.name === 'margin') {
          settings[t.name] = len(t.value, settings[t.name]);
        }
        else if (t.name.startsWith('rack')) return; // read when the offcut is added
        else if (t.name === 'jointing' || t.name === 'oversize' || t.name === 'minStrip') {
          settings.glue[t.name] = Math.min({ jointing: 1, oversize: 12, minStrip: 48 }[t.name], len(t.value, settings.glue[t.name]));
          t.value = edit(settings.glue[t.name]);
        } else if (t.name === 'minWidth' || t.name === 'minLength') {
          const side = t.name === 'minWidth' ? 'width' : 'length';
          settings.minOffcut[side] = Math.min(1000, len(t.value, settings.minOffcut[side]));
          t.value = edit(settings.minOffcut[side]);
        } else if (t.name === 'bandWaste' || t.name === 'bandRoll') {
          const n = Number(t.value);
          const [low, high] = t.name === 'bandWaste' ? [0, 100] : [1, 5000];
          if (t.value.trim() && Number.isFinite(n) && n >= low && n <= high) settings[t.name] = n;
          else t.value = String(settings[t.name]);
        } else if (t.name === 'glue') settings.glue.enabled = (t as HTMLInputElement).checked;
        else if (t.name === 'useOffcuts') settings.useOffcuts = (t as HTMLInputElement).checked;
        else if (t.name === 'grain') settings.respectGrain = (t as HTMLInputElement).checked;
        else {
          const key = t.closest<HTMLElement>('.cut-group')?.dataset.key;
          const g = groups.find((x) => x.key === key);
          if (!g) return;
          const cur = { kind: g.kind, width: g.width, length: g.length };
          if (t.name === 'priceUnit') {
            if (!isPriceUnit(t.value)) return;
            const qk = quoteKeyOf(g);
            const existing = settings.quotes[qk];
            if (existing) settings.quotes[qk] = { amount: existing.amount, unit: t.value };
            else pendingUnits.set(qk, t.value);
            save(settings);
            updateEstimate();
            return;
          }
          if (t.name === 'price') {
            const qk = quoteKeyOf(g);
            const selectEl = t.closest<HTMLElement>('.cut-group')?.querySelector<HTMLSelectElement>('select[name=priceUnit]');
            const unit: PriceUnit = selectEl && isPriceUnit(selectEl.value) ? selectEl.value : selectedUnit(qk);
            const entered = t.value.trim();
            const price = parseStockPrice(entered);
            if (price === null) {
              delete settings.quotes[qk];
              delete settings.meta[qk];
              pendingUnits.set(qk, unit);
              if (entered) api.ui.toast('Invalid stock price. Enter USD with up to two decimal places, or leave blank for unknown.', 'error');
            } else {
              const changed = settings.quotes[qk]?.amount !== price || settings.quotes[qk]?.unit !== unit;
              settings.quotes[qk] = { amount: price, unit };
              if (changed || !settings.meta[qk]) settings.meta[qk] = { ...settings.meta[qk], updated: isoDay(new Date()) };
              pendingUnits.delete(qk);
            }
            save(settings);
            updateEstimate(); // Don't replace a focused input during blur/change.
            const metaEl = t.closest<HTMLElement>('.cut-group')?.querySelector<HTMLElement>('.cut-price-meta');
            if (metaEl) metaEl.outerHTML = priceMetaHtml(g, qk);
            return;
          }
          if (t.name === 'kind') {
            cur.kind = t.value as 'sheet' | 'board';
            if (cur.kind === 'sheet') Object.assign(cur, { width: 48, length: 96 });
            else Object.assign(cur, { width: boardWidthFor(Math.max(...g.rows.map((r) => r.w))), length: 96 });
          }
          if (t.name === 'width') cur.width = Math.max(0.25, len(t.value, g.width));
          if (t.name === 'length') cur.length = Math.max(0.25, len(t.value, g.length));
          settings.stock[g.key] = cur;
        }
        save(settings);
        // Defer until a blur/change and the ensuing focus transition have both
        // completed. Otherwise rendering can detach the next input mid-focus.
        queueMicrotask(recompute);
      });

      // on leaving a field show what is in use; while typing, the text and caret stay as they are
      root.addEventListener('focusout', (e) => {
        const t = e.target as HTMLInputElement;
        if (t.name === 'kerf' || t.name === 'margin') t.value = edit(settings[t.name]);
      });

      root.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action^=rack-]');
        if (!btn) return;
        if (btn.dataset.action === 'rack-remove') {
          setRack(rack.map((o) => (o.id === btn.dataset.id ? { ...o, qty: o.qty - 1 } : o)).filter((o) => o.qty > 0));
        } else if (btn.dataset.action === 'rack-add') {
          const field = (name: string) => rackEl.querySelector<HTMLInputElement>(`input[name=${name}]`)!.value;
          const [thickness, width, length] = ['rackT', 'rackW', 'rackL'].map((n) => api.units.parse(field(n)) ?? 0);
          try {
            if (!field('rackMaterial').trim()) throw new Error('Name the offcut’s material, the same as in the cut list.');
            setRack(addOffcut(rack, { material: field('rackMaterial'), thickness, width, length, qty: Number(field('rackQty')) }));
          } catch (err) {
            api.ui.toast((err as Error).message, 'error');
          }
        } else if (before) {
          const restored = before;
          before = null;
          setRack(restored);
        } else {
          try {
            const next = rackAfterCut(rack, groups.map((g, i) => ({ material: g.material, thickness: g.t, layout: layouts[i] })), settings.minOffcut);
            before = rack;
            setRack(next);
            api.ui.toast('Cut recorded. The offcut rack is up to date.');
          } catch (err) {
            api.ui.toast((err as Error).message, 'error');
          }
        }
      });

      root.addEventListener('click', async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action=price-source]');
        if (!btn) return;
        e.preventDefault();
        const g = groups.find((x) => x.key === btn.closest<HTMLElement>('.cut-group')?.dataset.key);
        if (!g) return;
        const qk = quoteKeyOf(g);
        const m = settings.meta[qk];
        const v = await api.ui.form(`Price source — ${g.label}`, [
          { name: 'store', label: 'Store or supplier', type: 'text', value: m?.store ?? '' },
          { name: 'url', label: 'Product or quote link (https)', type: 'text', value: m?.url ?? '' },
          { name: 'confirm', label: 'Price checked today', type: 'checkbox', value: false },
        ], 'Save');
        if (!v) return;
        const url = safeUrl(v.url);
        if (String(v.url ?? '').trim() && !url) api.ui.toast('Only https:// links are saved.', 'error');
        const store = String(v.store ?? '').trim().slice(0, 80);
        settings.meta[qk] = {
          updated: v.confirm || !m ? isoDay(new Date()) : m.updated,
          ...(store ? { store } : {}),
          ...(url ? { url } : {}),
        };
        save(settings);
        render();
      });

      const importPrices = async () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.csv,text/csv';
        const file = await new Promise<File | null>((res) => {
          input.addEventListener('change', () => res(input.files?.[0] ?? null), { once: true });
          input.addEventListener('cancel', () => res(null), { once: true });
          input.click();
        });
        if (!file) return;
        if (file.size > 2_000_000) {
          api.ui.toast('That file is too large for a price book (2 MB limit).', 'error');
          return;
        }
        const result = importPriceBookCsv(await file.text());
        const n = Object.keys(result.quotes).length;
        Object.assign(settings.quotes, result.quotes);
        Object.assign(settings.meta, result.meta);
        save(settings);
        render();
        api.ui.toast(`Imported ${n} price${n === 1 ? '' : 's'}.${result.errors.length ? ` ${result.errors.length} problem(s): ${result.errors.slice(0, 3).join(' ')}` : ''}`, result.errors.length && !n ? 'error' : 'info');
      };

      for (;;) {
        const choice = await api.ui.dialog('Cut list', root, ['Close', 'Import prices…', 'Export prices', 'Download CSV', 'Download PDF'], { wide: true });
        if (choice === 'Import prices…') {
          await importPrices();
          continue;
        }
        if (choice === 'Export prices') {
          api.ui.download('price-book.csv', exportPriceBookCsv(settings.quotes, settings.meta));
          continue;
        }
        if (choice === 'Download CSV') {
          const csv = exportCutListCsv(rows, estimate, f, precision) + shopCsv(rows, groups, settings, sheet());
          api.ui.download('cut-list.csv', csv);
        } else if (choice === 'Download PDF') {
          const title = api.modelName();
          const bytes = buildPdf(groups, layouts, rows, settings, f, title, precision, sheet());
          api.ui.download('cutting-plan.pdf', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
        } else break;
      }
    };
    api.registerCommand({ id: 'cutlist.show', label: 'Cut List…', run });
    api.registerTool({
      id: 'cutlist',
      name: 'Cut List',
      icon: api.icons.list,
      activate: (app) => {
        run();
        app.setTool('select');
      },
    });
  },
};

export default cutlist;
