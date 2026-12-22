import { Matrix4, Vector3 } from 'three';
import { Group, WorkbenchDocument } from './document';
import { Mesh } from './mesh';

/**
 * Rooms: a floor and four walls with thickness, plus door and window openings, all editable by
 * typed dimensions. The interior spans x ∈ [0, length], y ∈ [0, width], floor top at z = 0 (inches).
 *
 * Each wall is its own group, built in a local frame: x runs along the wall, the interior face is
 * y = 0 and the wall extends to y = -thickness, z is up. The south and north walls run the full
 * outside length and cover the corners; the east and west walls fit between them. The eight box
 * corners are created first, in a fixed order, so their vertex ids survive rebuilds and attached
 * dimensions keep following them.
 */

export type WallSide = 'south' | 'east' | 'north' | 'west';
export const WALL_SIDES: readonly WallSide[] = ['south', 'east', 'north', 'west'];

export interface RoomSize {
  /** Interior length along X. */
  length: number;
  /** Interior width along Y. */
  width: number;
  /** Wall height above the floor. */
  height: number;
  /** Wall thickness. */
  thickness: number;
}

export interface Opening {
  id: number;
  kind: 'door' | 'window';
  /** Distance from the wall's inside start corner to the opening's near edge. */
  offset: number;
  width: number;
  height: number;
  /** Height of the bottom of the opening above the floor; always 0 for doors. */
  sill: number;
}

export const ROOM_ATTR = 'room';
export const WALL_ATTR = 'roomWall';
const FLOOR_THICKNESS = 0.75;
const WALL_COLOR = '#ece8e1';
const FLOOR_COLOR = '#cdb79a';
/** Minimum solid wall between openings, at the ends and above an opening. */
export const MIN_WALL = 1;

interface WallAttr {
  side: WallSide;
  openings: Opening[];
}

const finitePos = (n: number) => Number.isFinite(n) && n > 0;

export function validRoomSize(s: RoomSize): string | null {
  if (![s.length, s.width, s.height, s.thickness].every(finitePos)) return 'Length, width, height and wall thickness must be greater than zero.';
  if (s.thickness * 2 >= Math.min(s.length, s.width)) return 'Walls are too thick for a room this small.';
  if (Math.max(s.length, s.width, s.height) > 12_000) return 'Rooms are limited to 1,000 ft on a side.';
  return null;
}

export function roomSize(room: Group): RoomSize | null {
  const a = room.attributes[ROOM_ATTR];
  if (typeof a !== 'object' || a === null) return null;
  const r = a as Record<string, unknown>;
  const s = { length: Number(r.length), width: Number(r.width), height: Number(r.height), thickness: Number(r.thickness) };
  return validRoomSize(s) ? null : s;
}

function wallAttr(wall: Group): WallAttr | null {
  const a = wall.attributes[WALL_ATTR];
  if (typeof a !== 'object' || a === null) return null;
  const w = a as Partial<WallAttr>;
  if (!w.side || !WALL_SIDES.includes(w.side) || !Array.isArray(w.openings)) return null;
  return w as WallAttr;
}

export const isRoom = (g: Group) => roomSize(g) !== null;
export const isRoomWall = (g: Group) => wallAttr(g) !== null;
export const wallOpenings = (wall: Group): Opening[] => (wallAttr(wall)?.openings ?? []).map((o) => ({ ...o }));

/** The room a group belongs to (itself, a wall, or anything inside the room). */
export function roomOf(g: Group | null): Group | null {
  for (let x = g; x; x = x.parent) if (isRoom(x)) return x;
  return null;
}

/** Wall length in its own frame, and the stretch of it that faces the room (where openings go). */
export function wallSpan(side: WallSide, s: RoomSize): { length: number; start: number; end: number } {
  const t = s.thickness;
  if (side === 'south' || side === 'north') return { length: s.length + 2 * t, start: t, end: t + s.length };
  return { length: s.width, start: 0, end: s.width };
}

function wallMatrix(side: WallSide, s: RoomSize): Matrix4 {
  const t = s.thickness;
  const rot = new Matrix4();
  const at = new Vector3();
  switch (side) {
    case 'south':
      at.set(-t, 0, 0);
      break;
    case 'north':
      rot.makeRotationZ(Math.PI);
      at.set(s.length + t, s.width, 0);
      break;
    case 'west':
      rot.makeRotationZ(-Math.PI / 2);
      at.set(0, s.width, 0);
      break;
    case 'east':
      rot.makeRotationZ(Math.PI / 2);
      at.set(s.length, 0, 0);
      break;
  }
  // round the rotation so walls sit exactly on the grid
  const e = rot.elements;
  for (let i = 0; i < 16; i++) e[i] = Math.round(e[i] * 1e9) / 1e9;
  return new Matrix4().makeTranslation(at.x, at.y, at.z).multiply(rot);
}

