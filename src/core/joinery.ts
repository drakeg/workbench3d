// Joinery and drilling data: what has to be cut into a part, measured from named reference edges.
//
// A part carries its operations in `attributes.machining`, so they are saved with the model and the
// Cut List can print them. `size` is the part's size when they were worked out: if the part is
// resized afterwards the list says so instead of printing stale numbers as if they were right.
import { Matrix4, Vector3 } from 'three';
import type { Group, WorkbenchDocument } from './document';
import type { Mesh } from './mesh';
import { type UnitSettings, formatLength } from './units';
import { Box, Point3, boxesOfMesh, solidFromBoxes } from './rectSolid';

export type OpKind = 'dado' | 'rabbet' | 'groove' | 'mortise' | 'tenon' | 'drill';
export const OP_NAMES: Record<OpKind, string> = { dado: 'Dado', rabbet: 'Rabbet', groove: 'Groove', mortise: 'Mortise', tenon: 'Tenon', drill: 'Drill' };

/** One operation. Lengths are inches. */
export interface MachiningOp {
  kind: OpKind;
  /** Where it is cut: "inside face", "both ends". */
  face: string;
  /** Across the cut; for a tenon its thickness; for holes their diameter. */
  width: number;
  /** Into the part; for a tenon how far it sticks out. */
  depth: number;
  /** Along the cut; 0 for holes. */
  length: number;
  /** Runs from edge to edge. */
  through?: boolean;
  /** Reference edge and distance from it to the near side of the cut (to the centre of a hole). */
  from: string;
  offset: number;
  /** Second reference: where along its length the cut starts (first hole's centre). */
  from2?: string;
  offset2?: number;
  /** A row of holes, `spacing` apart, going away from the second reference edge. */
  count?: number;
  spacing?: number;
  /** Clearance already included in the width. */
  fit?: number;
  /** What it is for: "Shelf", "hinge cup". */
  note?: string;
  /** Drilling only: the same holes as positions on the part, for CNC files. */
  pos?: DrillPosition;
}

/** In the part's own axes, measured from the low corner of its bounds. */
export interface DrillPosition {
  /** Centre of the first hole, on the surface. */
  at: Point3;
  /** The way the drill goes, a unit vector. */
  dir: Point3;
  /** From one hole of a row to the next. */
  step?: Point3;
}

const isPoint = (v: unknown): v is Point3 => Array.isArray(v) && v.length === 3 && v.every(num);
function readPosition(v: unknown, row: boolean): DrillPosition | undefined {
  if (!isRecord(v) || !isPoint(v.at) || !isPoint(v.dir) || Math.abs(Math.hypot(...v.dir) - 1) > 1e-3) return undefined;
  if (row && !isPoint(v.step)) return undefined;
  return { at: v.at, dir: v.dir, ...(row ? { step: v.step as Point3 } : {}) };
}

/** Operations as text, to tell whether two parts are worked the same. Positions are left out: they repeat the measurements. */
export const opsKey = (ops: readonly MachiningOp[]): string => JSON.stringify(ops, (k, v) => (k === 'pos' ? undefined : v));

