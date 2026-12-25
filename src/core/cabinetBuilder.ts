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
import { GLUE_SPACE, Machining, MachiningOp } from './joinery';
import { Mesh } from './mesh';
import { Box, Point3, boxAt, solidFromBoxes } from './rectSolid';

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
  /** Slab doors are one sheet; shaker doors are a frame (stiles and rails) around a panel. */
  doorStyle?: 'slab' | 'shaker';
  stileWidth?: number;
  railWidth?: number;
  panelThickness?: number;
  /** Depth of the groove the panel and rail tongues sit in. */
  grooveDepth?: number;
  /** Solid wood for shaker frames. */
  frameMaterial?: string;
  /** Door thickness when it isn't the carcass sheet's. */
  doorThickness?: number;
  /** Shaker: a taller bottom rail, extra rails across the middle, the panel's sheet and its play. */
  bottomRailWidth?: number;
  midRails?: number;
  panelMaterial?: string;
  panelClearance?: number;
  /** Shaker rails: short tongues in the panel groove, or haunched tenons in mortises. */
  doorJoint?: 'stub' | 'mortise';
  tenonLength?: number;
  /** Carcass panels butt against the sides, or sit in dados and rabbets cut into them. */
  joinery?: 'butt' | 'dado';
  dadoDepth?: number;
  /** Added to dado, rabbet and groove widths so the panels go in. */
  fitClearance?: number;
  /** The back sits between the sides, in a rabbet, or in a groove set in from the back edge. */
  backJoint?: 'captured' | 'rabbet' | 'groove';
  backInset?: number;
  /** Fixed shelves sit in dados; adjustable shelves rest on pins. */
  shelfMount?: 'adjustable' | 'fixed';
  /** Work out hinge and shelf-pin drilling. */
  hardware?: boolean;
  /** Which side a single door hangs on. */
  hingeSide?: 'left' | 'right';
  /** Centre of the first hinge from the top and bottom of the door. */
  hingeInset?: number;
}

/** Joinery and door defaults, used when a recipe doesn't say. Old files say nothing and build as before. */
export const JOINERY = { dadoDepth: 0.25, fitClearance: 1 / 64, backInset: 0.5, tenonLength: 1.25, panelClearance: 1 / 16, hingeInset: 3.5 };
const MM = 1 / 25.4;
/** Common 35 mm concealed hinges and 5 mm pins on the 32 mm system. */
export const HARDWARE = {
  cupDiameter: 35 * MM, cupDepth: 13 * MM, cupTab: 4 * MM, plateSetback: 37 * MM, plateSpacing: 32 * MM,
  holeDiameter: 5 * MM, holeDepth: 10 * MM, pinSpacing: 32 * MM, pinSetback: 37 * MM, pinSetbackWithDoors: 3,
};
/** Tenon cut back at the door's outer corner, so the mortise isn't open at the end of the stile. */
const HAUNCH = 0.5;

/** Shaker door defaults, used when a recipe doesn't say. */
export const SHAKER = { stileWidth: 2.25, railWidth: 2.25, panelThickness: 0.25, grooveDepth: 0.375, frameMaterial: 'Poplar' };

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
  /** An assembly (a shaker door): its pieces, positioned inside the part. Each piece is a union of boxes. */
  pieces?: CabinetPiece[];
  /** Inches of edge banding on exposed plywood edges (front edges; all four on slab doors). */
  edgeBand?: number;
  /** Dados, rabbets and grooves cut out of the board, positioned inside it. */
  cuts?: Box[];
  ops?: MachiningOp[];
}