/** Problems with a set of openings on one wall, or null if they fit. */
export function validateOpenings(side: WallSide, s: RoomSize, openings: readonly Opening[]): string | null {
  const span = wallSpan(side, s);
  const sorted = [...openings].sort((a, b) => a.offset - b.offset);
  let prevEnd = -Infinity;
  for (const o of sorted) {
    const name = o.kind === 'door' ? 'Door' : 'Window';
    if (![o.width, o.height].every(finitePos) || !Number.isFinite(o.offset) || o.offset < 0 || !Number.isFinite(o.sill) || o.sill < 0) {
      return `${name} width and height must be greater than zero, and its position can't be negative.`;
    }
    if (o.kind === 'door' && o.sill !== 0) return 'Doors start at the floor.';
    if (o.kind === 'window' && o.sill < MIN_WALL) return `Window sill must be at least ${MIN_WALL} in above the floor.`;
    const x0 = span.start + o.offset;
    const x1 = x0 + o.width;
    if (o.offset < MIN_WALL || x1 > span.end - MIN_WALL) return `${name} doesn't fit: keep it at least ${MIN_WALL} in from each inside corner.`;
    if (o.sill + o.height > s.height - MIN_WALL) return `${name} is too tall for a ${s.height} in wall.`;
    if (x0 < prevEnd + MIN_WALL) return 'Openings overlap or are too close together.';
    prevEnd = x1;
  }
  return null;
}

/** Build a planar face, wound so its normal points `outward`. */
function face(m: Mesh, pts: Vector3[], outward: Vector3, color: string, holes: Vector3[][] = []): void {
  const ids = pts.map((p) => m.vertexAt(p));
  const n = new Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  if (n.dot(outward) < 0) ids.reverse();
  m.addFace(ids, holes.map((h) => h.map((p) => m.vertexAt(p))), color);
}

/** Solid wall mesh with through-openings, in the wall's local frame. */
export function buildWallMesh(length: number, height: number, t: number, start: number, openings: readonly Opening[]): Mesh {
  const m = new Mesh();
  const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
  // stable corner ids first: interior bottom/top then exterior bottom/top
  for (const [x, y, z] of [[0, 0, 0], [length, 0, 0], [length, 0, height], [0, 0, height], [0, -t, 0], [length, -t, 0], [length, -t, height], [0, -t, height]]) m.vertexAt(V(x, y, z));
  const ops = [...openings].sort((a, b) => a.offset - b.offset).map((o) => ({ x0: start + o.offset, x1: start + o.offset + o.width, z0: o.sill, z1: o.sill + o.height, door: o.kind === 'door' }));
  const doors = ops.filter((o) => o.door);
  const windows = ops.filter((o) => !o.door);

  for (const [y, out] of [[0, V(0, 1, 0)], [-t, V(0, -1, 0)]] as const) {
    const outline = [V(0, y, 0)];
    for (const d of doors) outline.push(V(d.x0, y, 0), V(d.x0, y, d.z1), V(d.x1, y, d.z1), V(d.x1, y, 0));
    outline.push(V(length, y, 0), V(length, y, height), V(0, y, height));
    const holes = windows.map((w) => [V(w.x0, y, w.z0), V(w.x1, y, w.z0), V(w.x1, y, w.z1), V(w.x0, y, w.z1)]);
    face(m, outline, out, WALL_COLOR, holes);
  }
  face(m, [V(0, 0, height), V(length, 0, height), V(length, -t, height), V(0, -t, height)], V(0, 0, 1), WALL_COLOR);
  face(m, [V(0, 0, 0), V(0, -t, 0), V(0, -t, height), V(0, 0, height)], V(-1, 0, 0), WALL_COLOR);
  face(m, [V(length, 0, 0), V(length, -t, 0), V(length, -t, height), V(length, 0, height)], V(1, 0, 0), WALL_COLOR);
  let x = 0;
  for (const seg of [...doors.map((d) => [d.x0, d.x1]), [length, length]]) {
    if (seg[0] > x) face(m, [V(x, 0, 0), V(seg[0], 0, 0), V(seg[0], -t, 0), V(x, -t, 0)], V(0, 0, -1), WALL_COLOR);
    x = seg[1];
  }
  for (const o of ops) {
    face(m, [V(o.x0, 0, o.z0), V(o.x0, -t, o.z0), V(o.x0, -t, o.z1), V(o.x0, 0, o.z1)], V(1, 0, 0), WALL_COLOR);
    face(m, [V(o.x1, 0, o.z0), V(o.x1, -t, o.z0), V(o.x1, -t, o.z1), V(o.x1, 0, o.z1)], V(-1, 0, 0), WALL_COLOR);
    face(m, [V(o.x0, 0, o.z1), V(o.x1, 0, o.z1), V(o.x1, -t, o.z1), V(o.x0, -t, o.z1)], V(0, 0, -1), WALL_COLOR);
    if (!o.door) face(m, [V(o.x0, 0, o.z0), V(o.x1, 0, o.z0), V(o.x1, -t, o.z0), V(o.x0, -t, o.z0)], V(0, 0, 1), WALL_COLOR);
  }
  return m;
}

