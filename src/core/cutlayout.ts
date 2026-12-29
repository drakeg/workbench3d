// Cutting layout: fits the parts of a cut list onto stock sheets and boards.
//
// Each piece of stock is a rectangle (a 4×8 sheet, or a board: its width × its length).
// Parts are placed with guillotine cuts, the way a table saw or panel saw works: every cut
// goes straight across the piece it is cutting, so the layout can actually be cut in order.
// The saw kerf is left between parts, and an optional trim margin around the edge (factory
// edges on plywood are rarely clean).
//
// L-shaped parts are cut from a full rectangular blank. The corner left over is offered to
// smaller parts, a kerf away from the L. The notch is always drawn at the blank's far corner:
// turning or flipping the part moves it to any other.
//
// Grain: a part's length runs along the stock's length unless the part may turn.

export interface StockSize {
  /** Across the grain (a sheet's 48", a board's width). */
  width: number;
  /** Along the grain (a sheet's 96", a board's length). */
  length: number;
}

export interface LayoutPart {
  name: string;
  /** Across the grain. */
  width: number;
  /** Along the grain. */
  length: number;
  qty: number;
  /** An L-shaped part: the rectangle missing from one corner. Omit for rectangular parts. */
  notch?: { width: number; length: number } | null;
  /** May the part turn 90° (no grain to respect: MDF, or the user said so)? */
  canRotate: boolean;
}

export interface Placement {
  name: string;
  /** Position on the stock: x across the width, y along the length, from the corner. */
  x: number;
  y: number;
  /** Size as placed (swapped when rotated). */
  width: number;
  length: number;
  rotated: boolean;
  /** The missing corner of an L-shaped part, on the stock. Smaller parts may be placed in it. */
  notch?: { x: number; y: number; width: number; length: number };
}

export interface StockPiece {
  placements: Placement[];
  /** Area of parts (without their notches) / area of the stock, 0..1. */
  used: number;
  /** What is left after the cuts, saw kerf already taken off. */
  leftovers: { width: number; length: number }[];
}

/** A piece already in the shop. It is taken as clean on every edge: no trim. */
export interface OffcutStock extends StockSize {
  id: string;
}

export interface OffcutPiece extends StockPiece {
  offcut: OffcutStock;
}

export interface LayoutResult {
  stock: StockSize;
  /** New stock to buy. */
  pieces: StockPiece[];
  /** Offcuts that get cut, only those that hold a part. */
  offcutPieces: OffcutPiece[];
  /** Parts too big for the stock, even turned. */
  tooBig: { name: string; width: number; length: number; reason: string }[];
}

export interface LayoutOptions {
  kerf: number;
  /** Kept clear along every edge of the stock. */
  margin: number;
  /** Pieces to fill before opening new stock. */
  offcuts?: readonly OffcutStock[];
}

interface Free {
  x: number;
  y: number;
  w: number;
  l: number;
}

// Limit fit tolerance to sub-nanoinch rounding; larger tolerances can place
// parts slightly outside purchased stock or trim clearances.
const EPS = 1e-9;
// Keep accidental or hostile imports from allocating unbounded placement arrays.
const MAX_PLACEMENTS = 10_000;

function positiveFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be a positive finite length`);
}


/** Explain why a part cannot be cut from the selected stock, including trim and grain. */
export function explainUnplacedPart(part: LayoutPart, stock: StockSize, opts: LayoutOptions): string {
  const reason = blankReason(part, stock, opts);
  return part.notch ? `${reason} (an L-shaped part needs its full rectangular blank)` : reason;
}

function blankReason(part: LayoutPart, stock: StockSize, opts: LayoutOptions): string {
  const usableW = stock.width - 2 * opts.margin;
  const usableL = stock.length - 2 * opts.margin;
  const fits = (w: number, l: number, width: number, length: number) =>
    w <= width + EPS && l <= length + EPS;
  const directFits = fits(part.width, part.length, usableW, usableL);
  const rotatedFits = fits(part.length, part.width, usableW, usableL);
  // A trim margin is the actionable blocker when the part would fit in its
  // allowed orientation on untrimmed stock, even if a forbidden rotation could
  // also make it fit within the trimmed area.
  const fitsRaw = fits(part.width, part.length, stock.width, stock.length)
    || (part.canRotate && fits(part.length, part.width, stock.width, stock.length));
  if (opts.margin > 0 && fitsRaw)
    return 'Part fits the stock only without the required trim margin';
  if (!part.canRotate && !directFits && rotatedFits)
    return 'Part would fit rotated 90°, but grain direction prevents rotation';
  if (!part.canRotate) {
    if (part.width > usableW + EPS && part.length > usableL + EPS)
      return 'Part exceeds both usable stock width and length';
    if (part.width > usableW + EPS) return 'Part exceeds usable stock width';
    if (part.length > usableL + EPS) return 'Part exceeds usable stock length';
  }
  return 'Part exceeds usable stock dimensions in every allowed orientation';
}

/** What a placed part really covers: its rectangle without the notch. */
export const placedArea = (p: Placement): number => p.width * p.length - (p.notch ? p.notch.width * p.notch.length : 0);

/** The outline of a placed part on the stock, as [x, y] corners. */
export function placementOutline(p: Placement): [number, number][] {
  const [x2, y2] = [p.x + p.width, p.y + p.length];
  if (!p.notch) return [[p.x, p.y], [x2, p.y], [x2, y2], [p.x, y2]];
  return [[p.x, p.y], [x2, p.y], [x2, p.notch.y], [p.notch.x, p.notch.y], [p.notch.x, y2], [p.x, y2]];
}

/** Lay `parts` out on as few pieces of `stock` as it can. */
export function layoutParts(parts: LayoutPart[], stock: StockSize, opts: LayoutOptions): LayoutResult {
  const { kerf, margin } = opts;
  positiveFinite(stock.width, 'Stock width');
  positiveFinite(stock.length, 'Stock length');
  if (!Number.isFinite(stock.width * stock.length)) throw new Error('Stock area exceeds supported range');
  if (!Number.isFinite(kerf) || kerf < 0) throw new Error('Saw kerf must be finite and non-negative');
  if (!Number.isFinite(margin) || margin < 0) throw new Error('Stock trim margin must be finite and non-negative');
  if (2 * margin >= stock.width || 2 * margin >= stock.length)
    throw new Error('Stock trim margin leaves no usable cutting area');
  let totalQuantity = 0;
  for (const part of parts) {
    positiveFinite(part.width, `Part "${part.name}" width`);
    positiveFinite(part.length, `Part "${part.name}" length`);
    if (!Number.isFinite(part.width * part.length)) throw new Error(`Part "${part.name}" area exceeds supported range`);
    if (!Number.isSafeInteger(part.qty) || part.qty < 0)
      throw new Error(`Part "${part.name}" quantity must be a non-negative integer`);
    if (part.notch) {
      positiveFinite(part.notch.width, `Part "${part.name}" notch width`);
      positiveFinite(part.notch.length, `Part "${part.name}" notch length`);
      if (part.notch.width >= part.width || part.notch.length >= part.length)
        throw new Error(`Part "${part.name}" notch must be smaller than the part`);
    }
    totalQuantity += part.qty;
    if (totalQuantity > MAX_PLACEMENTS) throw new Error(`Cutting plan exceeds ${MAX_PLACEMENTS} parts`);
  }
  const usableW = stock.width - 2 * margin;
  const usableL = stock.length - 2 * margin;
  const result: LayoutResult = { stock, pieces: [], offcutPieces: [], tooBig: [] };

  // One entry per copy, biggest first (big parts are the hard ones to fit later).
  const queue: LayoutPart[] = [];
  for (const p of parts) for (let i = 0; i < p.qty; i++) queue.push(p);
  queue.sort((a, b) => b.width * b.length - a.width * a.length || Math.max(b.width, b.length) - Math.max(a.width, a.length));

  type Open = { free: Free[]; piece: StockPiece; offcut?: OffcutStock };
  const blank = (free: Free, offcut?: OffcutStock): Open => ({ free: [free], piece: { placements: [], used: 0, leftovers: [] }, offcut });
  const offcuts: Open[] = (opts.offcuts ?? []).map((o) => {
    positiveFinite(o.width, 'Offcut width');
    positiveFinite(o.length, 'Offcut length');
    return blank({ x: 0, y: 0, w: o.width, l: o.length }, o);
  });
  const sheets: Open[] = [];
  const fits = (w: number, l: number, f: Free) => w <= f.w + EPS && l <= f.l + EPS;

  for (const p of queue) {
    const orients: [number, number, boolean][] = [[p.width, p.length, false]];
    if (p.canRotate && Math.abs(p.width - p.length) > EPS) orients.push([p.length, p.width, true]);

    // Best fit: the free rectangle that leaves the smallest short-side gap, on any open piece.
    type Best = { sh: Open; fi: number; w: number; l: number; rot: boolean; score: number; long: number };
    const bestIn = (open: Open[]): Best | null => {
      let best: Best | null = null;
      for (const sh of open) sh.free.forEach((f, fi) => {
        for (const [w, l, rot] of orients) {
          if (!fits(w, l, f)) continue;
          const short = Math.min(f.w - w, f.l - l);
          const long = Math.max(f.w - w, f.l - l);
          if (!best || short < best.score - EPS || (Math.abs(short - best.score) <= EPS && long < best.long)) {
            best = { sh, fi, w, l, rot, score: short, long };
          }
        }
      });
      return best;
    };
    let best = bestIn(offcuts) ?? bestIn(sheets);
    if (!best) {
      const fresh: Free = { x: margin, y: margin, w: usableW, l: usableL };
      const way = orients.find(([w, l]) => fits(w, l, fresh));
      if (!way) {
        result.tooBig.push({ name: p.name, width: p.width, length: p.length, reason: explainUnplacedPart(p, stock, opts) });
        continue;
      }
      const sh = blank(fresh);
      sheets.push(sh);
      best = { sh, fi: 0, w: way[0], l: way[1], rot: way[2], score: 0, long: 0 };
    }
    const b = best;
    const sh = b.sh;
    const f = sh.free[b.fi];
    const placed: Placement = { name: p.name, x: f.x, y: f.y, width: b.w, length: b.l, rotated: b.rot };
    if (p.notch) {
      const nw = b.rot ? p.notch.length : p.notch.width;
      const nl = b.rot ? p.notch.width : p.notch.length;
      placed.notch = { x: f.x + b.w - nw, y: f.y + b.l - nl, width: nw, length: nl };
    }
    sh.piece.placements.push(placed);

    // Guillotine split of what's left of f, leaving a kerf beside and above the part.
    // Cut across the shorter leftover first so the bigger offcut stays in one piece.
    const rightW = f.w - b.w - kerf;
    const topL = f.l - b.l - kerf;
    sh.free.splice(b.fi, 1);
    const splitAcrossWidth = f.w - b.w < f.l - b.l;
    const right: Free = { x: f.x + b.w + kerf, y: f.y, w: rightW, l: splitAcrossWidth ? b.l : f.l };
    const top: Free = { x: f.x, y: f.y + b.l + kerf, w: splitAcrossWidth ? f.w : b.w, l: topL };
    const spare: Free[] = [right, top];
    if (placed.notch) {
      const n = placed.notch;
      spare.push({ x: n.x + kerf, y: n.y + kerf, w: n.width - kerf, l: n.length - kerf });
    }
    for (const r of spare) if (r.w > EPS && r.l > EPS) sh.free.push(r);
  }

  const finish = (s: Open, size: StockSize): StockPiece => {
    s.piece.used = s.piece.placements.reduce((a, p) => a + placedArea(p), 0) / (size.width * size.length);
    s.piece.leftovers = s.free.map((f) => ({ width: f.w, length: f.l }));
    return s.piece;
  };
  result.pieces = sheets.map((s) => finish(s, stock));
  result.offcutPieces = offcuts.filter((s) => s.piece.placements.length).map((s) => ({ ...finish(s, s.offcut!), offcut: s.offcut! }));
  return result;
}

/** Standard dressed widths of dimensional lumber, for picking a board to cut a part from. */
export const BOARD_WIDTHS = [1.5, 2.5, 3.5, 5.5, 7.25, 9.25, 11.25];

/** The narrowest standard board a part `width` wide can be cut from (or the width itself if wider). */
export function boardWidthFor(width: number): number {
  return BOARD_WIDTHS.find((w) => w >= width - 1e-6) ?? Math.ceil(width * 4) / 4;
}
