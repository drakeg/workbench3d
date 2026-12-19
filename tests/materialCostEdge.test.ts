import { describe, expect, it } from 'vitest';
import { estimateStockCost, stockQuantity } from '../src/core/materialCost';

describe('explicit price units: edge cases', () => {
  const d = { thickness: 0.75, width: 48, length: 96 };

  it('handles zero count, zero price and unplaced parts with measured units', () => {
    const r = estimateStockCost([
      { key: 'z', label: 'Z', count: 0, unitPrice: 5, unit: 'board_ft', dims: d, unplaced: 0 },
      { key: 'f', label: 'F', count: 1, unitPrice: 0, unit: 'linear_ft', dims: d, unplaced: 2 },
    ]);
    expect(r.lines[0]).toMatchObject({ quantity: 0, extended: 0 });
    expect(r.lines[1]).toMatchObject({ quantity: 8, extended: 0 });
    expect(r.unplacedParts).toBe(2);
    expect(r.grandTotal).toBeNull();
    expect(r.quotedSubtotal).toBe(0);
  });

  it('rejects invalid counts and non-finite dims for measured units', () => {
    expect(() => stockQuantity('piece', -1)).toThrow('Invalid stock counts');
    expect(() => stockQuantity('board_ft', 1.5, d)).toThrow('Invalid stock counts');
    expect(() => stockQuantity('board_ft', 1, Object.assign({}, d, { width: NaN }))).toThrow('Invalid stock dimensions');
    expect(() => stockQuantity('linear_ft', 1, Object.assign({}, d, { length: -4 }))).toThrow('Invalid stock dimensions');
  });

  it('mixes missing quotes with measured quotes without a grand total', () => {
    const r = estimateStockCost([
      { key: 'a', label: 'A', count: 1, unitPrice: 2, unit: 'board_ft', dims: d, unplaced: 0 },
      { key: 'b', label: 'B', count: 1, unitPrice: null, unit: 'linear_ft', dims: d, unplaced: 0 },
    ]);
    expect(r.quotedSubtotal).toBe(48);
    expect(r.missingQuotes).toBe(1);
    expect(r.grandTotal).toBeNull();
  });

  it('rejects fractional-cent measured prices', () => {
    expect(() => estimateStockCost([{ key: 'a', label: 'A', count: 1, unitPrice: 1.005, unit: 'board_ft', dims: d, unplaced: 0 }])).toThrow('Invalid stock price');
  });
});
