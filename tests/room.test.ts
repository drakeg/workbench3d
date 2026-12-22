import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { WorkbenchDocument, type Group } from '../src/core/document';
import { addOpening, buildWallMesh, insertRoom, resizeRoom, roomWalls, updateOpening, validateOpenings, wallOpenings } from '../src/core/room';

const size = { length: 144, width: 120, height: 96, thickness: 4 };

function worldBox(g: Group): Box3 {
  const b = new Box3();
  const m = g.worldMatrix();
  for (const v of g.mesh.verts.values()) b.expandByPoint(v.clone().applyMatrix4(m));
  return b;
}
const r = (n: number) => Math.round(n * 1e6) / 1e6;
const box = (g: Group) => {
  const b = worldBox(g);
  return [r(b.min.x), r(b.min.y), r(b.min.z), r(b.max.x), r(b.max.y), r(b.max.z)];
};
const wall = (room: Group, name: string) => room.children.find((c) => c.name === name)!;

/** Every edge used by exactly two faces: the wall is a closed solid. */
function closed(g: Group): boolean {
  for (const key of g.mesh.allEdges().keys()) if (g.mesh.facesUsingEdge(key).length !== 2) return false;
  return true;
}
/** Signed volume from outward-wound faces (fan triangulation; faces here are simple). */
function volume(g: Group): number {
  let v = 0;
  for (const f of g.mesh.faces.values()) {
    const area = g.mesh.area(f);
    const n = g.mesh.normal(f);
    const p = g.mesh.v(f.outer[0]);
    v += (area * n.dot(p)) / 3;
  }
  return v;
}

