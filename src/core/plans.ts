// Drawing sheets, section styles and assembly steps, saved with the model in the root group's
// `attributes.plans`. Attributes are free-form data that every version of the app (and the Mac app) keeps, so
// a model with plans still opens in one that can't draw them.
import { Vector3 } from 'three';
import type { V3, WorkbenchDocument } from './document';
import { boundsOf, collectSolids } from './hiddenLine';

export const PLANS_VERSION = 1;

/** Width × height in inches, portrait. */
export const PAPERS = {
  letter: { name: 'Letter (ANSI A)', size: [8.5, 11] },
  legal: { name: 'Legal', size: [8.5, 14] },
  tabloid: { name: 'Tabloid (ANSI B)', size: [11, 17] },
  ansiC: { name: 'ANSI C', size: [17, 22] },
  ansiD: { name: 'ANSI D', size: [22, 34] },
  archA: { name: 'ARCH A', size: [9, 12] },
  archB: { name: 'ARCH B', size: [12, 18] },
  archC: { name: 'ARCH C', size: [18, 24] },
  archD: { name: 'ARCH D', size: [24, 36] },
  a4: { name: 'A4', size: [210 / 25.4, 297 / 25.4] },
  a3: { name: 'A3', size: [297 / 25.4, 420 / 25.4] },
  a2: { name: 'A2', size: [420 / 25.4, 594 / 25.4] },
  a1: { name: 'A1', size: [594 / 25.4, 841 / 25.4] },
} as const satisfies Record<string, { name: string; size: readonly [number, number] }>;
export type PaperId = keyof typeof PAPERS;

export const VIEW_NAMES = { front: 'Front', right: 'Right', left: 'Left', back: 'Back', top: 'Top', bottom: 'Bottom', iso: 'Isometric', section: 'Section' } as const;
export type ViewDir = keyof typeof VIEW_NAMES;
export type HiddenLines = 'hide' | 'dash' | 'show';

export interface SheetView {
  id: number;
  dir: ViewDir;
  /** Model inches per paper inch: 8 is 1:8. */
  scale: number;
  /** Where the anchor sits on the paper, in inches from the top left corner. */
  at: [number, number];
  /** A fixed point of the model: it stays at `at` however the model grows or is cut. */
  anchor: V3;
  /** The section plane this view is cut by. */
  section: number | null;
  hidden: HiddenLines;
  dims: boolean;
  ids: boolean;
  /** Draw only this group; null for the whole model. */
  group: number | null;
}
export interface Sheet { id: number; name: string; paper: PaperId; landscape: boolean; views: SheetView[]; note: string }

export const HATCHES = { diagonal: 'Diagonal', cross: 'Crossed', wide: 'Wide diagonal', none: 'No hatch' } as const;
export interface SectionStyle {
  hatch: keyof typeof HATCHES;
  /** Fill under the hatch: none, the part's own colour, or #rrggbb. */
  fill: string;
  /** Hatch and outline colour, #rrggbb. */
  color: string;
  /** Outline width on paper, in points. */
  weight: number;
  /** Where cut parts overlap, the higher number is drawn and the lower one stops at its edge. */
  priority: number;
}
export const DEFAULT_STYLE: SectionStyle = { hatch: 'diagonal', fill: 'none', color: '#1f2b3d', weight: 1.2, priority: 0 };

/** A part as it was when its step was written. */
export interface StepPart { id: number; sig: string }
export interface AssemblyStep { id: number; title: string; note: string; parts: StepPart[] }
export interface AssemblyPlan { group: number; steps: AssemblyStep[] }

export interface Plans {
  version: number;
  nextId: number;
  sheets: Sheet[];
  /** Section style by tag; '' is for everything else. */
  styles: Record<string, SectionStyle>;
  assemblies: AssemblyPlan[];
}

const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const id = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const nums = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(num);
const list = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, max).filter(rec) : []);
const HEX = /^#[0-9a-f]{6}$/i;

