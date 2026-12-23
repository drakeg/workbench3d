import type { CostEstimate } from './materialCost';
import { cutListCells, type CutListRow } from './cutlistTable';

/** Dimensions are internal inches. Display labels use the active document units. */
export type CutListCsvRow = CutListRow;

const quote = (value: string): string => '"' + value.replace(/"/g, '""') + '"';

/**
 * Export editable cut-list data. The explicit inch columns use four decimal places
 * independently of the display preference so fractional measurements remain exact.
 */
export function exportCutListCsv(rows: readonly CutListCsvRow[], estimate: CostEstimate, formatLength: (inches: number) => string, precision = ''): string {
  // the banding column and total only appear when some part is banded, so plain exports keep their shape
  const bandFt = rows.reduce((a, r) => a + (r.band ?? 0) * r.qty, 0) / 12;
  const banded = bandFt > 0;
  // likewise the notch columns, for L-shaped parts
  const notched = rows.some((r) => r.notch);
  return ['Qty,Part,Material,Thickness,Width,Length,Thickness (in),Width (in),Length (in)' + (banded ? ',Edge band (in)' : '') + (notched ? ',Notch width (in),Notch length (in)' : '')]
    .concat(rows.map((r) => [r, cutListCells(r, formatLength)] as const).map(([r, c]) => [
      c.qty, quote(c.name), quote(c.material), quote(c.t), quote(c.w), quote(c.l),
      r.t.toFixed(4), r.w.toFixed(4), r.l.toFixed(4),
      ...(banded ? [r.band ? r.band.toFixed(4) : ''] : []),
      ...(notched ? [r.notch?.width.toFixed(4) ?? '', r.notch?.length.toFixed(4) ?? ''] : []),
    ].join(',')))
    .concat(['', 'Stock,Stock units,USD per price unit,Extended USD,Unplaced parts,Price unit,Priced quantity'])
    .concat(estimate.lines.map((line) => [
      quote(line.label), line.count, line.unitPrice ?? '', line.extended ?? '', line.unplaced,
      line.unitPrice === null ? '' : line.unit,
      line.unitPrice === null ? '' : line.unit === 'piece' ? String(line.quantity) : line.quantity.toFixed(2),
    ].join(',')))
    .concat([
      ...(banded ? [`Edge banding (ft),${bandFt.toFixed(2)}`] : []),
      `Quoted subtotal USD,${estimate.quotedSubtotal.toFixed(2)}`,
      `Estimated material total USD,${estimate.grandTotal === null ? 'INCOMPLETE' : estimate.grandTotal.toFixed(2)}`,
      ...(precision ? [`Precision,${quote(`${precision} The (in) columns are exact to 0.0001 in.`)}`] : []),
    ])
    .join('\n');
}
