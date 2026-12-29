/** Cutting-plan settings as stored between sessions. Lengths are inches. */
export interface StockChoice {
  kind: 'sheet' | 'board';
  width: number;
  length: number;
}

/** Wide parts glued up from strips of narrower boards. */
export interface GlueUp {
  enabled: boolean;
  /** Taken off each long edge of a strip before gluing. */
  jointing: number;
  /** Extra width and length on the glued panel, trimmed off afterwards. */
  oversize: number;
  /** Strips are never planned narrower than this. */
  minStrip: number;
}

export interface NestingSettings {
  kerf: number;
  margin: number;
  respectGrain: boolean;
  /** Per stock group key: kind and size the user chose. */
  stock: Record<string, StockChoice>;
  /** Fill pieces from the offcut rack before buying stock. */
  useOffcuts: boolean;
  /** Leftovers smaller than this aren't worth keeping. */
  minOffcut: { width: number; length: number };
  glue: GlueUp;
  /** Extra edge banding for trimming and mistakes, percent, and the roll it is sold in, feet. */
  bandWaste: number;
  bandRoll: number;
}

export const DEFAULT_KERF = 0.125;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const length = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min;

/** Read saved settings, replacing only the damaged values with their defaults. */
export function readNestingSettings(saved: unknown): NestingSettings {
  const s = isRecord(saved) ? saved : {};
  const stock: NestingSettings['stock'] = {};
  if (isRecord(s.stock)) {
    for (const [key, v] of Object.entries(s.stock)) {
      if (isRecord(v) && (v.kind === 'sheet' || v.kind === 'board') && length(v.width, 1e-6) && length(v.length, 1e-6))
        stock[key] = { kind: v.kind, width: v.width, length: v.length };
    }
  }
  const min = isRecord(s.minOffcut) ? s.minOffcut : {};
  const glue = isRecord(s.glue) ? s.glue : {};
  const upTo = (v: unknown, low: number, high: number, fallback: number) => (length(v, low) && v <= high ? v : fallback);
  return {
    useOffcuts: typeof s.useOffcuts === 'boolean' ? s.useOffcuts : true,
    minOffcut: { width: upTo(min.width, 0, 1000, 3), length: upTo(min.length, 0, 1000, 12) },
    glue: {
      enabled: glue.enabled === true,
      jointing: upTo(glue.jointing, 0, 1, 1 / 16),
      oversize: upTo(glue.oversize, 0, 12, 0.5),
      minStrip: upTo(glue.minStrip, 0, 48, 1.5),
    },
    bandWaste: upTo(s.bandWaste, 0, 100, 10),
    bandRoll: upTo(s.bandRoll, 1, 5000, 25),
    kerf: length(s.kerf, 0) ? s.kerf : DEFAULT_KERF,
    margin: length(s.margin, 0) ? s.margin : 0,
    respectGrain: typeof s.respectGrain === 'boolean' ? s.respectGrain : true,
    stock,
  };
}