describe('rooms', () => {
  it('builds four walls around the interior with no gaps or overlaps at corners', () => {
    const doc = new WorkbenchDocument();
    const room = doc.transact('room', () => insertRoom(doc, size));
    expect(roomWalls(room).length).toBe(4);
    expect(box(wall(room, 'South wall'))).toEqual([-4, -4, 0, 148, 0, 96]);
    expect(box(wall(room, 'North wall'))).toEqual([-4, 120, 0, 148, 124, 96]);
    expect(box(wall(room, 'West wall'))).toEqual([-4, 0, 0, 0, 120, 96]);
    expect(box(wall(room, 'East wall'))).toEqual([144, 0, 0, 148, 120, 96]);
    expect(box(room.children.find((c) => c.name === 'Floor')!)).toEqual([-4, -4, -0.75, 148, 124, 0]);
    for (const w of roomWalls(room)) expect(closed(w)).toBe(true);
  });

  it('cuts doors and windows through the wall as closed solids', () => {
    const t = 4;
    const plain = buildWallMesh(100, 96, t, 0, []);
    const m = buildWallMesh(100, 96, t, 0, [
      { id: 1, kind: 'door', offset: 10, width: 30, height: 80, sill: 0 },
      { id: 2, kind: 'window', offset: 50, width: 36, height: 40, sill: 30 },
    ]);
    const g = { mesh: m } as Group;
    expect(closed(g)).toBe(true);
    const expected = 100 * 96 * t - 30 * 80 * t - 36 * 40 * t;
    expect(volume(g)).toBeCloseTo(expected, 6);
    expect(volume({ mesh: plain } as Group)).toBeCloseTo(100 * 96 * t, 6);
  });

  it('validates openings with readable reasons', () => {
    const d = { id: 1, kind: 'door' as const, offset: 12, width: 32, height: 80, sill: 0 };
    expect(validateOpenings('east', size, [d])).toBeNull();
    expect(validateOpenings('east', size, [{ ...d, offset: 0 }])).toMatch(/inside corner/);
    expect(validateOpenings('east', size, [{ ...d, offset: 100 }])).toMatch(/doesn't fit/);
    expect(validateOpenings('east', size, [{ ...d, height: 96 }])).toMatch(/too tall/);
    expect(validateOpenings('east', size, [d, { ...d, id: 2, offset: 30 }])).toMatch(/overlap/);
    expect(validateOpenings('east', size, [{ ...d, kind: 'window', sill: 0 }])).toMatch(/sill/);
    expect(validateOpenings('east', size, [{ ...d, width: Number.NaN }])).toMatch(/greater than zero/);
  });

  it('adds, edits and removes openings with undo', () => {
    const doc = new WorkbenchDocument();
    const room = doc.transact('room', () => insertRoom(doc, size));
    const south = wall(room, 'South wall');
    const id = south.id;
    doc.transact('door', () => addOpening(south, { kind: 'door', offset: 12, width: 32, height: 80, sill: 7 }));
    expect(wallOpenings(south)).toEqual([{ id: 1, kind: 'door', offset: 12, width: 32, height: 80, sill: 0 }]);
    expect(() => doc.transact('bad', () => addOpening(south, { kind: 'window', offset: 20, width: 20, height: 20, sill: 30 }))).toThrow(/overlap/);
    expect(wallOpenings(doc.findGroup(id)!).length).toBe(1); // rolled back (restore replaces groups; look up by id)
    doc.transact('move', () => updateOpening(doc.findGroup(id)!, 1, { offset: 40 }));
    expect(wallOpenings(doc.findGroup(id)!)[0].offset).toBe(40);
    doc.transact('remove', () => updateOpening(doc.findGroup(id)!, 1, null));
    expect(wallOpenings(doc.findGroup(id)!)).toEqual([]);
    doc.undo();
    expect(wallOpenings(doc.findGroup(id)!)[0].offset).toBe(40);
    doc.undo();
    expect(wallOpenings(doc.findGroup(id)!)[0].offset).toBe(12);
  });

  it('resizing keeps ids, moves walls and drops only openings that no longer fit', () => {
    const doc = new WorkbenchDocument();
    const room = doc.transact('room', () => insertRoom(doc, size));
    const east = wall(room, 'East wall');
    doc.transact('a', () => addOpening(east, { kind: 'window', offset: 12, width: 30, height: 36, sill: 36 }));
    doc.transact('b', () => addOpening(east, { kind: 'door', offset: 70, width: 32, height: 80, sill: 0 }));
    const dropped = doc.transact('resize', () => resizeRoom(room, { ...size, length: 200, width: 90 }));
    expect(dropped.map((o) => o.id)).toEqual([2]);
    expect(wallOpenings(east).map((o) => o.id)).toEqual([1]);
    expect(box(east)).toEqual([200, 0, 0, 204, 90, 96]);
    expect(doc.findGroup(east.id)).toBe(east);
    expect(room.name).toBe('Room 200 × 90 in');
    expect(() => resizeRoom(room, { ...size, thickness: 100 })).toThrow(/too thick/);
  });

  it('round-trips through save and reopen', () => {
    const doc = new WorkbenchDocument();
    const room = doc.transact('room', () => insertRoom(doc, size));
    doc.transact('w', () => addOpening(wall(room, 'North wall'), { kind: 'window', offset: 20, width: 36, height: 48, sill: 36 }));
    const back = new WorkbenchDocument();
    back.load(doc.serialize());
    const room2 = back.root.children[0];
    expect(wallOpenings(wall(room2, 'North wall'))).toEqual(wallOpenings(wall(room, 'North wall')));
    back.transact('resize', () => resizeRoom(room2, { ...size, height: 108 }));
    expect(box(wall(room2, 'North wall'))[5]).toBe(108);
  });
});

describe('associative dimensions (WB-018)', () => {
  function roomWithDim() {
    const doc = new WorkbenchDocument();
    const room = doc.transact('room', () => insertRoom(doc, size));
    const south = wall(room, 'South wall');
    // interior bottom corners of the south wall: ids 1 and 2 are (0,0,0) and (length,0,0) local
    const ref = (vertex: number) => {
      const p = south.mesh.v(vertex);
      return { group: south.id, vertex, local: [p.x, p.y, p.z] as [number, number, number] };
    };
    const a = south.mesh.v(1).clone().applyMatrix4(south.worldMatrix());
    const b = south.mesh.v(2).clone().applyMatrix4(south.worldMatrix());
    doc.transact('dim', () => doc.dimensions.push({ id: doc.nextItemId++, a: a.toArray() as never, b: b.toArray() as never, offset: [0, -12, 0], refA: ref(1), refB: ref(2) }));
    return { doc, room, south };
  }
  const len = (d: { a: number[]; b: number[] }) => new Vector3(...d.a).distanceTo(new Vector3(...d.b));

  it('follows the room when it is resized, and undo restores it', () => {
    const { doc, room } = roomWithDim();
    expect(len(doc.dimensions[0])).toBe(152);
    doc.transact('resize', () => resizeRoom(room, { ...size, length: 180 }));
    expect(len(doc.dimensions[0])).toBe(188);
    expect(doc.dimensions[0].detached).toBeUndefined();
    doc.undo();
    expect(len(doc.dimensions[0])).toBe(152);
  });

  it('follows a moved group', () => {
    const { doc, room } = roomWithDim();
    doc.transact('move', () => room.matrix.makeTranslation(10, 20, 0));
    expect(doc.dimensions[0].a).toEqual([6, 20, 0]);
  });

  it('is flagged detached, keeping its last position, when its geometry is deleted', () => {
    const { doc, south } = roomWithDim();
    const before = [...doc.dimensions[0].a];
    doc.transact('delete', () => south.parent!.remove(south));
    expect(doc.dimensions[0].detached).toBe(true);
    expect(doc.dimensions[0].a).toEqual(before);
    doc.undo();
    expect(doc.dimensions[0].detached).toBeUndefined();
  });

  it('saves refs, reopens, and drops malformed refs without failing the file', () => {
    const { doc } = roomWithDim();
    const back = new WorkbenchDocument();
    back.load(doc.serialize());
    expect(back.dimensions[0].refA).toEqual(doc.dimensions[0].refA);
    const j = JSON.parse(doc.serialize());
    j.dimensions[0].refA = { group: 'x' };
    j.dimensions[0].refB = { group: 1, vertex: 2, local: [0, 0, 0], extra: 1 };
    back.load(JSON.stringify(j));
    expect(back.dimensions[0].refA).toBeUndefined();
    expect(back.dimensions[0].refB).toBeUndefined();
    expect(back.dimensions[0].a).toEqual(doc.dimensions[0].a);
  });

  it('leaves plain (unattached) dimensions alone', () => {
    const doc = new WorkbenchDocument();
    doc.transact('dim', () => doc.dimensions.push({ id: 1, a: [0, 0, 0], b: [10, 0, 0], offset: [0, 1, 0] }));
    doc.transact('other', () => doc.root.add(doc.newGroup('x')));
    expect(doc.dimensions[0]).toEqual({ id: 1, a: [0, 0, 0], b: [10, 0, 0], offset: [0, 1, 0] });
  });
});
