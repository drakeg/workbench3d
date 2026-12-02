// Cabinet Builder: a frameless (European-style) cabinet from a few numbers.
//
// Type the overall width, depth and height, the sheet thickness and how many shelves and doors,
// and get a carcass of named parts with cut-list materials. Identical parts are copies of one
// component (both sides, the shelves, the doors), so the cut list counts them together and
// editing one edits all. The recipe is kept on the cabinet's group, so "Edit Cabinet…" rebuilds
// it in place with new numbers.
//
// Layout (inches, Z up): x across the width, y from the front (0) to the back (depth), the
// carcass sitting on a recessed toe-kick plinth for base and tall cabinets. Doors hang in front
// of the carcass (negative y) with full overlay.
import { Vector3 } from 'three';
import { Group, WorkbenchDocument } from './document';
import { Mesh } from './mesh';

export type CabinetType = 'base' | 'wall' | 'tall';

export interface CabinetRecipe {
  type: CabinetType;
  /** Overall outside sizes of the carcass (doors not included in depth). */
  width: number;
  depth: number;
  /** Overall height, including the toe kick for base and tall cabinets. */
  height: number;
  /** Sheet thickness of the carcass, shelves and doors (3/4" plywood is often 23/32"). */
  thickness: number;
  backThickness: number;
  shelves: number;
  doors: 0 | 1 | 2;
  /** Toe kick height and how far it is set back (base and tall only). */
  toeKickHeight: number;
  toeKickDepth: number;
  /** Base cabinets: two 4" stretchers instead of a full top (the countertop covers it). */
  stretchers: boolean;
  /** Gap around and between doors. */
  reveal: number;
  material: string;
  backMaterial: string;
}

export const CABINET_DEFAULTS: Record<CabinetType, CabinetRecipe> = {
  base: { type: 'base', width: 24, depth: 24, height: 34.5, thickness: 0.75, backThickness: 0.25, shelves: 1, doors: 1, toeKickHeight: 4, toeKickDepth: 3, stretchers: true, reveal: 0.125, material: 'Plywood', backMaterial: 'Plywood' },
  wall: { type: 'wall', width: 30, depth: 12, height: 30, thickness: 0.75, backThickness: 0.25, shelves: 2, doors: 2, toeKickHeight: 0, toeKickDepth: 0, stretchers: false, reveal: 0.125, material: 'Plywood', backMaterial: 'Plywood' },
  tall: { type: 'tall', width: 24, depth: 24, height: 84, thickness: 0.75, backThickness: 0.25, shelves: 4, doors: 2, toeKickHeight: 4, toeKickDepth: 3, stretchers: false, reveal: 0.125, material: 'Plywood', backMaterial: 'Plywood' },
};

export const CABINET_TYPE_NAMES: Record<CabinetType, string> = { base: 'Base cabinet', wall: 'Wall cabinet', tall: 'Tall cabinet' };

/** One part of the cabinet: an axis-aligned board. */
export interface CabinetPart {
  name: string;
  /** Parts with the same component name are copies of one component. */
  component?: string;
  /** Corner position and size along x, y, z. */
  at: [number, number, number];
  size: [number, number, number];
  material: string;
  /** The stock it's cut from, for the cut list ("3/4" plywood"). */
  stock: string;
}

const STRETCHER = 4;
const SHELF_SETBACK = 0.5;
const SHELF_CLEARANCE = 1 / 32;
const DOOR_SIDE_REVEAL_MIN = 0;

function fraction(n: number): string {
  const sixteenths = Math.round(n * 16);
  const whole = Math.floor(sixteenths / 16);
  let num = sixteenths % 16;
  let den = 16;
  while (num && num % 2 === 0) {
    num /= 2;
    den /= 2;
  }
  return `${whole ? whole : ''}${whole && num ? ' ' : ''}${num ? `${num}/${den}` : whole ? '' : '0'}"`;
}