function floorMesh(s: RoomSize): Mesh {
  const m = new Mesh();
  const t = s.thickness;
  const f = m.addPolygon([new Vector3(-t, -t, 0), new Vector3(s.length + t, -t, 0), new Vector3(s.length + t, s.width + t, 0), new Vector3(-t, s.width + t, 0)]);
  if (!f) throw new Error('Invalid floor');
  // the polygon's normal faces up; pushing it down makes the slab below z = 0
  m.pushPull(f.id, m.normal(f).z > 0 ? -FLOOR_THICKNESS : FLOOR_THICKNESS);
  for (const x of m.faces.values()) x.color = FLOOR_COLOR;
  return m;
}

const SIDE_NAME: Record<WallSide, string> = { south: 'South wall', east: 'East wall', north: 'North wall', west: 'West wall' };

function fmt(n: number) {
  return String(Math.round(n * 100) / 100);
}

function rebuildWall(wall: Group, s: RoomSize): void {
  const a = wallAttr(wall)!;
  const span = wallSpan(a.side, s);
  wall.mesh = buildWallMesh(span.length, s.height, s.thickness, span.start, a.openings);
  wall.matrix.copy(wallMatrix(a.side, s));
}

/** Insert a room. Caller wraps this in doc.transact(...). */
export function insertRoom(doc: WorkbenchDocument, s: RoomSize, opts: { parent?: Group; origin?: [number, number, number]; name?: string } = {}): Group {
  const err = validRoomSize(s);
  if (err) throw new Error(err);
  const room = doc.newGroup(opts.name ?? `Room ${fmt(s.length)} × ${fmt(s.width)} in`);
  room.attributes = { [ROOM_ATTR]: { ...s } };
  room.matrix.makeTranslation(...(opts.origin ?? [0, 0, 0]));
  (opts.parent ?? doc.root).add(room);
  const floor = doc.newGroup('Floor');
  floor.mesh = floorMesh(s);
  floor.attributes = { roomFloor: true };
  room.add(floor);
  for (const side of WALL_SIDES) {
    const wall = doc.newGroup(SIDE_NAME[side]);
    wall.attributes = { [WALL_ATTR]: { side, openings: [] } satisfies WallAttr };
    rebuildWall(wall, s);
    room.add(wall);
  }
  return room;
}

export function roomWalls(room: Group): Group[] {
  return room.children.filter(isRoomWall);
}

/**
 * Resize a room. Openings that no longer fit are removed and returned, so the caller can report
 * them. Group ids and wall corner vertex ids are kept. Caller wraps this in doc.transact(...).
 */
export function resizeRoom(room: Group, s: RoomSize): Opening[] {
  const err = validRoomSize(s);
  if (err) throw new Error(err);
  if (!isRoom(room)) throw new Error('Not a room');
  room.attributes = { ...room.attributes, [ROOM_ATTR]: { ...s } };
  if (/^Room [\d.]+ × [\d.]+ in$/.test(room.name)) room.name = `Room ${fmt(s.length)} × ${fmt(s.width)} in`;
  const dropped: Opening[] = [];
  for (const wall of roomWalls(room)) {
    const a = wallAttr(wall)!;
    const keep: Opening[] = [];
    for (const o of [...a.openings].sort((x, y) => x.offset - y.offset)) {
      if (validateOpenings(a.side, s, [...keep, o])) dropped.push(o);
      else keep.push(o);
    }
    a.openings = keep;
    rebuildWall(wall, s);
  }
  const floor = room.children.find((c) => c.attributes.roomFloor);
  if (floor) floor.mesh = floorMesh(s);
  return dropped;
}

function nextOpeningId(room: Group): number {
  let max = 0;
  for (const w of roomWalls(room)) for (const o of wallAttr(w)!.openings) max = Math.max(max, o.id);
  return max + 1;
}

/** Add a door or window to a wall; throws with a readable reason if it doesn't fit. */
export function addOpening(wall: Group, o: Omit<Opening, 'id'>): Opening {
  const room = wall.parent;
  const a = wallAttr(wall);
  const s = room && roomSize(room);
  if (!a || !room || !s) throw new Error('Select a room wall first.');
  const opening: Opening = { ...o, sill: o.kind === 'door' ? 0 : o.sill, id: nextOpeningId(room) };
  const err = validateOpenings(a.side, s, [...a.openings, opening]);
  if (err) throw new Error(err);
  a.openings.push(opening);
  rebuildWall(wall, s);
  return opening;
}

/** Change or remove (patch = null) an opening. Throws if the change doesn't fit. */
export function updateOpening(wall: Group, id: number, patch: Partial<Omit<Opening, 'id' | 'kind'>> | null): void {
  const room = wall.parent;
  const a = wallAttr(wall);
  const s = room && roomSize(room);
  if (!a || !room || !s) throw new Error('Select a room wall first.');
  const i = a.openings.findIndex((o) => o.id === id);
  if (i < 0) throw new Error('That opening no longer exists.');
  const next = patch === null ? a.openings.filter((o) => o.id !== id) : a.openings.map((o) => (o.id === id ? { ...o, ...patch, sill: o.kind === 'door' ? 0 : patch.sill ?? o.sill } : o));
  const err = validateOpenings(a.side, s, next);
  if (err) throw new Error(err);
  a.openings = next;
  rebuildWall(wall, s);
}