export function readStyle(v: unknown, base: SectionStyle = DEFAULT_STYLE): SectionStyle {
  if (!rec(v)) return { ...base };
  return {
    hatch: typeof v.hatch === 'string' && Object.hasOwn(HATCHES, v.hatch) ? (v.hatch as SectionStyle['hatch']) : base.hatch,
    fill: v.fill === 'none' || v.fill === 'part' || (typeof v.fill === 'string' && HEX.test(v.fill)) ? (v.fill as string) : base.fill,
    color: typeof v.color === 'string' && HEX.test(v.color) ? v.color : base.color,
    weight: num(v.weight) ? Math.min(6, Math.max(0.1, v.weight)) : base.weight,
    priority: num(v.priority) ? Math.round(Math.min(99, Math.max(-99, v.priority))) : base.priority,
  };
}

/** The plans saved in a model. Damaged entries are dropped; plans from a newer version are refused, not rewritten. */
export function readPlans(doc: WorkbenchDocument): Plans {
  const v = doc.root.attributes.plans;
  const out: Plans = { version: PLANS_VERSION, nextId: 1, sheets: [], styles: {}, assemblies: [] };
  if (!rec(v)) return out;
  if (num(v.version) && v.version > PLANS_VERSION) throw new Error('The drawing sheets in this model were made by a newer version of Workbench3D. Update the app to open them; they are kept as they are.');
  for (const s of list(v.sheets, 200)) {
    if (!id(s.id)) continue;
    const views: SheetView[] = [];
    for (const w of list(s.views, 50)) {
      if (!id(w.id) || typeof w.dir !== 'string' || !Object.hasOwn(VIEW_NAMES, w.dir) || !num(w.scale) || w.scale <= 0 || !nums(w.at, 2) || !nums(w.anchor, 3)) continue;
      views.push({
        id: w.id, dir: w.dir as ViewDir, scale: w.scale, at: [w.at[0], w.at[1]], anchor: [w.anchor[0], w.anchor[1], w.anchor[2]],
        section: id(w.section) ? w.section : null, hidden: w.hidden === 'dash' || w.hidden === 'show' ? w.hidden : 'hide',
        dims: w.dims !== false, ids: w.ids === true, group: id(w.group) ? w.group : null,
      });
    }
    out.sheets.push({ id: s.id, name: str(s.name) || 'Sheet', paper: typeof s.paper === 'string' && Object.hasOwn(PAPERS, s.paper) ? (s.paper as PaperId) : 'letter', landscape: s.landscape !== false, views, note: str(s.note, 1000) });
  }
  if (rec(v.styles)) out.styles = Object.fromEntries(Object.entries(v.styles).slice(0, 500).map(([k, s]) => [k, readStyle(s)]));
  for (const a of list(v.assemblies, 200)) {
    if (!id(a.group)) continue;
    const steps = list(a.steps, 500).filter((s) => id(s.id)).map((s) => ({
      id: s.id as number, title: str(s.title), note: str(s.note, 2000),
      parts: list(s.parts, 5000).filter((p) => id(p.id)).map((p) => ({ id: p.id as number, sig: str(p.sig, 16) })),
    }));
    out.assemblies.push({ group: a.group, steps });
  }
  // ids are never used twice, even if the saved counter is wrong
  const used = [...out.sheets.flatMap((s) => [s.id, ...s.views.map((w) => w.id)]), ...out.assemblies.flatMap((a) => a.steps.map((s) => s.id))];
  out.nextId = used.reduce((m, n) => Math.max(m, n + 1), id(v.nextId) ? Math.max(1, v.nextId) : 1);
  return out;
}

/** Change the plans. Call inside a transaction, so it is one undo step. */
export function editPlans<T>(doc: WorkbenchDocument, fn: (p: Plans) => T): T {
  const p = readPlans(doc);
  const result = fn(p);
  doc.root.attributes = { ...doc.root.attributes, plans: p };
  return result;
}

export const styleFor = (p: Plans, tag: string): SectionStyle => (tag && Object.hasOwn(p.styles, tag) ? p.styles[tag] : p.styles[''] ?? DEFAULT_STYLE);

