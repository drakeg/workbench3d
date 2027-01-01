/**
 * Changes the command line and MCP server can make to a model (WB-025). A list of them is one
 * transaction: all are made, or none. Lengths are inches, or text such as `3/4"` or `19mm`.
 *
 * Copies of a component share their contents, as in the app: a change to one's shape, paint,
 * material or contents reaches every copy, unless it is made with `only: true`, which first makes
 * that copy its own component. Moving, turning, naming or hiding a copy affects just that copy.
 */
import { Matrix4, Vector3 } from 'three';
import { Group, WorkbenchDocument } from '../src/core/document';
import { paintFace } from '../src/core/mesh';
import { parseLength } from '../src/core/units';
import { RefusedError } from './files';

export const MAX_OPERATIONS = 500;
const MAX_PARTS = 20_000;
const MAX_LENGTH = 100_000;

type Args = Record<string, unknown>;
interface Context {
  doc: WorkbenchDocument;
  names: Map<string, number>;
  /** How many parts beyond the ones named were changed through shared components. */
  copies: Set<number>;
}
interface Field {
  schema: object;
  about: string;
  optional?: boolean;
}
interface Operation {
  about: string;
  fields: Record<string, Field>;
  run(o: Args, c: Context): Group | void;
}

const refuse = (message: string): never => {
  throw new RefusedError('invalid', message);
};

// ---------- reading values ----------

function length(v: unknown, what: string, doc: WorkbenchDocument): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseLength(v, doc.units) : null;
  if (n === null || !Number.isFinite(n) || Math.abs(n) > MAX_LENGTH) return refuse(`${what} is not a usable length: ${JSON.stringify(v)}`);
  return n;
}
function lengths(v: unknown, what: string, doc: WorkbenchDocument): Vector3 {
  if (!Array.isArray(v) || v.length !== 3) return refuse(`${what} needs three lengths [x, y, z]`);
  const [x, y, z] = v.map((n) => length(n, what, doc));
  return new Vector3(x, y, z);
}
function size(v: unknown, doc: WorkbenchDocument): Vector3 {
  const s = lengths(v, 'size', doc);
  if (Math.min(s.x, s.y, s.z) < 1 / 1024) refuse('every size must be more than zero');
  return s;
}
function text(v: unknown, what: string, max = 200): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) return refuse(`${what} must be text of 1 to ${max} characters`);
  return v.trim();
}
const colour = (v: unknown): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : refuse('color must look like #c8a064'));
const flag = (v: unknown, what: string): boolean => (typeof v === 'boolean' ? v : refuse(`${what} must be true or false`));

function part(v: unknown, c: Context, what = 'id'): Group {
  const id = typeof v === 'string' && v.startsWith('$') ? c.names.get(v.slice(1)) : v;
  const g = typeof id === 'number' ? c.doc.findGroup(id) : undefined;
  if (!g || g === c.doc.root) return refuse(`${what}: there is no part ${JSON.stringify(v)}`);
  // every operation changes the part it names, so a locked one is refused whatever is asked
  const lock = c.doc.lockOn(g, what !== 'parent');
  if (lock) return refuse(`${g.name} is on the locked tag ${lock}; it can only be changed after unlocking the tag in the app`);
  return g;
}
const parent = (v: unknown, c: Context): Group => (v === undefined || v === 0 ? c.doc.root : part(v, c, 'parent'));

// ---------- shared components ----------

/** Carry a change to a part's contents into every copy of the components it is in. */
function contentsChanged(g: Group | null, c: Context): void {
  for (let p = g; p; p = p.parent) {
    if (p.componentId == null) continue;
    for (const other of c.doc.instances(p.componentId)) if (other !== p) c.copies.add(other.id);
    c.doc.syncComponent(p);
  }
}
/** Before changing one copy only: give it its own component if others share it. */
function detach(g: Group, o: Args, c: Context): void {
  if (o.only !== undefined && flag(o.only, 'only') && g.componentId != null && c.doc.instances(g.componentId).length > 1) c.doc.makeUnique(g);
}