export interface Machining {
  /** The part's own size when the operations were worked out. */
  size: Point3;
  ops: MachiningOp[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v.slice(0, 120) : undefined);

/** Read a part's operations from its attributes, dropping anything damaged. */
export function readMachining(value: unknown): Machining | null {
  if (!isRecord(value) || !Array.isArray(value.ops) || !Array.isArray(value.size) || value.size.length !== 3 || !value.size.every(num)) return null;
  const ops: MachiningOp[] = [];
  for (const o of value.ops.slice(0, 500)) {
    if (!isRecord(o) || typeof o.kind !== 'string' || !Object.hasOwn(OP_NAMES, o.kind)) continue;
    const [face, from] = [text(o.face), text(o.from)];
    if (!face || !from || !num(o.width) || o.width <= 0 || !num(o.depth) || o.depth <= 0 || !num(o.length) || o.length < 0 || !num(o.offset)) continue;
    const from2 = text(o.from2);
    const pos = o.kind === 'drill' ? readPosition(o.pos, num(o.count) && o.count > 1) : undefined;
    const row = num(o.count) && Number.isInteger(o.count) && o.count > 1 && num(o.spacing) && o.spacing > 0;
    ops.push({
      kind: o.kind as OpKind, face, width: o.width, depth: o.depth, length: o.length, from, offset: o.offset,
      ...(o.through === true ? { through: true } : {}),
      ...(from2 && num(o.offset2) ? { from2, offset2: o.offset2 } : {}),
      ...(row ? { count: o.count as number, spacing: o.spacing as number } : {}),
      ...(num(o.fit) && o.fit > 0 ? { fit: o.fit } : {}),
      ...(text(o.note) ? { note: text(o.note) } : {}),
      ...(pos ? { pos } : {}),
    });
  }
  return ops.length ? { size: value.size as Point3, ops } : null;
}

/** Whether the part still has the size its operations were worked out for. */
export function machiningIsCurrent(m: Machining, mesh: Mesh): boolean {
  const s = mesh.bounds().getSize(new Vector3()).toArray();
  return s.every((v, i) => Math.abs(v - m.size[i]) < 1e-3);
}

/**
 * A length to cut or drill to: exact to 1/64" or 0.1 mm whatever the display precision, because a
 * joint rounded to 1/16" doesn't fit. Sizes off the 1/64" grid are decimals (37 mm is 1.457").
 */
export function shopLength(inches: number, units: UnitSettings): string {
  if (units.system === 'metric') return `${Math.round(inches * 254) / 10} mm`;
  if (Math.abs(inches * 64 - Math.round(inches * 64)) < 1e-6) return formatLength(inches, { ...units, fraction: 64 });
  return `${Math.round(inches * 1000) / 1000}"`;
}

/** Drill sizes and the 32 mm system are whole millimetres, whatever units the model uses. */
export function drillSize(inches: number, fmt: (n: number) => string): string {
  const mm = inches * 25.4;
  return Math.abs(mm - Math.round(mm)) < 0.01 ? `${Math.round(mm)} mm` : fmt(inches);
}

/** One operation as a line of text, the same on screen and in the PDF. */
export function describeOp(o: MachiningOp, fmt: (n: number) => string): string {
  const at = `${fmt(o.offset)} from ${o.from}${o.from2 && !(o.through && !o.offset2) ? `, ${fmt(o.offset2!)} from ${o.from2}` : ''}`;
  const tail = o.note ? ` (${o.note})` : '';
  if (o.kind === 'drill') {
    const n = o.count ?? 1;
    const row = n > 1 ? `, ${n} holes ${drillSize(o.spacing!, fmt)} apart` : '';
    return `Drill ${drillSize(o.width, fmt)} × ${drillSize(o.depth, fmt)} deep, ${o.face}: centre ${at}${row}${tail}`;
  }
  if (o.kind === 'tenon') return `Tenon ${fmt(o.width)} thick × ${fmt(o.length)} wide × ${fmt(o.depth)} long, ${o.face}: ${at}${tail}`;
  const run = o.through ? 'edge to edge' : `${fmt(o.length)} long`;
  return `${OP_NAMES[o.kind]} ${fmt(o.width)} wide × ${fmt(o.depth)} deep, ${run}, ${o.face}: ${at}${o.fit ? `, includes ${fmt(o.fit)} clearance` : ''}${tail}`;
}

/** Holes on one part: rows count every hole. */
export const holeCount = (ops: readonly MachiningOp[]): number => ops.reduce((n, o) => n + (o.kind === 'drill' ? o.count ?? 1 : 0), 0);

// ---------- joining two parts ----------

export type JointKind = 'dado' | 'mortise' | 'dowel';

export interface JointSpec {
  kind: JointKind;
  /** Dado depth, tenon length, or how far a dowel goes into each part. */
  depth: number;
  /** Added to the width of a dado or mortise so the parts go together. */
  fit: number;
  /** Tenon thickness (mortise), or dowel diameter. */
  thickness: number;
  /** Tenon: cut back from each edge of its part. */
  shoulder: number;
  /** Dowels in the joint. */
  count: number;
}

/** Extra mortise and dowel-hole depth, for glue. */
export const GLUE_SPACE = 1 / 16;
const EPS = 1e-4;

export function defaultJoint(kind: JointKind): JointSpec {
  const base = { kind, fit: 1 / 64, thickness: 0.25, shoulder: 0.5, count: 2 };
  if (kind === 'dado') return { ...base, depth: 0.25 };
  if (kind === 'mortise') return { ...base, depth: 1, fit: 0 };
  return { ...base, depth: 1, thickness: 0.375, fit: 0 };
}

export interface Contact {
  /** The part that is cut into, and the one whose end or edge meets it. */
  host: Group;
  part: Group;
  /** Axis of `host` the parts meet along, and which side of the host. */
  axis: number;
  side: 1 | -1;
  /** `part`'s box in the host's axes. */
  box: Box;
  /** Turns the part's own axes into the host's. */
  toHost: Matrix4;
}

const localBox = (g: Group): Box => {
  const b = g.mesh.bounds();
  return { min: b.min.toArray(), max: b.max.toArray() };
};

/** Only turns by 90° and moves: no slant, no scale. */
function isSquare(m: Matrix4): boolean {
  const e = m.elements;
  for (let c = 0; c < 3; c++) {
    const col = [e[c * 4], e[c * 4 + 1], e[c * 4 + 2]].map(Math.abs).sort((a, b) => a - b);
    if (col[0] > 1e-6 || col[1] > 1e-6 || Math.abs(col[2] - 1) > 1e-6) return false;
  }
  return true;
}

function transformBox(b: Box, m: Matrix4): Box {
  const [p, q] = [new Vector3(...b.min).applyMatrix4(m).toArray(), new Vector3(...b.max).applyMatrix4(m).toArray()];
  return { min: p.map((v, i) => Math.min(v, q[i])) as Point3, max: p.map((v, i) => Math.max(v, q[i])) as Point3 };
}

/** How two parts touch, and which one is cut into. Throws a readable reason when they can't be joined. */
export function findContact(a: Group, b: Group): Contact {
  for (const g of [a, b]) {
    if (!g.mesh.faces.size || g.children.length) throw new Error(`“${g.name}” isn’t a single part. Open the assembly and select the two parts inside it.`);
  }
  const tries: (Contact & { score: number })[] = [];
  for (const [host, part] of [[a, b], [b, a]]) {
    const toHost = host.worldMatrix().invert().multiply(part.worldMatrix());
    if (!isSquare(toHost)) throw new Error('Joints need two parts that are square to each other and not scaled.');
    const h = localBox(host);
    const p = transformBox(localBox(part), toHost);
    for (let axis = 0; axis < 3; axis++) for (const side of [1, -1] as const) {
      const gap = side > 0 ? p.min[axis] - h.max[axis] : h.min[axis] - p.max[axis];
      if (Math.abs(gap) > EPS) continue;
      if (![0, 1, 2].every((i) => i === axis || Math.min(p.max[i], h.max[i]) - Math.max(p.min[i], h.min[i]) > EPS)) continue;
      // the part is the one that meets the joint end-on: long in that direction for its size
      const reach = (x: Box) => (x.max[axis] - x.min[axis]) / Math.max(...x.max.map((v, i) => v - x.min[i]));
      tries.push({ host, part, axis, side, box: p, toHost, score: reach(p) - reach(h) });
    }
  }
  if (!tries.length) throw new Error('The two parts need to touch, face to face. Move one against the other first.');
  tries.sort((x, y) => y.score - x.score);
  const { score: _score, ...best } = tries[0];
  return best;
}

/** What a side of a part is called where it stands in the model. */
function sideName(g: Group, axis: number, side: number): string {
  const d = new Vector3().setComponent(axis, side).transformDirection(g.worldMatrix()).toArray();
  const i = d.reduce((m, v, k) => (Math.abs(v) > Math.abs(d[m]) ? k : m), 0);
  return [['left', 'right'], ['front', 'back'], ['bottom', 'top']][i][d[i] > 0 ? 1 : 0];
}

export interface JointResult {
  host: string;
  part: string;
  /** Things to check that don't stop the joint being cut. */
  warnings: string[];
}

/**
 * Cut a joint where two parts touch: the geometry of both and their machining data. A dado or tenon
 * makes the part longer by its depth, so the cut list gives the length to cut. Dowel holes are data
 * only. Call inside a transaction.
 */
export function addJoint(doc: WorkbenchDocument, a: Group, b: Group, spec: JointSpec): JointResult {
  const c = findContact(a, b);
  const { host, part, axis, side, box } = c;
  for (const [k, v] of Object.entries({ depth: spec.depth, ...(spec.kind === 'dado' ? {} : { thickness: spec.thickness }) }))
    if (!num(v) || v <= 0) throw new Error(`Joint ${k} must be more than 0.`);
  if (!num(spec.fit) || spec.fit < 0 || spec.fit > 0.125) throw new Error('Fit clearance must be between 0 and 1/8".');
  const h = localBox(host);
  const hostDepth = h.max[axis] - h.min[axis];
  const lo = [0, 1, 2].map((i) => Math.max(box.min[i], h.min[i]));
  const hi = [0, 1, 2].map((i) => Math.min(box.max[i], h.max[i]));
  const others = [0, 1, 2].filter((i) => i !== axis);
  // across the joint: the part's thin way; along it: the other
  const [across, along] = box.max[others[0]] - box.min[others[0]] <= box.max[others[1]] - box.min[others[1]] ? others : [others[1], others[0]];
  const thick = box.max[across] - box.min[across];
  const surface = side > 0 ? h.max[axis] : h.min[axis];
  const into = (d: number): [number, number] => (side > 0 ? [surface - d, surface] : [surface, surface + d]);
  const slab = (d: [number, number], x: [number, number], y: [number, number]): Box => {
    const out: Box = { min: [0, 0, 0], max: [0, 0, 0] };
    for (const [i, r] of [[axis, d], [across, x], [along, y]] as const) [out.min[i], out.max[i]] = r;
    return out;
  };
  const warnings: string[] = [];
  const face = `${sideName(host, axis, side)} face`;
  const edgeA = `${sideName(host, across, -1)} edge`;
  const edgeB = `${sideName(host, along, -1)} edge`;
  const hostOps: MachiningOp[] = [];
  const partOps: MachiningOp[] = [];
  const cuts: Box[] = [];
  let tongue: Box | null = null;
  // names on the part, in its own axes
  const toPart = c.toHost.clone().invert();
  const partAxis = (i: number) => {
    const d = new Vector3().setComponent(i, 1).transformDirection(toPart).toArray();
    const k = d.findIndex((v) => Math.abs(v) > 0.5);
    return [k, Math.sign(d[k])] as const;
  };
  const partSide = (i: number, s: number) => {
    const [k, sign] = partAxis(i);
    return sideName(part, k, s * sign);
  };
  const endName = `${partSide(axis, -side)} end`;

  if (spec.kind === 'dado') {
    if (spec.depth >= hostDepth - EPS) throw new Error('The dado is as deep as the part it is cut into.');
    if (spec.depth > hostDepth / 2 + EPS) warnings.push(`The dado is deeper than half of “${host.name}”.`);
    if (box.min[across] < h.min[across] - EPS || box.max[across] > h.max[across] + EPS) throw new Error(`“${part.name}” hangs past the edge of “${host.name}”, so it can’t sit in a dado.`);
    const atLow = box.min[across] - h.min[across] < EPS;
    const atHigh = h.max[across] - box.max[across] < EPS;
    // at an edge of the host it is a rabbet: the clearance goes on the open side only
    const x: [number, number] = atLow ? [h.min[across], Math.min(h.max[across], box.max[across] + spec.fit)]
      : atHigh ? [box.min[across] - spec.fit, h.max[across]]
      : [box.min[across] - spec.fit / 2, box.max[across] + spec.fit / 2];
    const y: [number, number] = [lo[along], hi[along]];
    const through = y[0] - h.min[along] < EPS && h.max[along] - y[1] < EPS;
    if (box.min[along] < h.min[along] - EPS || box.max[along] > h.max[along] + EPS) throw new Error(`“${part.name}” is wider than “${host.name}”. Trim it before cutting the dado.`);
    cuts.push(slab(into(spec.depth), x, y));
    tongue = slab(into(spec.depth), [box.min[across], box.max[across]], y);
    hostOps.push({
      kind: atLow || atHigh ? 'rabbet' : 'dado', face, width: x[1] - x[0], depth: spec.depth, length: y[1] - y[0],
      from: edgeA, offset: x[0] - h.min[across], from2: edgeB, offset2: y[0] - h.min[along],
      ...(through ? { through } : {}), ...(spec.fit ? { fit: spec.fit } : {}), note: part.name,
    });
  } else if (spec.kind === 'mortise') {
    const w = box.max[along] - box.min[along] - 2 * spec.shoulder;
    if (!num(spec.shoulder) || spec.shoulder < 0) throw new Error('Tenon shoulders can’t be negative.');
    if (w < 0.5) throw new Error('The shoulders leave less than 1/2" of tenon.');
    if (spec.thickness > thick - 0.125 + EPS) throw new Error('The tenon must be at least 1/8" thinner than its part.');
    if (spec.depth + GLUE_SPACE > hostDepth - 0.125 + EPS) throw new Error(`The mortise would come within 1/8" of the far side of “${host.name}”. Use a shorter tenon.`);
    const mid = (box.min[across] + box.max[across]) / 2;
    const x: [number, number] = [mid - spec.thickness / 2, mid + spec.thickness / 2];
    const y: [number, number] = [box.min[along] + spec.shoulder, box.max[along] - spec.shoulder];
    if (x[0] < h.min[across] - EPS || x[1] > h.max[across] + EPS || y[0] < h.min[along] - EPS || y[1] > h.max[along] + EPS) throw new Error(`The mortise would run off “${host.name}”.`);
    const f = spec.fit / 2;
    const [mx, my]: [number, number][] = [[x[0] - f, x[1] + f], [y[0] - f, y[1] + f]];
    if (Math.min(mx[0] - h.min[across], h.max[across] - mx[1]) < 3 / 16 - EPS) warnings.push('Less than 3/16" of wood is left beside the mortise.');
    if (Math.min(my[0] - h.min[along], h.max[along] - my[1]) < 0.25 - EPS) warnings.push('Less than 1/4" of wood is left at the end of the mortise.');
    if (spec.depth < 3 * spec.thickness) warnings.push('The tenon is shorter than 3 times its thickness.');
    cuts.push(slab(into(spec.depth + GLUE_SPACE), mx, my));
    tongue = slab(into(spec.depth), x, y);
    hostOps.push({
      kind: 'mortise', face, width: mx[1] - mx[0], depth: spec.depth + GLUE_SPACE, length: my[1] - my[0],
      from: edgeA, offset: mx[0] - h.min[across], from2: edgeB, offset2: my[0] - h.min[along],
      ...(spec.fit ? { fit: spec.fit } : {}), note: part.name,
    });
    partOps.push({
      kind: 'tenon', face: endName, width: spec.thickness, depth: spec.depth, length: w,
      from: `${partSide(across, -1)} face`, offset: x[0] - box.min[across], from2: `${partSide(along, -1)} edge`, offset2: spec.shoulder, note: host.name,
    });
  } else {
    if (!Number.isInteger(spec.count) || spec.count < 1 || spec.count > 50) throw new Error('Use between 1 and 50 dowels.');
    const room = Math.min(thick, h.max[across] - h.min[across]);
    if (spec.thickness > room - 0.125 + EPS) throw new Error('The dowel must be at least 1/8" thinner than the parts.');
    const hole = spec.depth + GLUE_SPACE;
    if (hole > hostDepth - 0.125 + EPS) throw new Error(`The dowel holes would come within 1/8" of the far side of “${host.name}”. Use a shorter dowel.`);
    if (hole > box.max[axis] - box.min[axis] - 0.125) throw new Error(`“${part.name}” is too short for these dowels.`);
    const x = (lo[across] + hi[across]) / 2;
    const width = hi[along] - lo[along];
    // ends a quarter of the spacing group in, never closer than 3/4" where there is room
    const inset = spec.count === 1 ? width / 2 : Math.min(Math.max(0.75, width / (2 * spec.count)), width / 4);
    const spacing = spec.count === 1 ? 0 : (width - 2 * inset) / (spec.count - 1);
    if (spec.count > 1 && spacing < 2 * spec.thickness) throw new Error('The dowels are too close together. Use fewer or thinner dowels.');
    if (inset < spec.thickness) warnings.push('A dowel is close to the edge of the part.');
    const row = { width: spec.thickness, depth: hole, length: 0, ...(spec.count > 1 ? { count: spec.count, spacing } : {}) };
    // the first hole, the way into the host, and the way along the row, in the host's axes
    const [first, into1, step] = [new Vector3(), new Vector3().setComponent(axis, -side), new Vector3().setComponent(along, spacing)];
    first.setComponent(axis, surface).setComponent(across, x).setComponent(along, lo[along] + inset);
    const position = (p: Vector3, d: Vector3, s: Vector3, low: Point3): DrillPosition => ({
      at: p.toArray().map((v, i) => v - low[i]) as Point3, dir: d.toArray().map((v) => Math.round(v) + 0) as Point3, ...(spec.count > 1 ? { step: s.toArray() } : {}),
    });
    const turn = (v: Vector3) => v.applyMatrix4(toPart).sub(new Vector3().applyMatrix4(toPart));
    const onHost = position(first, into1, step, h.min);
    const onPart = position(first.clone().applyMatrix4(toPart), turn(into1.clone().negate()), turn(step.clone()), localBox(part).min);
    hostOps.push({ kind: 'drill', face, ...row, from: edgeA, offset: x - h.min[across], from2: edgeB, offset2: lo[along] + inset - h.min[along], note: `dowels to ${part.name}`, pos: onHost });
    partOps.push({ kind: 'drill', face: endName, ...row, from: `${partSide(across, -1)} face`, offset: x - box.min[across], from2: `${partSide(along, -1)} edge`, offset2: lo[along] + inset - box.min[along], note: `dowels to ${host.name}`, pos: onPart });
  }

  // a joint belongs to this copy only, not to every copy of the component
  for (const g of [host, part]) if (g.componentId != null && doc.instances(g.componentId).length > 1) {
    const name = g.name;
    doc.makeUnique(g)!.name = name;
  }
  const color = (g: Group) => [...g.mesh.faces.values()][0]?.color;
  let grew: Point3 = [0, 0, 0];
  if (cuts.length) {
    const solid = boxesOfMesh(host.mesh);
    if (!solid) throw new Error(`“${host.name}” has slanted or open faces, so the joint can’t be cut into it.`);
    host.mesh = solidFromBoxes(solid, cuts, color(host));
  }
  if (tongue) {
    const solid = boxesOfMesh(part.mesh);
    if (!solid) throw new Error(`“${part.name}” has slanted or open faces, so the joint can’t be cut on it.`);
    const was = localBox(part).min;
    part.mesh = solidFromBoxes([...solid, transformBox(tongue, toPart)], [], color(part));
    const now = localBox(part).min;
    grew = was.map((v, i) => v - now[i]) as Point3;
  }
  for (const [g, ops] of [[host, hostOps], [part, partOps]] as const) {
    const old = readMachining(g.attributes.machining)?.ops ?? [];
    // the part grew at one end, so distances measured from that end have moved: keep them true
    const grown = g === part && tongue ? old.map((o) => shiftOp(o, partSide(axis, -side), spec.depth, grew)) : old;
    const all = [...grown, ...ops];
    if (all.length) g.attributes = { ...g.attributes, machining: { size: g.mesh.bounds().getSize(new Vector3()).toArray(), ops: all } };
    const outer = doc.componentOf(g.parent);
    if (outer) doc.syncComponent(outer);
  }
  return { host: host.name, part: part.name, warnings };
}

/** Distances from an end that moved out by `by`; `low` is how far the low corner moved. */
function shiftOp(o: MachiningOp, end: string, by: number, low: Point3): MachiningOp {
  const on = (ref?: string) => ref?.split(' ')[0] === end;
  return { ...o, ...(o.pos ? { pos: { ...o.pos, at: o.pos.at.map((v, i) => v + low[i]) as Point3 } } : {}), ...(on(o.from) ? { offset: o.offset + by } : {}), ...(on(o.from2) ? { offset2: o.offset2! + by } : {}), ...(o.through && (on(o.from2) || on(o.from)) ? { through: undefined } : {}) };
}