export function paperSize(s: Pick<Sheet, 'paper' | 'landscape'>): [number, number] {
  const [w, h] = PAPERS[s.paper].size;
  return s.landscape ? [h, w] : [w, h];
}

export const SCALES = [0.25, 0.5, 1, 2, 4, 5, 8, 10, 12, 16, 20, 24, 32, 48, 50, 64, 96, 100, 128, 192, 200];
export const scaleText = (n: number) => (n >= 1 ? `1:${+n.toFixed(4)}` : `${+(1 / n).toFixed(4)}:1`);

export const MARGIN = 0.4;
/** Space kept along the bottom for the title block. */
export const TITLE_HEIGHT = 0.95;

/** A sheet with front, top, right and isometric views, lined up and at the largest usual scale that fits. */
export function standardSheet(doc: WorkbenchDocument, p: Plans, paper: PaperId, landscape = true, name = `Sheet ${p.sheets.length + 1}`): Sheet {
  const box = boundsOf(collectSolids(doc.root, { isTagVisible: (t) => doc.isTagVisible(t) }));
  if (box.isEmpty()) throw new Error('There is nothing visible to draw');
  const d = box.getSize(new Vector3());
  const c = box.getCenter(new Vector3()).toArray();
  const [W, H] = paperSize({ paper, landscape });
  // under each view: its width and its name; beside it: its height
  const [below, beside, above] = [0.62, 0.4, 0.15];
  const [w, h] = [W - 2 * MARGIN - 2 * beside - 0.6, H - 2 * MARGIN - TITLE_HEIGHT - 2 * (below + above)];
  // the isometric view is about this wide and high
  const iso = [(d.x + d.y) * Math.SQRT1_2, (d.x + d.y) * 0.41 + d.z * 0.82];
  const [cw, ch] = [Math.max(d.y, iso[0]), Math.max(d.y, iso[1])];
  const need = Math.max((d.x + cw) / w, (d.z + ch) / h, 1e-6);
  const scale = SCALES.find((s) => s >= need) ?? Math.ceil(need);
  const [sx, sy] = [(w - (d.x + cw) / scale) / 3, (h - (d.z + ch) / scale) / 2]; // what is left over
  const left = MARGIN + 0.2 + sx + d.x / scale / 2;
  const right = left + d.x / scale / 2 + beside + 0.2 + sx + cw / scale / 2;
  const top = MARGIN + above + sy / 2 + ch / scale / 2;
  const front = top + ch / scale / 2 + below + above + sy / 2 + d.z / scale / 2;
  const view = (dir: ViewDir, x: number, y: number): SheetView => ({ id: p.nextId++, dir, scale, at: [x, y], anchor: [...c] as V3, section: null, hidden: 'hide', dims: dir !== 'iso', ids: dir === 'iso', group: null });
  return { id: p.nextId++, name, paper, landscape, note: '', views: [view('top', left, top), view('iso', right, top), view('front', left, front), view('right', right, front)] };
}

/** One more view. A section view is anchored on the plane's own origin. */
export function newView(doc: WorkbenchDocument, p: Plans, sheet: Sheet, dir: ViewDir, section: number | null = null): SheetView {
  const plane = section == null ? undefined : doc.sections.find((s) => s.id === section);
  if (dir === 'section' && !plane) throw new Error('Place a section plane in the model first (Section tool), then add its view');
  const box = boundsOf(collectSolids(doc.root, { isTagVisible: (t) => doc.isTagVisible(t) }));
  if (box.isEmpty()) throw new Error('There is nothing visible to draw');
  const [W, H] = paperSize(sheet);
  const size = box.getSize(new Vector3());
  const scale = sheet.views[0]?.scale ?? SCALES.find((s) => s >= Math.max(size.x, size.y, size.z) / (Math.min(W, H) / 2)) ?? 96;
  const anchor = plane ? ([...plane.point] as V3) : (box.getCenter(new Vector3()).toArray() as V3);
  return { id: p.nextId++, dir, scale, at: [W / 2, (H - TITLE_HEIGHT) / 2], anchor, section, hidden: 'hide', dims: dir !== 'iso', ids: false, group: null };
}
