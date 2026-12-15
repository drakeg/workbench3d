import { describe, expect, it } from 'vitest';
import {
  describeCostLine, estimateStockCost, money, parseStockPrice, readStockQuotes, stockQuantity, stockQuoteKey, writeStockQuotes,
} from '../src/core/materialCost';

describe('cut-list purchase estimates', () => {
  it('prices the number of whole sheets and boards, not the part board-foot volume', () => {
    const r = estimateStockCost([
      { key: 'plywood', label: 'Plywood 3/4', count: 2, unitPrice: 48.75, unplaced: 0 },
      { key: 'pine', label: 'Pine', count: 3, unitPrice: 6.25, unplaced: 0 },
    ]);
    expect(r.lines[0].extended).toBe(97.5);
    expect(r.lines[1].extended).toBe(18.75);
    expect(r.quotedSubtotal).toBe(116.25);
    expect(r.grandTotal).toBe(116.25);
    expect(r.missingQuotes).toBe(0);
  });

  it('distinguishes unpriced material from a user-entered zero-dollar stock item', () => {
    const missing = estimateStockCost([
      { key: 'a', label: 'Plywood', count: 1, unitPrice: 0, unplaced: 0 },
      { key: 'b', label: 'Boards', count: 2, unitPrice: null, unplaced: 0 },
    ]);
    expect(missing.quotedSubtotal).toBe(0);
    expect(missing.grandTotal).toBeNull();
    expect(missing.missingQuotes).toBe(1);
    expect(money(null)).toBe('Not quoted');
    expect(money(0)).toBe('$0.00');
  });

  it('marks an estimate incomplete when parts cannot fit on stock', () => {
    const r = estimateStockCost([{ key: 'x', label: 'Sheet', count: 2, unitPrice: 25, unplaced: 1 }]);
    expect(r.quotedSubtotal).toBe(50);
    expect(r.grandTotal).toBeNull();
    expect(r.unplacedParts).toBe(1);
  });

  it('parses prices as dollars without accepting negatives, currency, scientific notation or partial numbers', () => {
    expect(parseStockPrice(' 12.50 ')).toBe(12.5);
    expect(parseStockPrice('0')).toBe(0);
    for (const bad of ['', ' ', '-1', '1.234', '10.', '$10', '1e3', 'abc', 'Infinity', '01', '1,000']) {
      expect(parseStockPrice(bad), bad).toBeNull();
    }
  });

  it('does not apply a quote to different sheet dimensions or a board', () => {
    const a = stockQuoteKey('Plywood|48', 'sheet', 48, 96);
    expect(a).toBe(stockQuoteKey('Plywood|48', 'sheet', 48, 96));
    expect(a).not.toBe(stockQuoteKey('Plywood|48', 'sheet', 48, 120));
    expect(a).not.toBe(stockQuoteKey('Plywood|48', 'board', 48, 96));
    expect(a).not.toBe(stockQuoteKey('Plywood|48', 'sheet', 60, 96));
    expect(() => stockQuoteKey('Plywood|48', 'sheet', Infinity, 96)).toThrow();
    expect(() => stockQuoteKey('Plywood|48', 'sheet', 0, 96)).toThrow();
  });

  it('rejects invalid source data and arithmetic overflow', () => {
    expect(() => estimateStockCost([{ key: 'x', label: 'X', count: -1, unitPrice: 1, unplaced: 0 }])).toThrow();
    expect(() => estimateStockCost([{ key: 'x', label: 'X', count: 2, unitPrice: -3, unplaced: 0 }])).toThrow();
    expect(() => estimateStockCost([{ key: 'x', label: 'X', count: 1, unitPrice: Infinity, unplaced: 0 }])).toThrow();
    expect(() => estimateStockCost([{ key: 'x', label: 'X', count: 2_000_000, unitPrice: 999999999999, unplaced: 0 }])).toThrow();
  });
});

