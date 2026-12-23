import type { AddOn, WorkbenchAPI } from '../src/plugins/api';
import type { Group } from '../src/core/document';
import { LayoutResult, boardWidthFor, layoutParts, placementOutline } from '../src/core/cutlayout';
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
    const existing = rows.find((r) => r.name === name && r.material === material && key64(r.t) === key64(t) && key64(r.w) === key64(w) && key64(r.l) === key64(l) && key64(r.band) === key64(band) && sameNotch(r.notch, notch));
    if (existing) existing.qty++;
    else rows.push({ name, material, stock, t, w, l, qty: 1, band, notch });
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
      };
      groups.set(key, g);
    }
    g.rows.push(r);
  }
  for (const g of groups.values()) {
    const metal = g.rows.some((r) => /steel|alumin|metal|tube|angle|channel/i.test(`${r.stock} ${r.material}`));
    if (metal) {
      // bar stock and tube come in 20' sticks, cut to length (no grain, but a profile can't turn)
      g.kind = 'board';
      g.width = Math.max(...g.rows.map((r) => r.w));
      g.length = 240;
    }
    // wide parts can't come from boards
    else if (g.kind === 'board' && g.rows.some((r) => r.w > 11.25 + 1e-6)) g.kind = 'sheet';
    if (g.kind === 'board' && !metal) {
      g.width = boardWidthFor(Math.max(...g.rows.map((r) => r.w)));
      const longest = Math.max(...g.rows.map((r) => r.l));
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

export function layoutGroup(g: StockGroup, s: Settings): LayoutResult {
  const stock = { width: g.width, length: g.length };
  try {
    return layoutParts(
      g.rows.map((r) => ({ name: r.name, width: r.w, length: r.l, qty: r.qty, notch: r.notch, canRotate: g.grainless || !s.respectGrain })),
      stock,
      { kerf: s.kerf, margin: s.margin },
    );
  } catch (e) {
    // A setting this stock can't take (a trim margin wider than the board, say) must leave the
    // dialog usable so it can be corrected; the parts are reported as unplaced.
    const reason = (e as Error).message;
    return { stock, pieces: [], tooBig: g.rows.flatMap((r) => Array.from({ length: r.qty }, () => ({ name: r.name, width: r.w, length: r.l, reason }))) };
  }
}

// ---------- drawings ----------

const WOOD = '#ead7b0';
const WOOD_RGB: RGB = [0.918, 0.843, 0.69];

/** One piece of stock as SVG, length running left to right. */
function pieceSvg(lay: LayoutResult, i: number, fmt: (n: number) => string, maxWidthPx = 640): string {
  const { width: W, length: L } = lay.stock;
  const scale = Math.min(maxWidthPx / L, 220 / W);
  // Boards are drawn at least 28 px tall so their labels are readable (only across, never along).
  const sy = Math.max(scale, 28 / W);
  const pw = L * scale;
  const ph = W * sy;
  const rects = lay.pieces[i].placements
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
  return `<svg class="cut-sheet" viewBox="-1 -1 ${pw + 2} ${ph + 2}" width="${pw + 2}" height="${ph + 2}" role="img" aria-label="Stock piece ${i + 1}">
    <rect x="0" y="0" width="${pw}" height="${ph}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 3"/>${rects}</svg>`;
}

export function buildPdf(groups: StockGroup[], layouts: LayoutResult[], rows: Row[], s: Settings, fmt: (n: number) => string, title: string, precision = ''): Uint8Array {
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
  const bandFt = totalBandFeet(rows);
  if (bandFt > 0) {
    pdf.text(`Edge banding: ${bandFt.toFixed(1)} ft`, M, y, { size: 10 });
    y += 14;
  }
  groups.forEach((g, i) => {
    const lay = layouts[i];
    const n = lay.pieces.length;
    const avg = n ? lay.pieces.reduce((a, p) => a + p.used, 0) / n : 0;
    const what = g.kind === 'sheet' ? `${n} sheet${n === 1 ? '' : 's'} ${fmt(g.width)} × ${fmt(g.length)}` : `${n} board${n === 1 ? '' : 's'} ${fmt(g.width)} wide × ${fmt(g.length)}`;
    pdf.text(`${g.label}: ${what}  (${Math.round(avg * 100)}% used)`, M, y, { size: 10 });
    y += 14;
    for (const b of lay.tooBig) {
      pdf.text(`  ${b.name} (${fmt(b.length)} × ${fmt(b.width)}) — ${b.reason}`, M, y, { size: 9, color: [0.7, 0.1, 0.1] });
      y += 13;
    }
  });
  footer(pageNo++);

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
    const { width: W, length: L } = lay.stock;
    const scale = Math.min((PW - 2 * M) / L, g.kind === 'sheet' ? (PH - 2 * M - 60) / W : 1e9);
    const sy = Math.max(scale, 26 / W); // boards at least 26 pt tall so labels fit
    const h = W * sy;
    lay.pieces.forEach((piece, pi) => {
      if (yy + h + 40 > PH - 30) {
        pdf.page(PW, PH);
        footer(pageNo++);
        yy = M;
      }
      const used = Math.round(piece.used * 100);
      pdf.text(`${g.label}: ${g.kind === 'sheet' ? 'sheet' : 'board'} ${pi + 1} of ${lay.pieces.length}  (${used}% used)`, M, yy + 10, { size: 10, bold: true });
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

// ---------- the dialog ----------

const cutlist: AddOn = {
  id: 'workbench.cutlist',
  name: 'Cut List',
  version: '2.0.0',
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
      version: 2, kerf: s.kerf, margin: s.margin, respectGrain: s.respectGrain, stock: s.stock, ...writeStockQuotes(s.quotes),
      priceMeta: s.meta, staleDays: s.staleDays,
    }));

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
      let layouts = groups.map((g) => layoutGroup(g, settings));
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
          <div class="cut-groups"></div>
          <div class="cut-estimate" aria-live="polite"></div>
          <p class="muted">Prices are in USD per sheet or board, per board foot, or per linear foot of the purchased stock (board feet = actual thickness × stock width × stock length ÷ 144). They are saved in this browser for each stock size, with the date and source, and exclude tax, shipping, labor and hardware. A blank price is unknown, not free. Use Export prices to back up or share your price book, and Import prices to load a supplier quote (CSV). Check-price links only open a store search; Workbench3D never fetches retailer prices.</p>
        </section>`;

      const groupsEl = root.querySelector<HTMLElement>('.cut-groups')!;
      const estimateEl = root.querySelector<HTMLElement>('.cut-estimate')!;
      const updateEstimate = () => {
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
              ${lay.pieces.map((_, pi) => pieceSvg(lay, pi, f)).join('')}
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
        layouts = groups.map((g) => layoutGroup(g, settings));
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
          const csv = exportCutListCsv(rows, estimate, f, precision);
          api.ui.download('cut-list.csv', csv);
        } else if (choice === 'Download PDF') {
          const title = api.modelName();
          const bytes = buildPdf(groups, layouts, rows, settings, f, title, precision);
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
