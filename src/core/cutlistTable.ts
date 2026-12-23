import type { Notch } from './notch';
import type { UnitSettings } from './units';

/** One line of a cut list. Lengths are internal inches. */
export interface CutListRow {
  qty: number;
  name: string;
  material: string;
  t: number;
  w: number;
  l: number;
  /** Inches of edge banding per piece. */
  band?: number;
  /** The corner missing from an L-shaped part. */
  notch?: Notch | null;
}

/** The text of one line, the same on screen, in the PDF and in the CSV. */
export interface CutListCells {
  qty: string;
  name: string;
  material: string;
  t: string;
  w: string;
  l: string;
  boardFeet: string;
  band: string;
  /** Empty for rectangular parts. */
  notch: string;
}

/** Board feet of the rectangular blanks a line is cut from. */
export const rowBoardFeet = (r: CutListRow): number => (r.t * r.w * r.l * r.qty) / 144;

export function cutListCells(r: CutListRow, fmt: (inches: number) => string): CutListCells {
  return {
    qty: String(r.qty),
    name: r.name,
    material: r.material,
    t: fmt(r.t),
    w: fmt(r.w),
    l: fmt(r.l),
    boardFeet: rowBoardFeet(r).toFixed(2),
    band: r.band ? fmt(r.band) : '',
    notch: r.notch ? `${fmt(r.notch.width)} × ${fmt(r.notch.length)}` : '',
  };
}

/** How exact the displayed sizes are. */
export function precisionNote(units: UnitSettings): string {
  if (units.system === 'metric') {
    const step = units.mmDecimals ? `0.${'0'.repeat(units.mmDecimals - 1)}1` : '1';
    return `Sizes are rounded to the nearest ${step} mm.`;
  }
  return `Sizes are shown to the nearest 1/${units.fraction}"; ~ marks a rounded size.`;
}
