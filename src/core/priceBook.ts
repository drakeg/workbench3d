import { PriceUnit, StockQuote, isPriceUnit, parseStockPrice } from './materialCost';

/**
 * Price book: where and when each saved stock price came from, CSV import/export, and
 * "check price" search links. No retailer data is fetched; prices are always user-entered.
 * Quote keys are stockQuoteKey(group, kind, width, length) where group is `${material}|${round(t*64)}`.
 */

export interface PriceMeta {
  /** Where the price came from, e.g. a store or lumberyard name. */
  store?: string;
  /** https link to the product or quote. */
  url?: string;
  /** Day the price was entered or confirmed, YYYY-MM-DD. */
  updated: string;
}

export const DEFAULT_STALE_DAYS = 60;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The local calendar day, YYYY-MM-DD (so a price entered at 11 pm isn't dated tomorrow). */
export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function validDay(s: unknown): s is string {
  return typeof s === 'string' && ISO_DAY.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
}

/** Only absolute https links are kept, so a pasted value can't become a script or local link. */
export function safeUrl(s: unknown): string | undefined {
  if (typeof s !== 'string' || !s.trim()) return undefined;
  try {
    const u = new URL(s.trim());
    return u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

const cleanStore = (s: unknown) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, 80) : undefined);

/** Read stored metadata, tolerant of any JSON. */
export function readPriceMeta(raw: unknown): Record<string, PriceMeta> {
  const out: Record<string, PriceMeta> = {};
  if (!isRecord(raw)) return out;
  for (const [key, v] of Object.entries(raw)) {
    if (!isRecord(v) || !validDay(v.updated)) continue;
    const m: PriceMeta = { updated: v.updated };
    const store = cleanStore(v.store);
    const url = safeUrl(v.url);
    if (store) m.store = store;
    if (url) m.url = url;
    out[key] = m;
  }
  return out;
}

/** Whole days since the price was entered (0 = today). */
export function priceAgeDays(meta: PriceMeta, today: Date = new Date()): number {
  const then = Date.parse(meta.updated + 'T00:00:00Z');
  const now = Date.parse(isoDay(today) + 'T00:00:00Z');
  return Math.max(0, Math.round((now - then) / 86_400_000));
}

/** A quote with no date is treated as stale: nobody knows when it was right. */
export function isStale(meta: PriceMeta | undefined, today: Date = new Date(), maxDays = DEFAULT_STALE_DAYS): boolean {
  return !meta || priceAgeDays(meta, today) > maxDays;
}

export interface StockKeyParts {
  material: string;
  /** Inches. */
  thickness: number;
  kind: 'sheet' | 'board';
  width: number;
  length: number;
}

/** Inverse of stockQuoteKey for keys whose group is `${material}|${t64}`. */
export function parseQuoteKey(key: string): StockKeyParts | null {
  try {
    const a: unknown = JSON.parse(key);
    if (!Array.isArray(a) || a.length !== 4) return null;
    const [group, kind, w64, l64] = a;
    if (typeof group !== 'string' || (kind !== 'sheet' && kind !== 'board') || !Number.isInteger(w64) || !Number.isInteger(l64)) return null;
    const bar = group.lastIndexOf('|');
    if (bar < 0) return null;
    const t64 = Number(group.slice(bar + 1));
    if (!Number.isInteger(t64) || t64 <= 0 || w64 <= 0 || l64 <= 0) return null;
    return { material: group.slice(0, bar), thickness: t64 / 64, kind, width: w64 / 64, length: l64 / 64 };
  } catch {
    return null;
  }
}

export function quoteKeyFromParts(p: StockKeyParts): string {
  return JSON.stringify([`${p.material}|${Math.round(p.thickness * 64)}`, p.kind, Math.round(p.width * 64), Math.round(p.length * 64)]);
}

export const PRICE_BOOK_HEADER = ['material', 'thickness_in', 'kind', 'width_in', 'length_in', 'price_usd', 'unit', 'store', 'url', 'updated'] as const;

/** Quote a CSV cell; cells that a spreadsheet would run as a formula are prefixed with '. */
function cell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  return '"' + safe.replace(/"/g, '""') + '"';
}

const num = (n: number) => String(Math.round(n * 10000) / 10000);

export function exportPriceBookCsv(quotes: Readonly<Record<string, StockQuote>>, meta: Readonly<Record<string, PriceMeta>>): string {
  const lines = [PRICE_BOOK_HEADER.join(',')];
  const entries = Object.entries(quotes)
    .map(([k, q]) => ({ k, q, p: parseQuoteKey(k) }))
    .filter((e): e is { k: string; q: StockQuote; p: StockKeyParts } => e.p !== null)
    .sort((a, b) => a.p.material.localeCompare(b.p.material) || a.p.thickness - b.p.thickness || a.p.width - b.p.width || a.p.length - b.p.length);
  for (const { k, q, p } of entries) {
    const m = meta[k];
    lines.push([
      cell(p.material), num(p.thickness), p.kind, num(p.width), num(p.length),
      q.amount.toFixed(2), q.unit, cell(m?.store ?? ''), cell(m?.url ?? ''), m?.updated ?? '',
    ].join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

/** Minimal RFC 4180 parser: quoted cells, doubled quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

export interface PriceBookImport {
  quotes: Record<string, StockQuote>;
  meta: Record<string, PriceMeta>;
  /** One message per rejected row, with its 1-based line number. */
  errors: string[];
}

const MAX_ROWS = 5000;

/**
 * Parse a price book CSV. Rows with a bad size, price or unit are skipped and reported; the
 * rest still import. A blank or invalid `updated` date becomes `today`; a non-https url is dropped.
 * Columns are matched by header name, so a spreadsheet can reorder them.
 */
export function importPriceBookCsv(text: string, today: Date = new Date()): PriceBookImport {
  const out: PriceBookImport = { quotes: {}, meta: {}, errors: [] };
  const rows = parseCsv(text);
  if (!rows.length) return { ...out, errors: ['The file is empty.'] };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(PRICE_BOOK_HEADER.map((h) => [h, head.indexOf(h)])) as Record<(typeof PRICE_BOOK_HEADER)[number], number>;
  const missing = (['material', 'thickness_in', 'kind', 'width_in', 'length_in', 'price_usd'] as const).filter((h) => col[h] < 0);
  if (missing.length) return { ...out, errors: [`Missing column(s): ${missing.join(', ')}.`] };
  if (rows.length - 1 > MAX_ROWS) out.errors.push(`Only the first ${MAX_ROWS} rows were read.`);
  const get = (r: string[], h: (typeof PRICE_BOOK_HEADER)[number]) => {
    const raw = col[h] >= 0 ? (r[col[h]] ?? '').trim() : '';
    return raw.startsWith("'") && /^'[=+\-@]/.test(raw) ? raw.slice(1) : raw;
  };
  for (const [i, r] of rows.slice(1, MAX_ROWS + 1).entries()) {
    const line = i + 2;
    const material = get(r, 'material');
    const [t, w, l] = (['thickness_in', 'width_in', 'length_in'] as const).map((h) => Number(get(r, h)));
    const kind = get(r, 'kind').toLowerCase();
    const unitRaw = get(r, 'unit') || 'piece';
    const price = parseStockPrice(get(r, 'price_usd').replace(/^\$/, ''));
    if (!material) { out.errors.push(`Line ${line}: material is blank.`); continue; }
    if (![t, w, l].every((n) => Number.isFinite(n) && n > 0)) { out.errors.push(`Line ${line}: thickness, width and length must be positive inches.`); continue; }
    if (kind !== 'sheet' && kind !== 'board') { out.errors.push(`Line ${line}: kind must be "sheet" or "board".`); continue; }
    if (!isPriceUnit(unitRaw)) { out.errors.push(`Line ${line}: unit must be piece, board_ft or linear_ft.`); continue; }
    if (price === null) { out.errors.push(`Line ${line}: price must be USD with up to two decimals.`); continue; }
    const key = quoteKeyFromParts({ material, thickness: t, kind, width: w, length: l });
    out.quotes[key] = { amount: price, unit: unitRaw as PriceUnit };
    const updated = get(r, 'updated');
    const m: PriceMeta = { updated: validDay(updated) ? updated : isoDay(today) };
    const store = cleanStore(get(r, 'store'));
    const url = safeUrl(get(r, 'url'));
    if (store) m.store = store;
    if (url) m.url = url;
    else if (get(r, 'url')) out.errors.push(`Line ${line}: link ignored (only https:// links are kept).`);
    out.meta[key] = m;
  }
  return out;
}

export interface PriceLink {
  name: string;
  url: string;
}

/**
 * Search links for checking a price by hand. Nothing is fetched; the user opens them.
 * The saved source link (if any) comes first.
 */
export function checkPriceLinks(p: Pick<StockKeyParts, 'material' | 'thickness' | 'kind' | 'width' | 'length'>, meta?: PriceMeta): PriceLink[] {
  const frac = (n: number) => {
    const whole = Math.floor(n + 1e-9);
    const rest = Math.round((n - whole) * 16);
    if (!rest) return String(whole);
    const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
    const d = g(rest, 16);
    return `${whole ? whole + ' ' : ''}${rest / d}/${16 / d}`;
  };
  const q = p.kind === 'sheet'
    ? `${frac(p.thickness)} in ${p.material} ${Math.round(p.width / 12)} ft x ${Math.round(p.length / 12)} ft sheet`
    : `${p.material} board ${frac(p.thickness)} x ${frac(p.width)} x ${Math.round(p.length / 12)} ft`;
  const enc = encodeURIComponent(q.trim());
  const links: PriceLink[] = [];
  if (meta?.url) links.push({ name: meta.store || 'Saved link', url: meta.url });
  links.push(
    { name: 'Home Depot', url: `https://www.homedepot.com/s/${enc}` },
    { name: "Lowe's", url: `https://www.lowes.com/search?searchTerm=${enc}` },
  );
  return links;
}