/** Problems with a recipe that would make parts impossible; empty when it can be built. */
export function validateCabinet(r: CabinetRecipe): string[] {
  const out: string[] = [];
  const num = (v: number) => Number.isFinite(v);
  for (const [k, v] of Object.entries({ width: r.width, depth: r.depth, height: r.height, thickness: r.thickness, backThickness: r.backThickness })) {
    if (!num(v) || v <= 0) out.push(`${k[0].toUpperCase()}${k.slice(1)} must be more than 0.`);
  }
  if (out.length) return out;
  if (r.thickness > 2) out.push('Sheet thickness over 2" is unusual; check the units.');
  if (r.width < 2 * r.thickness + 2) out.push(`Width must be at least ${fraction(2 * r.thickness + 2)} (two sides plus 2").`);
  if (r.depth < r.backThickness + 4) out.push(`Depth must be at least ${fraction(r.backThickness + 4)}.`);
  const kick = r.type === 'wall' ? 0 : r.toeKickHeight;
  if (kick < 0 || r.toeKickDepth < 0) out.push('Toe kick sizes can’t be negative.');
  if (r.type !== 'wall' && r.toeKickDepth >= r.depth - r.backThickness - 2) out.push('The toe kick is set back deeper than the cabinet.');
  const inside = r.height - kick - 2 * r.thickness;
  if (inside < 2) out.push('Height is too small for the toe kick and the top and bottom panels.');
  if (!Number.isInteger(r.shelves) || r.shelves < 0) out.push('Shelves must be a whole number, 0 or more.');
  else if (r.shelves * (r.thickness + 2) > inside) out.push(`${r.shelves} shelves don't fit in ${fraction(Math.max(0, inside))} of inside height.`);
  if (![0, 1, 2].includes(r.doors)) out.push('Doors must be 0, 1 or 2.');
  if (r.reveal < 0 || r.reveal > 1) out.push('Door gap must be between 0 and 1".');
  if (r.doors && (r.width - 2 * r.reveal - (r.doors - 1) * r.reveal) / r.doors < 2) out.push('The doors would be under 2" wide.');
  return out;
}

/** The parts of a cabinet, in inches, with the carcass's front-left-bottom corner at the origin. */
export function cabinetParts(r: CabinetRecipe): CabinetPart[] {
  const t = r.thickness;
  const bt = r.backThickness;
  const kick = r.type === 'wall' ? 0 : r.toeKickHeight;
  const z0 = kick; // carcass bottom
  const hc = r.height - kick; // carcass height
  const inW = r.width - 2 * t;
  const sheet = `${fraction(t)} ${r.material.toLowerCase()}`;
  const backStock = `${fraction(bt)} ${r.backMaterial.toLowerCase()}`;
  const m = r.material;
  const parts: CabinetPart[] = [];

  // sides run the full carcass height and depth
  parts.push({ name: 'Left side', component: 'Side', at: [0, 0, z0], size: [t, r.depth, hc], material: m, stock: sheet });
  parts.push({ name: 'Right side', component: 'Side', at: [r.width - t, 0, z0], size: [t, r.depth, hc], material: m, stock: sheet });
  // bottom and top sit between the sides, in front of the back
  const inD = r.depth - bt;
  parts.push({ name: 'Bottom', at: [t, 0, z0], size: [inW, inD, t], material: m, stock: sheet });
  if (r.type === 'base' && r.stretchers) {
    parts.push({ name: 'Front stretcher', component: 'Stretcher', at: [t, 0, z0 + hc - t], size: [inW, STRETCHER, t], material: m, stock: sheet });
    parts.push({ name: 'Back stretcher', component: 'Stretcher', at: [t, inD - STRETCHER, z0 + hc - t], size: [inW, STRETCHER, t], material: m, stock: sheet });
  } else {
    parts.push({ name: 'Top', at: [t, 0, z0 + hc - t], size: [inW, inD, t], material: m, stock: sheet });
  }
  // the back is captured between the sides, full carcass height
  parts.push({ name: 'Back', at: [t, inD, z0], size: [inW, bt, hc], material: r.backMaterial, stock: backStock });

  // adjustable shelves, evenly spaced in the opening
  const openBottom = z0 + t;
  const opening = hc - 2 * t;
  for (let i = 1; i <= r.shelves; i++) {
    const z = openBottom + (opening * i) / (r.shelves + 1) - t / 2;
    parts.push({
      name: r.shelves === 1 ? 'Shelf' : `Shelf ${i}`,
      component: 'Shelf',
      at: [t + SHELF_CLEARANCE, SHELF_SETBACK, z],
      size: [inW - 2 * SHELF_CLEARANCE, inD - SHELF_SETBACK, t],
      material: m,
      stock: sheet,
    });
  }

  // toe-kick plinth: front and back rails between two plinth ends, set back at the front
  if (kick > 0) {
    const pd = r.depth - bt - r.toeKickDepth;
    parts.push({ name: 'Toe kick', component: 'Plinth rail', at: [t, r.toeKickDepth, 0], size: [inW, t, kick], material: m, stock: sheet });
    parts.push({ name: 'Plinth back rail', component: 'Plinth rail', at: [t, r.toeKickDepth + pd - t, 0], size: [inW, t, kick], material: m, stock: sheet });
    parts.push({ name: 'Left plinth end', component: 'Plinth end', at: [0, r.toeKickDepth, 0], size: [t, pd, kick], material: m, stock: sheet });
    parts.push({ name: 'Right plinth end', component: 'Plinth end', at: [r.width - t, r.toeKickDepth, 0], size: [t, pd, kick], material: m, stock: sheet });
  }

  // full-overlay doors in front of the carcass
  if (r.doors > 0) {
    const g = Math.max(DOOR_SIDE_REVEAL_MIN, r.reveal);
    const dw = (r.width - 2 * (g / 2) - (r.doors - 1) * g) / r.doors;
    const dh = hc - g;
    for (let i = 0; i < r.doors; i++) {
      parts.push({
        name: r.doors === 1 ? 'Door' : i === 0 ? 'Left door' : 'Right door',
        component: 'Door',
        at: [g / 2 + i * (dw + g), -t, z0 + g / 2],
        size: [dw, t, dh],
        material: m,
        stock: sheet,
      });
    }
  }
  return parts;
}

