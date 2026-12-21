import { Box3, Vector3 } from 'three';
import { Group, WorkbenchDocument } from './document';
import { Mesh } from './mesh';

/**
 * WB-006: RV interior planning — starter floor plans and reusable appliance/furniture blocks.
 *
 * Every block is an editable box group that is an instance of a component, so copies of the same
 * block (two dinette benches, say) edit together and count together in the cut list.
 * Sizes are read back from geometry (never from stored attributes), so a block that the user
 * pushes or pulls by hand still reports its real size. Dimensions are nominal planning defaults
 * for layout studies, not manufacturer specifications: always check the actual appliance.
 * All lengths are inches; X runs along the coach length, Y across its width, Z up.
 */

export type RvBlockKind =
  | 'refrigerator'
  | 'range'
  | 'sink-base'
  | 'counter'
  | 'dinette-bench'
  | 'dinette-table'
  | 'sofa'
  | 'queen-bed'
  | 'bunk'
  | 'shower'
  | 'toilet'
  | 'wardrobe'
  | 'water-heater';

export interface RvSize {
  width: number; // X
  depth: number; // Y
  height: number; // Z
}

export interface RvBlockDef extends RvSize {
  label: string;
  color: string;
}

export const RV_BLOCKS: Readonly<Record<RvBlockKind, RvBlockDef>> = {
  refrigerator: { label: 'Refrigerator', width: 24, depth: 24, height: 60, color: '#c9ced6' },
  range: { label: 'Range / cooktop', width: 22, depth: 20, height: 36, color: '#8a8f98' },
  'sink-base': { label: 'Sink base', width: 24, depth: 22, height: 36, color: '#d9bd8c' },
  counter: { label: 'Counter run', width: 36, depth: 22, height: 36, color: '#d9bd8c' },
  'dinette-bench': { label: 'Dinette bench', width: 20, depth: 40, height: 18, color: '#b88f6a' },
  'dinette-table': { label: 'Dinette table', width: 24, depth: 36, height: 28, color: '#a0785a' },
  sofa: { label: 'Sofa', width: 68, depth: 30, height: 32, color: '#7d8fa3' },
  'queen-bed': { label: 'Queen bed (RV short)', width: 60, depth: 74, height: 22, color: '#e6e1d6' },
  bunk: { label: 'Bunk', width: 28, depth: 75, height: 18, color: '#e6e1d6' },
  shower: { label: 'Shower', width: 32, depth: 24, height: 76, color: '#bfe0e8' },
  toilet: { label: 'Toilet clearance', width: 18, depth: 26, height: 30, color: '#f2f2f2' },
  wardrobe: { label: 'Wardrobe', width: 24, depth: 22, height: 72, color: '#c4a57a' },
  'water-heater': { label: 'Water heater', width: 16, depth: 16, height: 18, color: '#9aa3ad' },
};

export const RV_BLOCK_KINDS = Object.keys(RV_BLOCKS) as RvBlockKind[];

export interface RvPlacement {
  kind: RvBlockKind;
  /** Corner nearest the origin, on the floor. */
  at: [number, number];
  name?: string;
  size?: Partial<RvSize>;
}

export interface RvTemplate {
  id: string;
  name: string;
  /** Interior footprint: length (X) × width (Y). */
  length: number;
  width: number;
  floorThickness: number;
  blocks: RvPlacement[];
}

