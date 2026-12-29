// The offcut rack: pieces left over from earlier cuts, used before new stock is bought, and what
// that saves. Also the allowances for gluing up wide panels and for edge banding.
import { type LayoutOptions, type LayoutPart, type LayoutResult, type OffcutStock, type StockSize, layoutParts } from './cutlayout';
import type { GlueUp } from './nestingSettings';

export interface Offcut {
  id: string;
  material: string;
  thickness: number;
  /** Across the grain. */
  width: number;
  /** Along the grain. */
  length: number;
  qty: number;
}

const MAX_OFFCUTS = 500;
const MAX_QTY = 999;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const size = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10_000;
const key64 = (n: number) => Math.round(n * 64);
const sameMaterial = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Read a saved rack, dropping damaged entries. */
export function readOffcuts(saved: unknown): Offcut[] {
  const list = isRecord(saved) && Array.isArray(saved.offcuts) ? saved.offcuts : [];
  const out: Offcut[] = [];
  for (const o of list) {
    if (out.length >= MAX_OFFCUTS) break;
    if (!isRecord(o) || typeof o.material !== 'string' || !size(o.thickness) || !size(o.width) || !size(o.length)) continue;
    if (typeof o.qty !== 'number' || !Number.isInteger(o.qty) || o.qty < 1) continue;
    out.push({ id: String(out.length + 1), material: o.material.slice(0, 80), thickness: o.thickness, width: o.width, length: o.length, qty: Math.min(MAX_QTY, o.qty) });
  }
  return out;
}

export const writeOffcuts = (offcuts: readonly Offcut[]) => ({ version: 1, offcuts: offcuts.map(({ id: _id, ...o }) => o) });

/** Add pieces to the rack; the same size of the same material goes on one line. */
export function addOffcut(offcuts: readonly Offcut[], piece: Omit<Offcut, 'id'>): Offcut[] {
  if (!size(piece.thickness) || !size(piece.width) || !size(piece.length) || !Number.isInteger(piece.qty) || piece.qty < 1) throw new Error('An offcut needs a thickness, width, length and quantity above 0.');
  const twin = offcuts.find((o) => sameMaterial(o.material, piece.material) && key64(o.thickness) === key64(piece.thickness) && key64(o.width) === key64(piece.width) && key64(o.length) === key64(piece.length));
  // keep the smaller of two sizes that read the same, so the rack never promises wood it hasn't got
  if (twin) return offcuts.map((o) => (o === twin ? { ...o, qty: Math.min(MAX_QTY, o.qty + piece.qty), width: Math.min(o.width, piece.width), length: Math.min(o.length, piece.length) } : o));
  if (offcuts.length >= MAX_OFFCUTS) throw new Error(`The rack holds ${MAX_OFFCUTS} different offcuts at most.`);
  const id = String(Math.max(0, ...offcuts.map((o) => Number(o.id) || 0)) + 1);
  return [...offcuts, { ...piece, material: piece.material.trim().slice(0, 80), qty: Math.min(MAX_QTY, piece.qty), id }];
}

/** The pieces that suit one material and thickness, smallest first. */
export function offcutsFor(offcuts: readonly Offcut[], material: string, thickness: number): OffcutStock[] {
  return offcuts
    .filter((o) => sameMaterial(o.material, material) && key64(o.thickness) === key64(thickness))
    .sort((a, b) => a.width * a.length - b.width * b.length)
    .flatMap((o) => Array.from({ length: o.qty }, () => ({ id: o.id, width: o.width, length: o.length })));
}

export interface OffcutPlan {
  layout: LayoutResult;
  /** New stock needed if there were no offcuts. */
  withoutOffcuts: { pieces: number; unplaced: number };
}

/** Lay parts out on offcuts first. Keeps the plain layout if offcuts would mean buying more. */
export function planWithOffcuts(parts: LayoutPart[], stock: StockSize, opts: LayoutOptions, offcuts: readonly OffcutStock[]): OffcutPlan {
  const plain = layoutParts(parts, stock, opts);
  const withoutOffcuts = { pieces: plain.pieces.length, unplaced: plain.tooBig.length };
  if (!offcuts.length) return { layout: plain, withoutOffcuts };
  const reuse = layoutParts(parts, stock, { ...opts, offcuts });
  const better = reuse.tooBig.length < plain.tooBig.length || (reuse.tooBig.length === plain.tooBig.length && reuse.pieces.length <= plain.pieces.length);
  return { layout: better ? reuse : plain, withoutOffcuts };
}

/** The rack after cutting: used offcuts gone, leftovers big enough to keep added. */
export function rackAfterCut(
  offcuts: readonly Offcut[],
  cuts: readonly { material: string; thickness: number; layout: LayoutResult }[],
  min: { width: number; length: number },
): Offcut[] {
  let rack = offcuts.map((o) => ({ ...o }));
  for (const c of cuts) for (const p of c.layout.offcutPieces) {
    const o = rack.find((x) => x.id === p.offcut.id);
    if (o) o.qty--;
  }
  rack = rack.filter((o) => o.qty > 0);
  for (const c of cuts) for (const l of keptLeftovers(c.layout, min)) rack = addOffcut(rack, { material: c.material, thickness: c.thickness, ...l, qty: 1 });
  return rack;
}

/** Leftovers worth keeping, from new stock and from cut offcuts. Narrow boards count at their full width. */
export const keptLeftovers = (layout: LayoutResult, min: { width: number; length: number }): StockSize[] =>
  [...layout.offcutPieces, ...layout.pieces].flatMap((p) => p.leftovers).filter((l) => l.width >= Math.min(min.width, layout.stock.width) - 1e-9 && l.length >= min.length - 1e-9);

// ---------- glue-ups ----------

export interface Strips {
  count: number;
  /** Size to rip and cut each strip, allowances included. */
  width: number;
  length: number;
}

/**
 * How to glue a part wider than `boardWidth` from equal strips. Null when one board is wide enough
 * or no strip between the minimum and the board's width works.
 */
export function glueStrips(part: { width: number; length: number }, boardWidth: number, glue: GlueUp): Strips | null {
  if (!glue.enabled || part.width <= boardWidth + 1e-9) return null;
  const usable = boardWidth - 2 * glue.jointing;
  if (usable <= 0) return null;
  const panel = part.width + glue.oversize;
  const count = Math.ceil(panel / usable - 1e-9);
  const width = panel / count + 2 * glue.jointing;
  return width < glue.minStrip - 1e-9 || count > 200 ? null : { count, width, length: part.length + glue.oversize };
}

// ---------- edge banding ----------

export interface BandLine {
  material: string;
  /** Width of the edge to cover. */
  thickness: number;
  /** Measured edges, feet. */
  net: number;
  /** With the allowance. */
  buy: number;
  rolls: number;
}

export function bandingPlan(rows: readonly { material: string; t: number; qty: number; band?: number }[], wastePercent: number, rollFeet: number): BandLine[] {
  const lines = new Map<string, BandLine>();
  for (const r of rows) {
    if (!r.band) continue;
    const key = `${r.material}|${key64(r.t)}`;
    const line = lines.get(key) ?? { material: r.material, thickness: r.t, net: 0, buy: 0, rolls: 0 };
    line.net += (r.band * r.qty) / 12;
    lines.set(key, line);
  }
  for (const l of lines.values()) {
    l.buy = l.net * (1 + wastePercent / 100);
    l.rolls = Math.ceil(l.buy / rollFeet - 1e-9);
  }
  return [...lines.values()];
}