export interface CabinetPiece {
  name: string;
  boxes: { at: [number, number, number]; size: [number, number, number] }[];
  material: string;
  stock: string;
  ops?: MachiningOp[];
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
  const optional = { doorThickness: r.doorThickness, bottomRailWidth: r.bottomRailWidth, panelClearance: r.panelClearance, tenonLength: r.tenonLength, dadoDepth: r.dadoDepth, fitClearance: r.fitClearance, backInset: r.backInset, hingeInset: r.hingeInset, reveal: r.reveal, toeKickHeight: r.toeKickHeight, toeKickDepth: r.toeKickDepth };
  for (const [k, v] of Object.entries(optional)) if (v !== undefined && !num(v)) out.push(`${k} isn’t a number.`);
  if (out.length) return out;
  if (r.backThickness > 1) out.push('Back thickness over 1" is unusual; check the units.');
  const j = joints(r);
  if (j.dado || j.back !== 'captured') {
    if (j.depth <= 0 || j.depth > r.thickness / 2 + 1e-9) out.push(`Dado depth must be more than 0 and at most half the sheet (${fraction(r.thickness / 2)}).`);
    if (j.fit < 0 || j.fit > 1 / 16) out.push('Fit clearance must be between 0 and 1/16".');
  }
  if (j.back === 'groove' && (j.inset < 0.25 || j.inset > 3)) out.push('The back groove must be 1/4" to 3" in from the back edge.');
  if (r.depth - r.backThickness - j.inset < 4) out.push('The back leaves less than 4" of inside depth.');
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
  if (r.doors && (r.doorStyle ?? 'slab') === 'shaker') {
    const d = shaker(r);
    const dt = r.doorThickness ?? r.thickness;
    const dw = (r.width - r.reveal - (r.doors - 1) * r.reveal) / r.doors;
    const dh = r.height - (r.type === 'wall' ? 0 : r.toeKickHeight) - r.reveal;
    if (d.stileWidth <= 0 || d.railWidth <= 0 || d.bottomRailWidth <= 0 || d.panelThickness <= 0 || d.grooveDepth <= 0) out.push('Stile, rail, panel and groove sizes must be more than 0.');
    else {
      if (dw < 2 * d.stileWidth + 1) out.push(`Shaker doors need to be at least ${fraction(2 * d.stileWidth + 1)} wide for these stiles.`);
      const rails = d.railWidth * (1 + d.midRails) + d.bottomRailWidth;
      if (!Number.isInteger(d.midRails) || d.midRails < 0 || d.midRails > 3) out.push('Middle rails must be 0 to 3.');
      else if (dh < rails + 1 + d.midRails) out.push(`Shaker doors need to be at least ${fraction(rails + 1 + d.midRails)} tall for these rails.`);
      if (d.panelClearance < 0 || d.panelClearance >= 2 * d.grooveDepth) out.push('Panel clearance must be less than both grooves together, or the panel falls out.');
      if (d.mortise) {
        if (d.tenonLength <= d.grooveDepth) out.push(`Tenons must be longer than the ${fraction(d.grooveDepth)} groove.`);
        if (d.tenonLength + GLUE_SPACE > d.stileWidth - 0.25 + 1e-9) out.push(`Tenons can be at most ${fraction(d.stileWidth - 0.25 - GLUE_SPACE)} long in these stiles.`);
        if (Math.min(d.railWidth, d.bottomRailWidth) - d.grooveDepth - HAUNCH < 0.75) out.push('The rails are too narrow for haunched tenons.');
      }
      if (d.grooveDepth >= Math.min(d.stileWidth, d.railWidth, d.bottomRailWidth) / 2) out.push('The groove is too deep for the stiles and rails.');
      if (d.panelThickness >= dt) out.push('The panel must be thinner than the door frame.');
    }
  }
  if (r.doors && r.doorThickness !== undefined && (r.doorThickness <= 0 || r.doorThickness > 2)) out.push('Door thickness must be more than 0 and at most 2".');
  if (r.doors && r.hardware && !out.length) {
    const h = hinges(r);
    if (h.inset < 2 || h.spacing < 4) out.push('The doors are too short for two hinges this far from the ends.');
  }
  return out;
}

function joints(r: CabinetRecipe) {
  const back = r.backJoint ?? 'captured';
  return {
    dado: r.joinery === 'dado',
    depth: r.dadoDepth ?? JOINERY.dadoDepth,
    fit: r.fitClearance ?? JOINERY.fitClearance,
    back,
    /** How far the back is in from the back edge. */
    inset: back === 'groove' ? r.backInset ?? JOINERY.backInset : 0,
    fixedShelves: r.shelfMount === 'fixed',
  };
}

function doorHeight(r: CabinetRecipe): number {
  return r.height - (r.type === 'wall' ? 0 : r.toeKickHeight) - Math.max(DOOR_SIDE_REVEAL_MIN, r.reveal);
}