export const RV_TEMPLATES: readonly RvTemplate[] = [
  {
    id: 'van-19',
    name: 'Class B van — 19 ft',
    length: 144,
    width: 68,
    floorThickness: 0.75,
    blocks: [
      { kind: 'refrigerator', at: [0, 44], size: { height: 34 } },
      { kind: 'counter', at: [24, 46], name: 'Galley counter' },
      { kind: 'sink-base', at: [60, 46] },
      { kind: 'water-heater', at: [84, 52] },
      { kind: 'queen-bed', at: [84, 0], name: 'Rear bed', size: { width: 60, depth: 68 } },
    ],
  },
  {
    id: 'trailer-24',
    name: 'Travel trailer — 24 ft',
    length: 264,
    width: 90,
    floorThickness: 0.75,
    blocks: [
      { kind: 'queen-bed', at: [0, 8], name: 'Front bed' },
      { kind: 'wardrobe', at: [0, 68] },
      { kind: 'dinette-bench', at: [90, 0], name: 'Dinette bench (front)' },
      { kind: 'dinette-table', at: [110, 2] },
      { kind: 'dinette-bench', at: [134, 0], name: 'Dinette bench (rear)' },
      { kind: 'refrigerator', at: [90, 66] },
      { kind: 'range', at: [114, 68] },
      { kind: 'sink-base', at: [136, 68] },
      { kind: 'sofa', at: [170, 0] },
      { kind: 'shower', at: [232, 66] },
      { kind: 'toilet', at: [212, 64] },
    ],
  },
  {
    id: 'fifth-wheel-32',
    name: 'Fifth wheel — 32 ft (main floor)',
    length: 372,
    width: 94,
    floorThickness: 0.75,
    blocks: [
      { kind: 'sofa', at: [0, 0] },
      { kind: 'dinette-bench', at: [80, 0], name: 'Dinette bench (front)' },
      { kind: 'dinette-table', at: [100, 2] },
      { kind: 'dinette-bench', at: [124, 0], name: 'Dinette bench (rear)' },
      { kind: 'refrigerator', at: [0, 70] },
      { kind: 'counter', at: [24, 72], name: 'Galley counter' },
      { kind: 'range', at: [60, 72] },
      { kind: 'sink-base', at: [82, 72] },
      { kind: 'bunk', at: [180, 0], name: 'Lower bunk' },
      { kind: 'bunk', at: [212, 0], name: 'Upper bunk' },
      { kind: 'wardrobe', at: [250, 72] },
      { kind: 'shower', at: [340, 70] },
      { kind: 'toilet', at: [318, 68] },
    ],
  },
];

export function rvTemplate(id: string): RvTemplate | undefined {
  return RV_TEMPLATES.find((t) => t.id === id);
}

/** Attribute marking a group as an RV block; the value is its kind. */
export const RV_KIND_ATTR = 'rvBlock';

export function rvBlockKind(g: Group): RvBlockKind | 'floor' | null {
  const k = g.attributes?.[RV_KIND_ATTR];
  return typeof k === 'string' && (k === 'floor' || k in RV_BLOCKS) ? (k as RvBlockKind | 'floor') : null;
}

/** Real size of a block, measured from its own geometry (so manual edits are reflected). */
export function rvBlockSize(g: Group): RvSize {
  const box = new Box3();
  for (const v of g.mesh.verts.values()) box.expandByPoint(v);
  if (box.isEmpty()) return { width: 0, depth: 0, height: 0 };
  const s = box.getSize(new Vector3());
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  return { width: r(s.x), depth: r(s.y), height: r(s.z) };
}

function validSize(s: RvSize): boolean {
  return [s.width, s.depth, s.height].every((n) => Number.isFinite(n) && n > 0);
}

function boxMesh(size: RvSize, color: string): Mesh {
  const mesh = new Mesh();
  const face = mesh.addPolygon([
    new Vector3(0, 0, 0),
    new Vector3(size.width, 0, 0),
    new Vector3(size.width, size.depth, 0),
    new Vector3(0, size.depth, 0),
  ]);
  if (!face) throw new Error('Invalid RV block footprint');
  mesh.pushPull(face.id, -size.height);
  for (const f of mesh.faces.values()) f.color = color;
  return mesh;
}

const sameSize = (a: RvSize, b: RvSize) =>
  Math.abs(a.width - b.width) < 1e-6 && Math.abs(a.depth - b.depth) < 1e-6 && Math.abs(a.height - b.height) < 1e-6;

/** An existing instance of the same kind and size, whose component a new block can reuse. */
function findReusable(doc: WorkbenchDocument, kind: RvBlockKind, size: RvSize): Group | undefined {
  for (const g of doc.root.walk()) {
    if (g.componentId != null && rvBlockKind(g) === kind && sameSize(rvBlockSize(g), size)) return g;
  }
  return undefined;
}

/**
 * Insert one RV block. Blocks of the same kind and size reuse one component, so they edit and
 * count together. Caller wraps this in doc.transact(...) for one undoable action.
 */