const isBox = (g: Group): boolean => {
  const b = g.mesh.bounds();
  const near = (v: number, lo: number, hi: number) => Math.abs(v - lo) < 1e-4 || Math.abs(v - hi) < 1e-4;
  return !g.children.length && g.mesh.faces.size === 6 && g.mesh.verts.size === 8 &&
    [...g.mesh.verts.values()].every((p) => near(p.x, b.min.x, b.max.x) && near(p.y, b.min.y, b.max.y) && near(p.z, b.min.z, b.max.z));
};
/** A move given in world directions, for a part inside a turned group. */
function worldMove(g: Group, m: Matrix4): void {
  const above = g.parent!.worldMatrix();
  g.matrix.premultiply(above.clone().invert().multiply(m).multiply(above));
}
function setTag(g: Group, v: unknown, doc: WorkbenchDocument): void {
  const tag = v === '' ? '' : text(v, 'tag');
  if (tag && !doc.tags.some((t) => t.name === tag)) doc.tags.push({ name: tag, visible: true });
  g.tag = tag;
}

// ---------- the operations ----------

const LENGTH = { type: ['number', 'string'] };
const XYZ = { type: 'array', items: LENGTH, minItems: 3, maxItems: 3 };
const ID = { type: ['integer', 'string'] };
const STRING = { type: 'string' };
const BOOL = { type: 'boolean' };
const id: Field = { schema: ID, about: 'Part id, or $name of a part made earlier in this list' };
const only: Field = { schema: BOOL, about: 'Change just this copy, making it its own component', optional: true };
const as: Field = { schema: STRING, about: 'A name later operations can use as $name', optional: true };
const within: Field = { schema: ID, about: 'Group to put it in; the model if left out', optional: true };
const opt = (f: Field): Field => ({ ...f, optional: true });