/** Hinges per door by its height, evenly spaced between the end ones. */
function hinges(r: CabinetRecipe) {
  const h = doorHeight(r);
  const count = h <= 40 ? 2 : h <= 60 ? 3 : h <= 80 ? 4 : 5;
  const inset = r.hingeInset ?? JOINERY.hingeInset;
  return { count, inset, spacing: (h - 2 * inset) / (count - 1) };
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
  const j = joints(r);
  const inD = r.depth - bt - j.inset; // front of the back
  // panels in dados reach into both sides
  const reach = j.dado ? j.depth : 0;
  const px = t - reach;
  const pw = inW + 2 * reach;

  // sides run the full carcass height and depth; with joinery or drilling they are a mirrored pair
  const left = sideMachining(r, 'left');
  const right = sideMachining(r, 'right');
  const twins = !left.ops.length && !right.ops.length ? 'Side' : undefined;
  const side = (name: string, x: number, s: SideMachining): CabinetPart =>
    ({ name, component: twins, at: [x, 0, z0], size: [t, r.depth, hc], material: m, stock: sheet, edgeBand: hc, ...(s.cuts.length ? { cuts: s.cuts } : {}), ...(s.ops.length ? { ops: s.ops } : {}) });
  parts.push(side('Left side', 0, left), side('Right side', r.width - t, right));
  // bottom and top sit between the sides, in front of the back
  parts.push({ name: 'Bottom', at: [px, 0, z0], size: [pw, inD, t], material: m, stock: sheet, edgeBand: pw });
  if (r.type === 'base' && r.stretchers) {
    parts.push({ name: 'Front stretcher', component: 'Stretcher', at: [px, 0, z0 + hc - t], size: [pw, STRETCHER, t], material: m, stock: sheet, edgeBand: pw });
    parts.push({ name: 'Back stretcher', component: 'Stretcher', at: [px, inD - STRETCHER, z0 + hc - t], size: [pw, STRETCHER, t], material: m, stock: sheet });
  } else {
    parts.push({ name: 'Top', at: [px, 0, z0 + hc - t], size: [pw, inD, t], material: m, stock: sheet, edgeBand: pw });
  }
  // the back runs the full carcass height, between the sides or into them (with a little play)
  const bx = j.back === 'captured' ? 0 : j.depth - j.fit;
  parts.push({ name: 'Back', at: [t - bx, inD, z0], size: [inW + 2 * bx, bt, hc], material: r.backMaterial, stock: backStock });

  // shelves, evenly spaced in the opening
  for (let i = 1; i <= r.shelves; i++) {
    const z = z0 + shelfHeight(r, i);
    if (j.fixedShelves) {
      parts.push({ name: r.shelves === 1 ? 'Shelf' : `Shelf ${i}`, component: 'Shelf', at: [px, 0, z], size: [pw, inD, t], material: m, stock: sheet, edgeBand: pw });
      continue;
    }
    parts.push({
      name: r.shelves === 1 ? 'Shelf' : `Shelf ${i}`,
      component: 'Shelf',
      at: [t + SHELF_CLEARANCE, SHELF_SETBACK, z],
      size: [inW - 2 * SHELF_CLEARANCE, inD - SHELF_SETBACK, t],
      material: m,
      stock: sheet,
      edgeBand: inW - 2 * SHELF_CLEARANCE,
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
    const dt = r.doorThickness ?? t;
    const style = r.doorStyle ?? 'slab';
    for (let i = 0; i < r.doors; i++) {
      const hingeOn = r.doors === 1 ? r.hingeSide ?? 'left' : i === 0 ? 'left' : 'right';
      const cups = r.hardware ? cupOps(r, hingeOn, dw, dt) : [];
      parts.push({
        name: r.doors === 1 ? 'Door' : i === 0 ? 'Left door' : 'Right door',
        // shaker doors with a hinge stile are a left and a right one, not copies
        component: style === 'shaker' && cups.length && r.doors === 2 ? undefined : 'Door',
        at: [g / 2 + i * (dw + g), -dt, z0 + g / 2],
        size: [dw, dt, dh],
        material: m,
        stock: `${fraction(dt)} ${m.toLowerCase()}`,
        pieces: style === 'shaker' ? shakerPieces(r, dw, dt, dh, hingeOn) : undefined,
        ...(style !== 'shaker' && cups.length ? { ops: cups } : {}),
        edgeBand: style === 'shaker' ? undefined : 2 * (dw + dh),
      });
    }
  }
  return parts;
}

function shaker(r: CabinetRecipe) {
  return {
    stileWidth: r.stileWidth ?? SHAKER.stileWidth,
    railWidth: r.railWidth ?? SHAKER.railWidth,
    panelThickness: r.panelThickness ?? SHAKER.panelThickness,
    grooveDepth: r.grooveDepth ?? SHAKER.grooveDepth,
    frameMaterial: r.frameMaterial ?? SHAKER.frameMaterial,
    bottomRailWidth: r.bottomRailWidth ?? r.railWidth ?? SHAKER.railWidth,
    midRails: r.midRails ?? 0,
    panelMaterial: r.panelMaterial ?? r.material,
    panelClearance: r.panelClearance ?? JOINERY.panelClearance,
    mortise: r.doorJoint === 'mortise',
    tenonLength: r.tenonLength ?? JOINERY.tenonLength,
  };
}

/** Underside of shelf `i` (from 1) above the bottom of the sides. */
function shelfHeight(r: CabinetRecipe, i: number): number {
  const hc = r.height - (r.type === 'wall' ? 0 : r.toeKickHeight);
  return r.thickness + ((hc - 2 * r.thickness) * i) / (r.shelves + 1) - r.thickness / 2;
}

interface SideMachining {
  cuts: Box[];
  ops: MachiningOp[];
}

/** Everything cut or drilled into one side, on its inside face. */
function sideMachining(r: CabinetRecipe, which: 'left' | 'right'): SideMachining {
  const t = r.thickness;
  const hc = r.height - (r.type === 'wall' ? 0 : r.toeKickHeight);
  const D = r.depth;
  const j = joints(r);
  const inD = D - r.backThickness - j.inset;
  const cuts: Box[] = [];
  const ops: MachiningOp[] = [];
  const face = 'inside face';
  const cut = (y: [number, number], z: [number, number]) => {
    const x: [number, number] = which === 'left' ? [t - j.depth, t] : [0, j.depth];
    cuts.push({ min: [x[0], y[0], z[0]], max: [x[1], y[1], z[1]] });
  };
  const fit = j.fit ? { fit: j.fit } : {};
  if (j.dado) {
    const w = t + j.fit;
    cut([0, D], [0, w]);
    ops.push({ kind: 'rabbet', face, width: w, depth: j.depth, length: D, through: true, from: 'bottom edge', offset: 0, ...fit, note: 'Bottom' });
    cut([0, D], [hc - w, hc]);
    ops.push({ kind: 'rabbet', face, width: w, depth: j.depth, length: D, through: true, from: 'top edge', offset: 0, ...fit, note: r.type === 'base' && r.stretchers ? 'Stretchers' : 'Top' });
    if (j.fixedShelves) for (let i = 1; i <= r.shelves; i++) {
      const z = shelfHeight(r, i) - j.fit / 2;
      cut([0, D], [z, z + w]);
      ops.push({ kind: 'dado', face, width: w, depth: j.depth, length: D, through: true, from: 'bottom edge', offset: z, ...fit, note: r.shelves === 1 ? 'Shelf' : `Shelf ${i}` });
    }
  }
  if (j.back === 'rabbet') {
    cut([D - r.backThickness, D], [0, hc]);
    ops.push({ kind: 'rabbet', face, width: r.backThickness, depth: j.depth, length: hc, through: true, from: 'back edge', offset: 0, note: 'Back' });
  } else if (j.back === 'groove') {
    // the clearance is behind the back, so its front face stays against the shelves
    cut([inD, inD + r.backThickness + j.fit], [0, hc]);
    ops.push({ kind: 'groove', face, width: r.backThickness + j.fit, depth: j.depth, length: hc, through: true, from: 'back edge', offset: j.inset - j.fit, ...fit, note: 'Back' });
  }
  if (r.hardware) {
    const hole = { kind: 'drill' as const, face, width: HARDWARE.holeDiameter, depth: HARDWARE.holeDepth, length: 0 };
    // where the first hole is on the board, for CNC files
    const pos = (y: number, z: number, spacing: number) => ({
      pos: { at: [which === 'left' ? t : 0, y, z] as Point3, dir: [which === 'left' ? -1 : 1, 0, 0] as Point3, ...(spacing ? { step: [0, 0, spacing] as Point3 } : {}) },
    });
    const hung = r.doors === 2 || (r.doors === 1 && (r.hingeSide ?? 'left') === which);
    if (hung) {
      const h = hinges(r);
      const first = Math.max(DOOR_SIDE_REVEAL_MIN, r.reveal) / 2 + h.inset;
      for (const [note, dz] of [['hinge plates, lower screws', -0.5], ['hinge plates, upper screws', 0.5]] as const)
        ops.push({ ...hole, from: 'front edge', offset: HARDWARE.plateSetback, from2: 'bottom edge', offset2: first + dz * HARDWARE.plateSpacing, count: h.count, spacing: h.spacing, note, ...pos(HARDWARE.plateSetback, first + dz * HARDWARE.plateSpacing, h.spacing) });
    }
    if (r.shelves > 0 && !j.fixedShelves) {
      const opening = hc - 2 * t;
      const margin = Math.min(4, opening / 4);
      const count = Math.floor((opening - 2 * margin) / HARDWARE.pinSpacing + 1e-9) + 1;
      const columns = [r.doors ? HARDWARE.pinSetbackWithDoors : HARDWARE.pinSetback, inD - HARDWARE.pinSetback];
      if (columns[1] - columns[0] >= 1)
        for (const [i, y] of columns.entries())
          ops.push({ ...hole, from: 'front edge', offset: y, from2: 'bottom edge', offset2: t + margin, ...(count > 1 ? { count, spacing: HARDWARE.pinSpacing } : {}), note: `shelf pins, ${i ? 'back' : 'front'} column`, ...pos(y, t + margin, count > 1 ? HARDWARE.pinSpacing : 0) });
    }
  }
  return { cuts, ops };
}

/** Hinge cups on the back of a door or hinge stile, `w` wide and `t` thick. */
function cupOps(r: CabinetRecipe, hingeOn: 'left' | 'right', w: number, t: number): MachiningOp[] {
  const h = hinges(r);
  const x = HARDWARE.cupTab + HARDWARE.cupDiameter / 2;
  return [{
    kind: 'drill', face: 'back face', width: HARDWARE.cupDiameter, depth: HARDWARE.cupDepth, length: 0,
    from: 'hinge edge', offset: HARDWARE.cupTab + HARDWARE.cupDiameter / 2, from2: 'bottom edge', offset2: h.inset, count: h.count, spacing: h.spacing, note: 'hinge cups',
    pos: { at: [hingeOn === 'left' ? x : w - x, t, h.inset], dir: [0, -1, 0], ...(h.count > 1 ? { step: [0, 0, h.spacing] } : {}) },
  }];
}

/** What to buy for the doors and shelves. Empty unless the recipe asks for drilling. */
export function cabinetHardware(r: CabinetRecipe): { name: string; qty: number }[] {
  if (!r.hardware) return [];
  const out: { name: string; qty: number }[] = [];
  if (r.doors) out.push({ name: 'Concealed hinge, 35 mm cup, full overlay, with plate', qty: r.doors * hinges(r).count });
  if (r.shelves && !joints(r).fixedShelves) out.push({ name: 'Shelf pin, 5 mm', qty: 4 * r.shelves });
  return out;
}

/** Things to check before cutting: fits, clashes and what the numbers leave out. */
export function cabinetNotes(r: CabinetRecipe): string[] {
  if (validateCabinet(r).length) return [];
  const out: string[] = [];
  const j = joints(r);
  const f = fraction;
  if (j.dado) out.push(`Dados fit a sheet exactly ${f(r.thickness)} thick. Measure yours and enter its real thickness (3/4" plywood is often 23/32").`);
  else if (r.joinery !== undefined) out.push('Butt joints: the panels need screws, dowels or pocket screws. None are listed.');
  if (j.fixedShelves && !j.dado && r.shelves) out.push('Fixed shelves without dados need their own fasteners.');
  if (cabinetParts(r).some((p) => p.edgeBand)) out.push('Edge banding thickness is not taken off part sizes.');
  if (r.hardware && r.doors) {
    const dt = r.doorThickness ?? r.thickness;
    const h = hinges(r);
    const cup = HARDWARE.cupDiameter / 2;
    out.push('Hinge drilling is for common 35 mm full-overlay hinges. Check it against your hinge’s own sheet.');
    if (dt < HARDWARE.cupDepth + 2 * MM) out.push(`A 13 mm hinge cup leaves under 2 mm of the ${f(dt)} door.`);
    if (r.doorStyle === 'shaker') {
      const d = shaker(r);
      const cupEnd = HARDWARE.cupTab + HARDWARE.cupDiameter;
      if (cupEnd > d.stileWidth) out.push(`The hinge cups are wider than the ${f(d.stileWidth)} stiles.`);
      else if (cupEnd > d.stileWidth - d.grooveDepth) out.push('The hinge cups cut into the panel groove. Use wider stiles.');
      else if (d.mortise && cupEnd > d.stileWidth - d.tenonLength - GLUE_SPACE) {
        const dh = doorHeight(r);
        const at = Array.from({ length: h.count }, (_, i) => h.inset + i * h.spacing);
        if (railSpots(r, dh).some((s) => at.some((z) => z + cup > s.tenon[0] && z - cup < s.tenon[1]))) out.push('A hinge cup meets a rail mortise. Move the hinges or shorten the tenons.');
      }
    }
    if (j.dado && j.fixedShelves) for (let i = 1; i <= r.shelves; i++) {
      const z = shelfHeight(r, i);
      const half = (HARDWARE.plateSpacing + HARDWARE.holeDiameter) / 2;
      const first = Math.max(DOOR_SIDE_REVEAL_MIN, r.reveal) / 2 + h.inset;
      if (Array.from({ length: h.count }, (_, k) => first + k * h.spacing).some((c) => c + half > z && c - half < z + r.thickness)) out.push(`A hinge plate lands on shelf ${i}. Move the hinges or change the number of shelves.`);
    }
  }
  if (r.hardware && HARDWARE.holeDepth > r.thickness - 1 / 16) out.push(`10 mm deep holes nearly go through ${f(r.thickness)} sides.`);
  if (r.hardware && r.shelves && !j.fixedShelves && !cabinetParts(r).some((p) => p.ops?.some((o) => o.note?.startsWith('shelf pins')))) out.push('The cabinet is too shallow for two columns of shelf pins.');
  if (r.doors && r.doorStyle === 'shaker' && shaker(r).mortise && shaker(r).panelThickness < (r.doorThickness ?? r.thickness) / 4) out.push('The tenons are as thick as the panel, under a quarter of the frame: thin for a strong joint.');
  return out;
}

/** Each rail of a shaker door from the bottom up: where it is, its tongue and its tenon. */
function railSpots(r: CabinetRecipe, h: number) {
  const d = shaker(r);
  const gd = d.grooveDepth;
  const n = d.midRails;
  const opening = (h - d.bottomRailWidth - d.railWidth * (1 + n)) / (n + 1);
  const out = [{ name: 'Rail', z: 0, w: d.bottomRailWidth, tongue: [0, d.bottomRailWidth - gd], tenon: [HAUNCH, d.bottomRailWidth - gd] }];
  for (let i = 1; i <= n; i++) {
    const z = d.bottomRailWidth + i * opening + (i - 1) * d.railWidth;
    const inner = [z + gd, z + d.railWidth - gd];
    out.push({ name: 'Middle rail', z, w: d.railWidth, tongue: inner, tenon: inner });
  }
  const z = h - d.railWidth;
  out.push({ name: 'Rail', z, w: d.railWidth, tongue: [z + gd, h], tenon: [z + gd, h - HAUNCH] });
  return out;
}

/**
 * A shaker door w × t × h: two full-height stiles, two rails between them with stub tongues into
 * the stiles' grooves, and a panel floating in the grooves. Pieces are modelled at their cut size
 * (tongues and the panel's edges sit inside the grooves), so the cut list gives cutting sizes.
 */
export function shakerPieces(r: CabinetRecipe, w: number, t: number, h: number, hingeOn: 'left' | 'right' = 'left'): CabinetPiece[] {
  const d = shaker(r);
  const s = d.stileWidth;
  const gd = d.grooveDepth;
  const pt = d.panelThickness;
  const y0 = (t - pt) / 2; // grooves are centred in the frame's thickness
  const frame = `${fraction(t)} ${d.frameMaterial.toLowerCase()}`;
  const panelStock = `${fraction(pt)} ${d.panelMaterial.toLowerCase()}`;
  const spots = railSpots(r, h);
  // Operations are listed when the recipe asks for joinery or drilling; plain doors stay as they were.
  const listed = d.mortise || r.joinery === 'dado' || !!r.hardware;
  const groove = (face: string, length: number): MachiningOp => ({ kind: 'groove', face, width: pt, depth: gd, length, through: true, from: 'front face', offset: y0, note: 'panel' });
  const stile = (x: number, which: 'left' | 'right'): CabinetPiece => {
    const cups = r.hardware && which === hingeOn ? cupOps(r, which, s, t) : [];
    const ops: MachiningOp[] = listed ? [groove('inside edge', h)] : [];
    if (d.mortise) for (const p of spots) ops.push({
      kind: 'mortise', face: 'inside edge', width: pt, depth: d.tenonLength + GLUE_SPACE, length: p.tenon[1] - p.tenon[0],
      from: 'front face', offset: y0, from2: 'bottom edge', offset2: p.tenon[0], note: p.name,
    });
    return { name: cups.length ? 'Hinge stile' : 'Stile', material: d.frameMaterial, stock: frame, boxes: [{ at: [x, 0, 0], size: [s, t, h] }], ...(ops.length ? { ops: [...ops, ...cups] } : {}) };
  };
  const rail = (p: (typeof spots)[number]): CabinetPiece => {
    const boxes: CabinetPiece['boxes'] = [
      { at: [s, 0, p.z], size: [w - 2 * s, t, p.w] },
      // stub tongues into the stile grooves, cut back by the rail's own groove depth
      { at: [s - gd, y0, p.tongue[0]], size: [gd, pt, p.tongue[1] - p.tongue[0]] },
      { at: [w - s, y0, p.tongue[0]], size: [gd, pt, p.tongue[1] - p.tongue[0]] },
    ];
    const reach = d.mortise ? d.tenonLength : gd;
    const [z, high] = d.mortise ? p.tenon : p.tongue;
    if (d.mortise) for (const x of [s - reach, w - s + gd]) boxes.push({ at: [x, y0, z], size: [reach - gd, pt, high - z] });
    const top = p.z > 0 && p.name === 'Rail';
    const length = w - 2 * s + 2 * reach;
    const ops: MachiningOp[] = listed ? [
      groove(p.name === 'Middle rail' ? 'top and bottom edges' : 'inside edge', length),
      // measured from the outside edge, so a top and a bottom rail of one width are the same part
      { kind: 'tenon', face: 'both ends', width: pt, depth: reach, length: high - z, from: 'front face', offset: y0, from2: p.name === 'Middle rail' ? 'bottom edge' : 'outside edge', offset2: top ? p.z + p.w - high : z - p.z, note: d.mortise ? (p.name === 'Rail' ? `haunched, ${fraction(gd)} long over the full tongue` : 'Stile') : 'fits the panel groove' },
    ] : [];
    return { name: p.name, material: d.frameMaterial, stock: frame, boxes, ...(ops.length ? { ops } : {}) };
  };
  const panels: CabinetPiece[] = spots.slice(0, -1).map((below, i) => {
    const [low, high] = [below.z + below.w - gd, spots[i + 1].z + gd];
    const c = d.panelClearance;
    return {
      name: 'Panel',
      material: d.panelMaterial,
      stock: panelStock,
      boxes: [{ at: [s - gd + c / 2, y0, low + c / 2], size: [w - 2 * s + 2 * gd - c, pt, high - low - c] }],
    };
  });
  return [stile(0, 'left'), stile(w - s, 'right'), ...spots.map(rail), ...panels];
}

/** Cutting size and operations of a part or door piece, as saved on its group. */
function machiningOf(size: Point3, ops: MachiningOp[] | undefined): { machining: Machining } | undefined {
  return ops?.length ? { machining: { size, ops } } : undefined;
}

function boxMesh(size: [number, number, number]): Mesh {
  const mesh = new Mesh();
  const f = mesh.addPolygon([new Vector3(0, 0, 0), new Vector3(size[0], 0, 0), new Vector3(size[0], size[1], 0), new Vector3(0, size[1], 0)]);
  if (!f) throw new Error('Cabinet part has no area');
  mesh.pushPull(f.id, -size[2]);
  return mesh;
}

/** A plain box away from the origin. */
function offsetBox(b: { at: [number, number, number]; size: [number, number, number] }): Mesh {
  const mesh = boxMesh(b.size);
  mesh.translate(mesh.verts.keys(), new Vector3(...b.at));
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
    if (first) {
      g.mesh = Mesh.fromJSON(first.mesh.toJSON());
      for (const c of first.children) {
        const copy = doc.newGroup(c.name);
        copy.mesh = Mesh.fromJSON(c.mesh.toJSON());
        copy.matrix.copy(c.matrix);
        copy.attributes = { ...c.attributes };
        g.add(copy);
      }
    } else if (p.pieces) {
      // an assembly: no geometry of its own, one group per piece (the cut list lists the pieces)
      for (const piece of p.pieces) {
        const c = doc.newGroup(piece.name);
        c.mesh = piece.boxes.length === 1 ? offsetBox(piece.boxes[0]) : solidFromBoxes(piece.boxes.map((b) => boxAt(b.at, b.size)));
        for (const f of c.mesh.faces.values()) f.color = piece.name === 'Panel' ? BACK : WOOD;
        c.attributes = { material: piece.material, stock: piece.stock, ...machiningOf(c.mesh.bounds().getSize(new Vector3()).toArray(), piece.ops) };
        g.add(c);
      }
    } else {
      g.mesh = p.cuts ? solidFromBoxes([boxAt([0, 0, 0], p.size)], p.cuts) : boxMesh(p.size);
      for (const f of g.mesh.faces.values()) f.color = p.name === 'Back' ? BACK : WOOD;
    }
    g.matrix.makeTranslation(...p.at);
    if (!p.pieces) g.attributes = p.edgeBand ? { material: p.material, stock: p.stock, edgeBand: p.edgeBand, ...machiningOf(p.size, p.ops) } : { material: p.material, stock: p.stock, ...machiningOf(p.size, p.ops) };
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

/** Materials, joinery and door choices to keep when only the cabinet's type or sizes change. */
export function sharedChoices(r: CabinetRecipe): Partial<CabinetRecipe> {
  const { type: _t, width: _w, depth: _d, height: _h, shelves: _s, doors: _n, toeKickHeight: _k, toeKickDepth: _kd, stretchers: _st, reveal: _r, ...rest } = r;
  return rest;
}

/** Remove component definitions that no group uses any more (after a rebuild). */
export function pruneUnusedComponents(doc: WorkbenchDocument): void {
  const used = new Set<number>();
  for (const g of doc.root.walk()) if (g.componentId != null) used.add(g.componentId);
  doc.components = doc.components.filter((c) => used.has(c.id));
}

/**
 * A run of cabinets side by side, like a kitchen wall: one base cabinet per width, each from
 * `base` with that width, and optionally a matching wall cabinet above each (`wall`'s other
 * numbers, its back flush with the base cabinets' backs, its bottom `wallBottom` above the floor).
 * Returns the run's group. Call inside a transaction.
 */
export function insertRun(
  doc: WorkbenchDocument,
  base: CabinetRecipe,
  widths: number[],
  opts: { wall?: CabinetRecipe; wallBottom?: number; parent?: Group; origin?: [number, number, number] } = {},
): Group {
  if (!widths.length) throw new Error('Give at least one cabinet width.');
  const recipes = widths.map((width) => ({ ...base, width }));
  const walls = opts.wall ? widths.map((width) => ({ ...opts.wall!, type: 'wall' as const, width })) : [];
  const problems = [...recipes, ...walls].flatMap((r) => validateCabinet(r).map((p) => `${fraction(r.width)} ${CABINET_TYPE_NAMES[r.type].toLowerCase()}: ${p}`));
  if (problems.length) throw new Error(problems.join(' '));
  const run = doc.newGroup(`Cabinet run ${widths.map((w) => fraction(w).replace('"', '')).join(' + ')}`);
  run.matrix.makeTranslation(...(opts.origin ?? [0, 0, 0]));
  (opts.parent ?? doc.root).add(run);
  let x = 0;
  recipes.forEach((r, i) => {
    insertCabinet(doc, r, run, [x, 0, 0]);
    const w = walls[i];
    if (w) insertCabinet(doc, w, run, [x, base.depth - w.depth, opts.wallBottom ?? 54]);
    x += r.width;
  });
  run.attributes = { ...run.attributes, cabinetRun: { widths, uppers: walls.length > 0 } };
  return run;
}

/** "15, 24, 36" (any unit, commas or spaces) -> widths, or null if any part isn't a length. */
export function parseWidths(text: string, parse: (s: string) => number | null): number[] | null {
  const parts = text.split(/[,;+]/).map((s) => s.trim()).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const v = parse(p);
    if (v === null || !(v > 0)) return null;
    out.push(v);
  }
  return out;
}
