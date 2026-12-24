/** Deterministic, local-only cut-list costing. Prices are user-entered USD per piece, board foot or linear foot of purchased stock. */

/** How a stock price is expressed. 'piece' = one whole purchased sheet or board (v1 semantics). */
export type PriceUnit = 'piece' | 'board_ft' | 'linear_ft';
export const PRICE_UNITS: readonly PriceUnit[] = ['piece', 'board_ft', 'linear_ft'];
export function isPriceUnit(value: unknown): value is PriceUnit {
  return typeof value === 'string' && (PRICE_UNITS as readonly string[]).includes(value);
}

/** A user-entered quote: USD (<= 2 decimals, >= 0) per `unit`. */
export interface StockQuote { amount: number; unit: PriceUnit }

/** Dimensions of ONE purchased stock piece, in inches. */
export interface StockDims { thickness: number; width: number; length: number }

const round2 = (x: number): number => Math.round(Number((x * 100).toFixed(6))) / 100;
const positive = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Purchased quantity in `unit`, rounded to hundredths for measured units. */
export function stockQuantity(unit: PriceUnit, count: number, dims?: StockDims): number {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid stock counts');
  if (!isPriceUnit(unit)) throw new Error('Invalid price unit');
  if (unit === 'piece') return count;
  if (unit === 'board_ft') {
    if (!dims || !positive(dims.thickness) || !positive(dims.width) || !positive(dims.length)) throw new Error('Invalid stock dimensions');
    return round2((count * dims.thickness * dims.width * dims.length) / 144);
  }
  if (!dims || !positive(dims.length)) throw new Error('Invalid stock dimensions');
  return round2((count * dims.length) / 12);
}

export interface PricedStock {
  key: string;
  label: string;
  count: number;
  /** USD per `unit`; null means not quoted. */
  unitPrice: number | null;
  /** Default 'piece'. */
  unit?: PriceUnit;
  /** Required when unit is 'board_ft' or 'linear_ft'. */
  dims?: StockDims;
  /** Number of parts that couldn't be placed on the selected stock size. */
  unplaced: number;
}

export interface CostLine extends PricedStock {
  /** Always populated (defaults to 'piece'). */
  unit: PriceUnit;
  /** stockQuantity(unit, count, dims). Populated even when unitPrice is null. */
  quantity: number;
  extended: number | null;
}
export interface CostEstimate {
  lines: CostLine[];
  /** Sum of priced lines only; never a misleading grand total when quotes are missing. */
  quotedSubtotal: number;
  grandTotal: number | null;
  missingQuotes: number;
  unplacedParts: number;
}

/** Quotes belong to the actual purchasable stock format, not just a material/thickness.
 * Store dimensions in 1/64-inch increments, matching cut-list grouping precision.
 */
export function stockQuoteKey(group: string, kind: 'sheet' | 'board', width: number, length: number): string {
  if (![width, length].every((n) => Number.isFinite(n) && n > 0)) throw new Error('Invalid stock dimensions');
  return JSON.stringify([group, kind, Math.round(width * 64), Math.round(length * 64)]);
}

/** Reject negative, non-finite, malformed and fractional-cent prices. Blank means unknown, not free. */
export function parseStockPrice(value: string): number | null {
  const normalized = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isSafeInteger(Math.round(amount * 100)) && amount <= Number.MAX_SAFE_INTEGER / 100 ? amount : null;
}