export const OPERATIONS: Record<string, Operation> = {
  add_box: {
    about: 'Add a rectangular part (a board, a panel). Parts added with the same component name and size become copies of one component.',
    fields: {
      name: { schema: STRING, about: 'Part name' },
      size: { schema: XYZ, about: 'Size along x, y and z' },
      at: { schema: XYZ, about: 'Lowest corner, in the parent’s own axes', optional: true },
      parent: within, as,
      component: { schema: STRING, about: 'Component name for repeated parts', optional: true },
      color: { schema: STRING, about: '#rrggbb', optional: true },
      material: { schema: STRING, about: 'Cut-list material, e.g. Birch plywood', optional: true },
      stock: { schema: STRING, about: 'Cut-list stock, e.g. 3/4" plywood', optional: true },
      tag: { schema: STRING, about: 'Tag name', optional: true },
    },
    run(o, c) {
      const { doc } = c;
      const s = size(o.size, doc);
      const into = parent(o.parent, c);
      const g = doc.newGroup(text(o.name, 'name'));
      const f = g.mesh.addPolygon([new Vector3(0, 0, 0), new Vector3(s.x, 0, 0), new Vector3(s.x, s.y, 0), new Vector3(0, s.y, 0)])!;
      if (o.color !== undefined) f.color = colour(o.color);
      g.mesh.pushPull(f.id, -s.z);
      if (o.at !== undefined) g.matrix.setPosition(lengths(o.at, 'at', doc));
      if (o.material !== undefined) g.attributes.material = text(o.material, 'material');
      if (o.stock !== undefined) g.attributes.stock = text(o.stock, 'stock');
      if (o.tag !== undefined) setTag(g, o.tag, doc);
      into.add(g);
      if (o.component !== undefined) doc.shareComponent(g, text(o.component, 'component'));
      contentsChanged(into, c);
      return g;
    },
  },
  add_group: {
    about: 'Add an empty group to put parts in, so they move together.',
    fields: { name: { schema: STRING, about: 'Group name' }, at: { schema: XYZ, about: 'Position in the parent’s own axes', optional: true }, parent: within, as },
    run(o, c) {
      const into = parent(o.parent, c);
      const g = c.doc.newGroup(text(o.name, 'name'));
      if (o.at !== undefined) g.matrix.setPosition(lengths(o.at, 'at', c.doc));
      into.add(g);
      contentsChanged(into, c);
      return g;
    },
  },
  move: {
    about: 'Move a part by a distance along the model’s axes.',
    fields: { id, by: { schema: XYZ, about: 'Distance along x, y and z' } },
    run(o, c) {
      const g = part(o.id, c);
      const by = lengths(o.by, 'by', c.doc);
      worldMove(g, new Matrix4().makeTranslation(by.x, by.y, by.z));
      contentsChanged(g.parent, c);
    },
  },
  rotate: {
    about: 'Turn a part about a line along one of the model’s axes, counter-clockwise seen from the axis’s positive end.',
    fields: {
      id,
      axis: { schema: { enum: ['x', 'y', 'z'] }, about: 'Axis to turn about' },
      degrees: { schema: { type: 'number' }, about: 'Angle' },
      about: { schema: XYZ, about: 'A point on the line; the part’s middle if left out', optional: true },
    },
    run(o, c) {
      const g = part(o.id, c);
      if (o.axis !== 'x' && o.axis !== 'y' && o.axis !== 'z') refuse('axis must be x, y or z');
      if (typeof o.degrees !== 'number' || !Number.isFinite(o.degrees)) refuse('degrees must be a number');
      const box = g.worldBounds();
      const p = o.about !== undefined ? lengths(o.about, 'about', c.doc) : box.isEmpty() ? new Vector3().setFromMatrixPosition(g.worldMatrix()) : box.getCenter(new Vector3());
      const axis = new Vector3(o.axis === 'x' ? 1 : 0, o.axis === 'y' ? 1 : 0, o.axis === 'z' ? 1 : 0);
      const turn = new Matrix4().makeRotationAxis(axis, ((o.degrees as number) * Math.PI) / 180);
      worldMove(g, new Matrix4().makeTranslation(p.x, p.y, p.z).multiply(turn).multiply(new Matrix4().makeTranslation(-p.x, -p.y, -p.z)));
      contentsChanged(g.parent, c);
    },
  },
  copy: {
    about: 'Copy a part one or more times, each a step further on. Copies of a component stay copies.',
    fields: { id, by: { schema: XYZ, about: 'Step along x, y and z' }, count: { schema: { type: 'integer', minimum: 1, maximum: 200 }, about: 'How many copies; 1 if left out', optional: true }, as },
    run(o, c) {
      const g = part(o.id, c);
      const by = lengths(o.by, 'by', c.doc);
      const count = o.count === undefined ? 1 : o.count;
      if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > 200) refuse('count must be 1 to 200');
      let last = g;
      for (let i = 1; i <= (count as number); i++) {
        last = c.doc.duplicateGroup(g);
        worldMove(last, new Matrix4().makeTranslation(by.x * i, by.y * i, by.z * i));
      }
      contentsChanged(g.parent, c);
      return last;
    },
  },
  resize: {
    about: 'Give a plain box part a new size, keeping its lowest corner in its own axes.',
    fields: { id, size: { schema: XYZ, about: 'New size along the part’s own x, y and z' }, only },
    run(o, c) {
      const g = part(o.id, c);
      const s = size(o.size, c.doc);
      if (!isBox(g)) refuse(`${g.name} is not a plain box, so it can't be resized here`);
      detach(g, o, c);
      const b = g.mesh.bounds();
      const now = b.getSize(new Vector3());
      const to = new Matrix4().makeTranslation(b.min.x, b.min.y, b.min.z).multiply(new Matrix4().makeScale(s.x / now.x, s.y / now.y, s.z / now.z)).multiply(new Matrix4().makeTranslation(-b.min.x, -b.min.y, -b.min.z));
      g.mesh.applyMatrix(g.mesh.verts.keys(), to);
      contentsChanged(g, c);
    },
  },
  paint: {
    about: 'Paint a part and everything in it one colour.',
    fields: { id, color: { schema: STRING, about: '#rrggbb' }, only },
    run(o, c) {
      const g = part(o.id, c);
      const color = colour(o.color);
      detach(g, o, c);
      const all = [...g.walk()];
      for (const d of all) for (const f of d.mesh.faces.values()) paintFace(f, color);
      // innermost first; a sync can replace parts of other copies, which then need nothing more
      for (const d of all.reverse()) if (d === g || (d.componentId != null && c.doc.findGroup(d.id) === d)) contentsChanged(d, c);
    },
  },
  set: {
    about: 'Change a part’s name, tag, visibility, or cut-list material and stock. Material and stock reach every copy of a component.',
    fields: {
      id,
      name: opt({ schema: STRING, about: 'New name' }),
      tag: opt({ schema: STRING, about: 'Tag name; empty for none' }),
      hidden: opt({ schema: BOOL, about: 'Hide or show' }),
      material: opt({ schema: STRING, about: 'Cut-list material' }),
      stock: opt({ schema: STRING, about: 'Cut-list stock' }),
      only,
    },
    run(o, c) {
      const g = part(o.id, c);
      if (['name', 'tag', 'hidden', 'material', 'stock'].every((k) => o[k] === undefined)) refuse('nothing to set');
      if (o.name !== undefined) g.name = text(o.name, 'name');
      if (o.tag !== undefined) setTag(g, o.tag, c.doc);
      if (o.hidden !== undefined) g.hidden = flag(o.hidden, 'hidden');
      if (o.material !== undefined || o.stock !== undefined) {
        detach(g, o, c);
        for (const x of g.componentId != null ? c.doc.instances(g.componentId) : [g]) {
          for (const k of ['material', 'stock'] as const) if (o[k] !== undefined) x.attributes = { ...x.attributes, [k]: text(o[k], k) };
          if (x !== g) c.copies.add(x.id);
          contentsChanged(x.parent, c);
        }
      }
      contentsChanged(g.parent, c);
    },
  },
  make_component: {
    about: 'Turn a part into a component, so its copies stay the same as it.',
    fields: { id, name: opt({ schema: STRING, about: 'Component name; the part’s name if left out' }) },
    run(o, c) {
      const g = part(o.id, c);
      if (g.componentId != null) refuse(`${g.name} is already a component`);
      const def = c.doc.groupToComponent(g);
      if (o.name !== undefined) def.name = text(o.name, 'name');
      contentsChanged(g.parent, c);
    },
  },
  put_in: {
    about: 'Move a part into another group without moving it in the model.',
    fields: { id, parent: { schema: ID, about: 'Group id, or 0 for the model itself' } },
    run(o, c) {
      const g = part(o.id, c);
      const to = parent(o.parent, c);
      const from = g.parent;
      if (to === from) return;
      if (!c.doc.reparent(g, to)) refuse(`${g.name} can't go into ${to.name}`);
      contentsChanged(from, c);
      contentsChanged(to, c);
    },
  },
  delete: {
    about: 'Delete a part and everything in it.',
    fields: { id },
    run(o, c) {
      const g = part(o.id, c);
      const from = g.parent!;
      from.remove(g);
      contentsChanged(from, c);
    },
  },
};

