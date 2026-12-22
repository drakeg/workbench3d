import { describe, expect, it } from 'vitest';
import { stockQuoteKey } from '../src/core/materialCost';
import {
  checkPriceLinks, exportPriceBookCsv, importPriceBookCsv, isStale, parseCsv, parseQuoteKey, priceAgeDays,
  quoteKeyFromParts, readPriceMeta, safeUrl,
} from '../src/core/priceBook';

const ply = stockQuoteKey('Plywood|48', 'sheet', 48, 96);
const today = new Date('2026-12-21T15:00:00Z');

describe('price book', () => {
  it('round-trips cut-list quote keys', () => {
    const p = parseQuoteKey(ply)!;
    expect(p).toEqual({ material: 'Plywood', thickness: 0.75, kind: 'sheet', width: 48, length: 96 });
    expect(quoteKeyFromParts(p)).toBe(ply);
    expect(parseQuoteKey(stockQuoteKey('Pipe|Weird|16', 'board', 5.5, 96))!.material).toBe('Pipe|Weird');
    expect(parseQuoteKey('nonsense')).toBeNull();
    expect(parseQuoteKey(JSON.stringify(['NoBar', 'sheet', 1, 1]))).toBeNull();
  });

  it('ages prices and flags stale or undated ones', () => {
    expect(priceAgeDays({ updated: '2026-12-21' }, today)).toBe(0);
    expect(priceAgeDays({ updated: '2026-10-22' }, today)).toBe(60);
    expect(isStale({ updated: '2026-10-22' }, today, 60)).toBe(false);
    expect(isStale({ updated: '2026-10-21' }, today, 60)).toBe(true);
    expect(isStale(undefined, today)).toBe(true);
  });

  it('keeps only https links and valid dates from storage', () => {
    expect(safeUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeUrl('http://example.com')).toBeUndefined();
    expect(safeUrl('https://example.com/p?id=1')).toBe('https://example.com/p?id=1');
    const m = readPriceMeta({ a: { updated: '2026-12-01', store: ' Yard ', url: 'data:text/html,x' }, b: { updated: 'soon' }, c: 5 });
    expect(m).toEqual({ a: { updated: '2026-12-01', store: 'Yard' } });
  });

  it('exports and re-imports the same quotes and sources', () => {
    const board = stockQuoteKey('Poplar|48', 'board', 5.5, 96);
    const quotes = { [ply]: { amount: 54.98, unit: 'piece' as const }, [board]: { amount: 4.25, unit: 'board_ft' as const } };
    const meta = { [ply]: { updated: '2026-12-01', store: 'Big "Box"', url: 'https://example.com/ply' } };
    const csv = exportPriceBookCsv(quotes, meta);
    expect(csv.split('\r\n')[0]).toBe('material,thickness_in,kind,width_in,length_in,price_usd,unit,store,url,updated');
    const back = importPriceBookCsv(csv, today);
    expect(back.errors).toEqual([]);
    expect(back.quotes).toEqual(quotes);
    expect(back.meta[ply]).toEqual(meta[ply]);
    expect(back.meta[board]).toEqual({ updated: '2026-12-21' }); // undated rows are dated on import
  });

  it('neutralizes spreadsheet formulas on export and restores them on import', () => {
    const k = quoteKeyFromParts({ material: '=HYPERLINK("x")', thickness: 0.5, kind: 'sheet', width: 48, length: 96 });
    const csv = exportPriceBookCsv({ [k]: { amount: 1, unit: 'piece' } }, {});
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(Object.keys(importPriceBookCsv(csv, today).quotes)).toEqual([k]);
  });

  it('reports bad rows by line and still imports the good ones', () => {
    const csv = [
      'Material,Kind,Thickness_in,Width_in,Length_in,Price_USD,Unit,URL',
      'Plywood,sheet,0.75,48,96,$54.98,,http://insecure.example',
      ',sheet,0.75,48,96,10,piece,',
      'MDF,slab,0.75,48,96,10,piece,',
      'MDF,sheet,0.75,48,96,10.999,piece,',
      'MDF,sheet,0,48,96,10,piece,',
      'Oak,board,1,6,96,9,per_lb,',
    ].join('\n');
    const r = importPriceBookCsv(csv, today);
    expect(Object.keys(r.quotes)).toEqual([ply]);
    expect(r.quotes[ply]).toEqual({ amount: 54.98, unit: 'piece' });
    expect(r.errors.map((e) => e.slice(0, 7))).toEqual(['Line 2:', 'Line 3:', 'Line 4:', 'Line 5:', 'Line 6:', 'Line 7:']);
    expect(importPriceBookCsv('a,b\n1,2', today).errors[0]).toMatch(/Missing column/);
    expect(importPriceBookCsv('', today).errors).toEqual(['The file is empty.']);
  });

  it('parses quoted CSV cells with commas, quotes and newlines', () => {
    expect(parseCsv('\uFEFFa,"b,c","d ""e""\nf"\r\n\r\n1,2,3')).toEqual([['a', 'b,c', 'd "e"\nf'], ['1', '2', '3']]);
  });

  it('builds check-price search links, saved link first', () => {
    const links = checkPriceLinks(parseQuoteKey(ply)!, { updated: '2026-12-01', store: 'Yard', url: 'https://yard.example/ply' });
    expect(links.map((l) => l.name)).toEqual(['Yard', 'Home Depot', "Lowe's"]);
    expect(links[1].url).toBe('https://www.homedepot.com/s/' + encodeURIComponent('3/4 in Plywood 4 ft x 8 ft sheet'));
    expect(links.every((l) => l.url.startsWith('https://'))).toBe(true);
  });
});
