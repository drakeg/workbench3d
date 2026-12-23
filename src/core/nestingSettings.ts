/** Cutting-plan settings as stored between sessions. Lengths are inches. */
export interface StockChoice {
  kind: 'sheet' | 'board';
  width: number;
  length: number;
}

export interface NestingSettings {
  kerf: number;
  margin: number;
  respectGrain: boolean;
  /** Per stock group key: kind and size the user chose. */
  stock: Record<string, StockChoice>;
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
  return {
    kerf: length(s.kerf, 0) ? s.kerf : DEFAULT_KERF,
    margin: length(s.margin, 0) ? s.margin : 0,
    respectGrain: typeof s.respectGrain === 'boolean' ? s.respectGrain : true,
    stock,
  };
}