/** JSON Schema for one operation, one shape per kind. */
export const operationSchema = {
  oneOf: Object.entries(OPERATIONS).map(([op, d]) => ({
    type: 'object',
    description: d.about,
    properties: { op: { const: op }, ...Object.fromEntries(Object.entries(d.fields).map(([k, f]) => [k, { ...f.schema, description: f.about }])) },
    required: ['op', ...Object.entries(d.fields).filter(([, f]) => !f.optional).map(([k]) => k)],
    additionalProperties: false,
  })),
};

export interface ApplyResult {
  /** Ids of parts the operations made, by the names they were given. */
  made: Record<string, number>;
  parts: { op: number; id: number; name: string }[];
  /** Other copies that changed with the parts named. */
  copiesChanged: number;
}

/** Make every change, or none of them. */
export function applyOperations(doc: WorkbenchDocument, list: unknown, label = 'Edit from command line'): ApplyResult {
  if (!Array.isArray(list) || !list.length) return refuse('operations must be a list with at least one operation');
  if (list.length > MAX_OPERATIONS) return refuse(`at most ${MAX_OPERATIONS} operations at a time`);
  const c: Context = { doc, names: new Map(), copies: new Set() };
  const parts: ApplyResult['parts'] = [];
  doc.transact(label, () => {
    list.forEach((o: unknown, i) => {
      const kind = o && typeof o === 'object' ? (o as Args).op : undefined;
      try {
        const def = typeof kind === 'string' && Object.hasOwn(OPERATIONS, kind) ? OPERATIONS[kind] : refuse(`there is no operation ${JSON.stringify(kind)}`);
        for (const k of Object.keys(o as Args)) if (k !== 'op' && !Object.hasOwn(def.fields, k)) refuse(`${kind} has no "${k}"`);
        for (const [k, f] of Object.entries(def.fields)) if (!f.optional && (o as Args)[k] === undefined) refuse(`${kind} needs "${k}"`);
        const made = def.run(o as Args, c);
        if (made) {
          parts.push({ op: i, id: made.id, name: made.name });
          if ((o as Args).as !== undefined) c.names.set(text((o as Args).as, 'as', 60), made.id);
        }
        let n = 0;
        for (const _ of doc.root.walk()) if (++n > MAX_PARTS) refuse(`more than ${MAX_PARTS} parts`);
      } catch (e) {
        throw new RefusedError('invalid', `Operation ${i + 1}${typeof kind === 'string' ? ` (${kind})` : ''}: ${(e as Error).message}. Nothing was changed.`);
      }
    });
    doc.purgeComponents();
  });
  // syncing copies can replace parts inside them, so report only what is still there
  const alive = parts.filter((p) => doc.findGroup(p.id));
  return { made: Object.fromEntries([...c.names].filter(([, id]) => doc.findGroup(id))), parts: alive, copiesChanged: [...c.copies].filter((id) => doc.findGroup(id)).length };
}