describe('explicit price units', () => {
  const dims = (t: number, w: number, l: number) => ({ thickness: t, width: w, length: l });

  it('computes purchased quantities', () => {
    expect(stockQuantity('piece', 3)).toBe(3);
    expect(stockQuantity('board_ft', 3, dims(0.75, 5.5, 96))).toBe(8.25);
    expect(stockQuantity('board_ft', 2, dims(0.75, 48, 96))).toBe(48);
    expect(stockQuantity('linear_ft', 2, dims(0.75, 3.5, 240))).toBe(40);
    expect(stockQuantity('linear_ft', 1, dims(0.75, 3.5, 100))).toBe(8.33);
  });

  it('costs measured units in exact cents', () => {
    const r = estimateStockCost([
      { key: 'a', label: 'A', count: 3, unitPrice: 6, unit: 'board_ft', dims: dims(0.75, 5.5, 96), unplaced: 0 },
      { key: 'b', label: 'B', count: 2, unitPrice: 2, unit: 'board_ft', dims: dims(0.75, 48, 96), unplaced: 0 },
      { key: 'c', label: 'C', count: 2, unitPrice: 3.15, unit: 'linear_ft', dims: dims(1.5, 3.5, 240), unplaced: 0 },
      { key: 'd', label: 'D', count: 1, unitPrice: 5.25, unit: 'board_ft', dims: dims(0.75, 3.5, 100), unplaced: 0 },
      { key: 'e', label: 'E', count: 1, unitPrice: 1.1, unit: 'linear_ft', dims: dims(1, 1, 100), unplaced: 0 },
      { key: 'f', label: 'F', count: 2, unitPrice: 10, unplaced: 0 },
    ]);
    expect(r.lines.map((l) => l.extended)).toEqual([49.5, 96, 126, 9.56, 9.16, 20]);
    expect(r.lines[0].quantity).toBe(8.25);
    expect(r.lines[3].quantity).toBe(1.82);
    expect(r.grandTotal).toBe(310.22);
  });

  it('defaults to piece and validates dims and unit', () => {
    const l = estimateStockCost([{ key: 'x', label: 'X', count: 4, unitPrice: 1, unplaced: 0 }]).lines[0];
    expect(l.unit).toBe('piece');
    expect(l.quantity).toBe(4);
    const base = { key: 'x', label: 'X', count: 1, unitPrice: 1, unplaced: 0 };
    expect(() => estimateStockCost([{ ...base, unit: 'board_ft' }])).toThrow('Invalid stock dimensions');
    expect(() => estimateStockCost([{ ...base, unit: 'linear_ft', dims: dims(1, 1, 0) }])).toThrow('Invalid stock dimensions');
    expect(() => estimateStockCost([{ ...base, unit: 'bogus' as never }])).toThrow('Invalid price unit');
    expect(() => estimateStockCost([{ ...base, unitPrice: null, unit: 'board_ft' }])).toThrow('Invalid stock dimensions');
    const unquoted = estimateStockCost([{ ...base, unitPrice: null, unit: 'board_ft', dims: dims(0.75, 48, 96) }]).lines[0];
    expect(unquoted.quantity).toBe(24);
    expect(unquoted.extended).toBeNull();
  });

  it('reads and writes stored quotes tolerantly', () => {
    expect(readStockQuotes({ a: 48.75 }, undefined)).toEqual({ a: { amount: 48.75, unit: 'piece' } });
    const m = {
      ok: { amount: 2, unit: 'board_ft' }, lin: { amount: 1.5, unit: 'linear_ft' },
      neg: { amount: -1, unit: 'board_ft' }, nan: { amount: NaN, unit: 'board_ft' }, frac: { amount: 1.234, unit: 'board_ft' },
      piece: { amount: 1, unit: 'piece' }, unk: { amount: 1, unit: 'x' }, bad: 5, both: { amount: 9, unit: 'board_ft' },
    };
    const q = readStockQuotes({ both: 3, neg: -2 }, m);
    expect(Object.keys(q).sort()).toEqual(['both', 'lin', 'ok']);
    expect(q.both).toEqual({ amount: 3, unit: 'piece' });
    expect(readStockQuotes('x', 5)).toEqual({});
    expect(readStockQuotes([1], null)).toEqual({});
    const w = writeStockQuotes(q);
    expect(w.prices).toEqual({ both: 3 });
    expect(w.measuredPrices).toEqual({ ok: { amount: 2, unit: 'board_ft' }, lin: { amount: 1.5, unit: 'linear_ft' } });
    expect(readStockQuotes(w.prices, w.measuredPrices)).toEqual(q);
  });

  it('describes cost lines', () => {
    const line = (count: number, unitPrice: number | null, unit: 'piece' | 'board_ft' | 'linear_ft', d: ReturnType<typeof dims>) =>
      estimateStockCost([{ key: 'k', label: 'K', count, unitPrice, unit, dims: d, unplaced: 0 }]).lines[0];
    expect(describeCostLine(line(1, null, 'piece', dims(1, 1, 1)), 'sheet')).toBe('Not quoted');
    expect(describeCostLine(line(2, 48.75, 'piece', dims(1, 1, 1)), 'sheet')).toBe('2 sheets × $48.75 = $97.50');
    expect(describeCostLine(line(1, 6, 'piece', dims(1, 1, 1)), 'board')).toBe('1 board × $6.00 = $6.00');
    expect(describeCostLine(line(2, 2, 'board_ft', dims(0.75, 48, 96)), 'sheet')).toBe('2 sheets = 48.00 bd ft × $2.00 = $96.00');
    expect(describeCostLine(line(1, 1.1, 'linear_ft', dims(1, 1, 100)), 'board')).toBe('1 board = 8.33 lin ft × $1.10 = $9.16');
  });
});