export function estimateStockCost(stocks: readonly PricedStock[]): CostEstimate {
  let cents = 0;
  let missingQuotes = 0;
  let unplacedParts = 0;
  const lines = stocks.map((stock): CostLine => {
    if (!Number.isSafeInteger(stock.count) || stock.count < 0 || !Number.isSafeInteger(stock.unplaced) || stock.unplaced < 0) {
      throw new Error('Invalid stock counts');
    }
    const unit = stock.unit ?? 'piece';
    if (!isPriceUnit(unit)) throw new Error('Invalid price unit');
    const quantity = stockQuantity(unit, stock.count, stock.dims);
    const price = stock.unitPrice;
    if (price !== null && (price < 0 || !Number.isFinite(price) || Math.abs(Math.round(price * 100) - price * 100) > 1e-7)) {
      throw new Error('Invalid stock price');
    }
    let totalCents: number | null = null;
    if (price !== null) {
      const priceCents = Math.round(price * 100);
      if (unit === 'piece') totalCents = priceCents * stock.count;
      else {
        const qtyHundredths = Math.round(Number((quantity * 100).toFixed(6)));
        totalCents = Math.round(Number(((qtyHundredths * priceCents) / 100).toFixed(6)));
      }
    }
    if (totalCents !== null && !Number.isSafeInteger(totalCents)) throw new Error('Stock cost overflow');
    // nothing to buy (offcuts cover it) needs no price
    if (totalCents === null) missingQuotes += stock.count || stock.unplaced ? 1 : 0;
    else cents += totalCents;
    if (!Number.isSafeInteger(cents)) throw new Error('Cost estimate overflow');
    unplacedParts += stock.unplaced;
    return { ...stock, unit, quantity, extended: totalCents === null ? null : totalCents / 100 };
  });
  return { lines, quotedSubtotal: cents / 100, grandTotal: missingQuotes === 0 && unplacedParts === 0 ? cents / 100 : null, missingQuotes, unplacedParts };
}

export const money = (amount: number | null): string => (amount === null ? 'Not quoted' : '$' + amount.toFixed(2));

/** Short unit label for UI/PDF: piece -> 'sheet' | 'board'; board_ft -> 'bd ft'; linear_ft -> 'lin ft'. */
export function priceUnitLabel(unit: PriceUnit, kind: 'sheet' | 'board'): string {
  return unit === 'piece' ? kind : unit === 'board_ft' ? 'bd ft' : 'lin ft';
}

/** Long label for <option> text. */
export function priceUnitOption(unit: PriceUnit, kind: 'sheet' | 'board'): string {
  return unit === 'piece' ? `per ${kind}` : unit === 'board_ft' ? 'per board foot' : 'per linear foot';
}

/** One human-readable line used by the UI and the PDF. */
export function describeCostLine(line: CostLine, kind: 'sheet' | 'board'): string {
  if (line.unitPrice === null) return 'Not quoted';
  const noun = `${line.count} ${kind}${line.count === 1 ? '' : 's'}`;
  if (line.unit === 'piece') return `${noun} × ${money(line.unitPrice)} = ${money(line.extended)}`;
  return `${noun} = ${line.quantity.toFixed(2)} ${priceUnitLabel(line.unit, kind)} × ${money(line.unitPrice)} = ${money(line.extended)}`;
}

const validAmount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && Math.round(v * 100) / 100 === v;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Read stored quotes (tolerant of any JSON). Piece entries win over measured ones for the same key. */
export function readStockQuotes(prices: unknown, measuredPrices: unknown): Record<string, StockQuote> {
  const out: Record<string, StockQuote> = {};
  if (isRecord(measuredPrices)) {
    for (const [key, value] of Object.entries(measuredPrices)) {
      if (isRecord(value) && validAmount(value.amount) && (value.unit === 'board_ft' || value.unit === 'linear_ft')) {
        out[key] = { amount: value.amount, unit: value.unit };
      }
    }
  }
  if (isRecord(prices)) {
    for (const [key, value] of Object.entries(prices)) if (validAmount(value)) out[key] = { amount: value, unit: 'piece' };
  }
  return out;
}

/** Inverse of readStockQuotes: piece quotes -> prices; others -> measuredPrices. */
export function writeStockQuotes(quotes: Readonly<Record<string, StockQuote>>): {
  prices: Record<string, number>;
  measuredPrices: Record<string, { amount: number; unit: 'board_ft' | 'linear_ft' }>;
} {
  const prices: Record<string, number> = {};
  const measuredPrices: Record<string, { amount: number; unit: 'board_ft' | 'linear_ft' }> = {};
  for (const [key, q] of Object.entries(quotes)) {
    if (q.unit === 'piece') prices[key] = q.amount;
    else measuredPrices[key] = { amount: q.amount, unit: q.unit };
  }
  return { prices, measuredPrices };
}
