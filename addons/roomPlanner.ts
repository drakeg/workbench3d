import type { AddOn, WorkbenchAPI } from '../src/plugins/api';
import type { Group } from '../src/core/document';
import {
  addOpening, insertRoom, isRoomWall, resizeRoom, roomOf, roomSize, updateOpening, validRoomSize, wallOpenings, type Opening,
} from '../src/core/room';

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));

function selected(api: WorkbenchAPI): Group | null {
  return api.selection().groups[0] ?? api.context();
}

function selectedWall(api: WorkbenchAPI): Group | null {
  for (let g = selected(api); g; g = g.parent) if (isRoomWall(g)) return g;
  return null;
}

function besideModel(api: WorkbenchAPI): [number, number, number] {
  const b = api.doc.bounds();
  return b.isEmpty() ? [0, 0, 0] : [b.max.x + 48, b.min.y, 0];
}

const describe = (o: Opening) => `${o.kind === 'door' ? 'Door' : 'Window'} #${o.id}: ${o.width} × ${o.height} at ${o.offset}${o.kind === 'window' ? `, sill ${o.sill}` : ''}`;

const roomPlanner: AddOn = {
  id: 'workbench.room-planner',
  name: 'Room Planner',
  version: '1.0.0',
  description: 'Rooms with wall thickness, doors and windows, all set by typed dimensions.',
  activate(api) {
    const sizeFields = (s: { length: number; width: number; height: number; thickness: number }) => [
      { name: 'length', label: 'Inside length (X)', type: 'length' as const, value: s.length, min: 0 },
      { name: 'width', label: 'Inside width (Y)', type: 'length' as const, value: s.width, min: 0 },
      { name: 'height', label: 'Wall height', type: 'length' as const, value: s.height, min: 0 },
      { name: 'thickness', label: 'Wall thickness', type: 'length' as const, value: s.thickness, min: 0 },
    ];
    const readSize = (v: Record<string, unknown>) => ({ length: num(v.length), width: num(v.width), height: num(v.height), thickness: num(v.thickness) });

    api.registerCommand({
      id: 'room-planner.insert-room',
      label: 'Insert Room…',
      run: async () => {
        const v = await api.ui.form('Insert room', sizeFields({ length: 144, width: 120, height: 96, thickness: 4.5 }), 'Insert');
        if (!v) return;
        const s = readSize(v);
        const err = validRoomSize(s);
        if (err) return api.ui.toast(err, 'error');
        const room = api.transact('Insert Room', () => insertRoom(api.doc, s, { parent: api.context(), origin: besideModel(api) }));
        api.setSelection({ groups: [room.id] });
        api.zoomExtents();
        api.ui.toast('Room inserted. Select a wall to add doors and windows; Edit Room… changes its size.');
      },
    });

    api.registerCommand({
      id: 'room-planner.edit-room',
      label: 'Edit Room…',
      run: async () => {
        const room = roomOf(selected(api));
        const s = room && roomSize(room);
        if (!room || !s) return api.ui.toast('Select a room or one of its walls first.', 'error');
        const v = await api.ui.form(`Edit ${room.name}`, sizeFields(s), 'Apply');
        if (!v) return;
        const next = readSize(v);
        const err = validRoomSize(next);
        if (err) return api.ui.toast(err, 'error');
        const dropped = api.transact('Edit Room', () => resizeRoom(room, next));
        if (dropped.length) api.ui.toast(`Removed ${dropped.length} opening(s) that no longer fit: ${dropped.map(describe).join('; ')}. Undo to get them back.`, 'error');
      },
    });

    const addOpeningCommand = (kind: 'door' | 'window') => async () => {
      const wall = selectedWall(api);
      if (!wall) return api.ui.toast('Select a room wall first.', 'error');
      const d = kind === 'door' ? { width: 32, height: 80, sill: 0 } : { width: 36, height: 48, sill: 36 };
      const v = await api.ui.form(`Add ${kind} — ${wall.name}`, [
        { name: 'offset', label: 'From inside start corner', type: 'length', value: 12, min: 0 },
        { name: 'width', label: 'Width', type: 'length', value: d.width, min: 0 },
        { name: 'height', label: 'Height', type: 'length', value: d.height, min: 0 },
        ...(kind === 'window' ? [{ name: 'sill', label: 'Sill height above floor', type: 'length' as const, value: d.sill, min: 0 }] : []),
      ], 'Add');
      if (!v) return;
      try {
        api.transact(kind === 'door' ? 'Add Door' : 'Add Window', () =>
          addOpening(wall, { kind, offset: num(v.offset), width: num(v.width), height: num(v.height), sill: kind === 'door' ? 0 : num(v.sill) }));
      } catch (e) {
        api.ui.toast((e as Error).message, 'error');
      }
    };
    api.registerCommand({ id: 'room-planner.add-door', label: 'Add Door…', run: addOpeningCommand('door') });
    api.registerCommand({ id: 'room-planner.add-window', label: 'Add Window…', run: addOpeningCommand('window') });

    api.registerCommand({
      id: 'room-planner.edit-opening',
      label: 'Edit Door or Window…',
      run: async () => {
        const wall = selectedWall(api);
        if (!wall) return api.ui.toast('Select a room wall first.', 'error');
        const ops = wallOpenings(wall);
        if (!ops.length) return api.ui.toast('This wall has no doors or windows yet.', 'error');
        const pick = ops.length === 1 ? { id: String(ops[0].id) } : await api.ui.form(`Openings — ${wall.name}`, [
          { name: 'id', label: 'Opening', type: 'select', value: String(ops[0].id), options: ops.map((o) => ({ value: String(o.id), label: describe(o) })) },
        ], 'Next');
        if (!pick) return;
        const o = ops.find((x) => String(x.id) === String(pick.id));
        if (!o) return;
        const v = await api.ui.form(describe(o), [
          { name: 'offset', label: 'From inside start corner', type: 'length', value: o.offset, min: 0 },
          { name: 'width', label: 'Width', type: 'length', value: o.width, min: 0 },
          { name: 'height', label: 'Height', type: 'length', value: o.height, min: 0 },
          ...(o.kind === 'window' ? [{ name: 'sill', label: 'Sill height above floor', type: 'length' as const, value: o.sill, min: 0 }] : []),
          { name: 'remove', label: `Remove this ${o.kind}`, type: 'checkbox', value: false },
        ], 'Apply');
        if (!v) return;
        try {
          api.transact(v.remove ? 'Remove Opening' : 'Edit Opening', () =>
            updateOpening(wall, o.id, v.remove ? null : { offset: num(v.offset), width: num(v.width), height: num(v.height), ...(o.kind === 'window' ? { sill: num(v.sill) } : {}) }));
        } catch (e) {
          api.ui.toast((e as Error).message, 'error');
        }
      },
    });
  },
};
export default roomPlanner;