export function insertRvBlock(
  doc: WorkbenchDocument,
  kind: RvBlockKind,
  opts: { parent?: Group; at?: [number, number, number]; size?: Partial<RvSize>; name?: string } = {},
): Group {
  const def = RV_BLOCKS[kind];
  if (!def) throw new Error(`Unknown RV block: ${kind}`);
  const size: RvSize = { width: def.width, depth: def.depth, height: def.height, ...opts.size };
  if (!validSize(size)) throw new Error(`Invalid size for ${def.label}`);
  const g = doc.newGroup(opts.name ?? def.label);
  const reuse = findReusable(doc, kind, size);
  if (reuse) {
    g.mesh = Mesh.fromJSON(reuse.mesh.toJSON());
    g.componentId = reuse.componentId;
  } else {
    g.mesh = boxMesh(size, def.color);
  }
  g.attributes = { [RV_KIND_ATTR]: kind, layout: true };
  g.matrix.makeTranslation(...(opts.at ?? [0, 0, 0]));
  (opts.parent ?? doc.root).add(g);
  if (!reuse) {
    const comp = doc.groupToComponent(g);
    comp.name = `${def.label} ${fmt(size.width)}×${fmt(size.depth)}×${fmt(size.height)}`;
  }
  return g;
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/**
 * Change a block's size. Every instance of its component follows (they share the definition).
 * Use doc.makeUnique first to resize just one copy. Returns false for invalid input.
 * Caller wraps this in doc.transact(...).
 */
export function resizeRvBlock(doc: WorkbenchDocument, g: Group, size: Partial<RvSize>): boolean {
  const kind = rvBlockKind(g);
  if (!kind) return false;
  const next = { ...rvBlockSize(g), ...size };
  if (!validSize(next)) return false;
  const color = kind === 'floor' ? FLOOR_COLOR : RV_BLOCKS[kind].color;
  g.mesh = boxMesh(next, color);
  doc.syncComponent(g);
  if (kind !== 'floor' && g.componentId != null) {
    const comp = doc.component(g.componentId);
    if (comp) comp.name = `${RV_BLOCKS[kind].label} ${fmt(next.width)}×${fmt(next.depth)}×${fmt(next.height)}`;
  }
  return true;
}

const FLOOR_COLOR = '#e8e4dc';

/**
 * Insert a starter floor plan: a floor slab sized to the interior footprint (its top at Z = 0)
 * and the template's blocks standing on it, all inside one group.
 * Caller wraps this in doc.transact(...).
 */
export function insertRvFloorPlan(
  doc: WorkbenchDocument,
  templateId: string,
  opts: { parent?: Group; origin?: [number, number, number]; length?: number; width?: number } = {},
): Group {
  const t = rvTemplate(templateId);
  if (!t) throw new Error(`Unknown RV template: ${templateId}`);
  const length = opts.length ?? t.length;
  const width = opts.width ?? t.width;
  if (!validSize({ width: length, depth: width, height: t.floorThickness })) throw new Error('Invalid RV footprint');
  const plan = doc.newGroup(`${t.name} — ${fmt(length)} × ${fmt(width)} in interior`);
  plan.matrix.makeTranslation(...(opts.origin ?? [0, 0, 0]));
  plan.attributes = { rvTemplate: t.id };
  (opts.parent ?? doc.root).add(plan);

  const floor = doc.newGroup('Interior footprint');
  floor.mesh = boxMesh({ width: length, depth: width, height: t.floorThickness }, FLOOR_COLOR);
  floor.matrix.makeTranslation(0, 0, -t.floorThickness);
  floor.attributes = { [RV_KIND_ATTR]: 'floor', layout: true };
  plan.add(floor);

  for (const b of t.blocks) {
    const def = RV_BLOCKS[b.kind];
    const size = { width: def.width, depth: def.depth, height: def.height, ...b.size };
    // keep every block inside a (possibly shrunk) footprint
    const x = Math.max(0, Math.min(b.at[0], length - size.width));
    const y = Math.max(0, Math.min(b.at[1], width - size.depth));
    insertRvBlock(doc, b.kind, { parent: plan, at: [x, y, 0], size, name: b.name });
  }
  return plan;
}