function boxMesh(size: [number, number, number]): Mesh {
  const mesh = new Mesh();
  const f = mesh.addPolygon([new Vector3(0, 0, 0), new Vector3(size[0], 0, 0), new Vector3(size[0], size[1], 0), new Vector3(0, size[1], 0)]);
  if (!f) throw new Error('Cabinet part has no area');
  mesh.pushPull(f.id, -size[2]);
  return mesh;
}

const WOOD = '#d9bd8c';
const BACK = '#c9ad7c';

/** Fill `cabinet` with the recipe's parts (its old contents are replaced). Call inside a transaction. */
export function buildCabinetInto(doc: WorkbenchDocument, cabinet: Group, r: CabinetRecipe): void {
  const problems = validateCabinet(r);
  if (problems.length) throw new Error(problems.join(' '));
  for (const c of [...cabinet.children]) cabinet.remove(c);
  cabinet.mesh = new Mesh();
  const firsts = new Map<string, Group>();
  for (const p of cabinetParts(r)) {
    const g = doc.newGroup(p.name);
    const first = p.component ? firsts.get(p.component) : undefined;
    g.mesh = first ? Mesh.fromJSON(first.mesh.toJSON()) : boxMesh(p.size);
    if (!first) for (const f of g.mesh.faces.values()) f.color = p.name === 'Back' ? BACK : WOOD;
    g.matrix.makeTranslation(...p.at);
    g.attributes = { material: p.material, stock: p.stock };
    if (p.component) {
      if (first) g.componentId = first.componentId;
      else {
        const def = doc.groupToComponent(g);
        def.name = p.component;
        firsts.set(p.component, g);
      }
    }
    cabinet.add(g);
  }
  cabinet.attributes = { ...cabinet.attributes, cabinet: { ...r } };
  pruneUnusedComponents(doc);
}

/** Make a new cabinet group in `parent` at `origin`. Call inside a transaction. */
export function insertCabinet(doc: WorkbenchDocument, r: CabinetRecipe, parent: Group = doc.root, origin: [number, number, number] = [0, 0, 0]): Group {
  const cabinet = doc.newGroup(cabinetName(r));
  cabinet.matrix.makeTranslation(...origin);
  parent.add(cabinet);
  buildCabinetInto(doc, cabinet, r);
  return cabinet;
}

export function cabinetName(r: CabinetRecipe): string {
  const n = (v: number) => (Number.isInteger(v) ? String(v) : fraction(v).replace('"', ''));
  return `${CABINET_TYPE_NAMES[r.type]} ${n(r.width)} × ${n(r.depth)} × ${n(r.height)}`;
}

/** The recipe a cabinet group was built from, if it was. */
export function recipeOf(g: Group | null | undefined): CabinetRecipe | null {
  const c = g?.attributes?.cabinet as CabinetRecipe | undefined;
  return c && typeof c === 'object' && c.type in CABINET_DEFAULTS ? { ...CABINET_DEFAULTS[c.type], ...c } : null;
}

/** Remove component definitions that no group uses any more (after a rebuild). */
export function pruneUnusedComponents(doc: WorkbenchDocument): void {
  const used = new Set<number>();
  for (const g of doc.root.walk()) if (g.componentId != null) used.add(g.componentId);
  doc.components = doc.components.filter((c) => used.has(c.id));
}
