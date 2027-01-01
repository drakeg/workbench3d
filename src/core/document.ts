import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { Mesh, MeshJSON, edgeKey } from './mesh';
import { ImageJSON, MaterialDef, adoptMaterials, checkImages, checkMaterials, usedMaterials } from './materials';
import { UnitSettings, defaultUnits } from './units';
import { guardSupportedProjectFields } from './fileCompatibility';

export interface GroupJSON {
  id: number;
  name: string;
  matrix: number[];
  mesh: MeshJSON;
  children: GroupJSON[];
  hidden?: boolean;
  /** Tag (layer) name; untagged groups are always shown. */
  tag?: string;
  /** Groups with the same componentId are instances of one component: editing one edits all. */
  componentId?: number;
  /** Free-form data for add-ons (e.g. material, species, part number). */
  attributes?: Record<string, unknown>;
}

export interface DocumentJSON {
  format: 'workbench3d';
  version: 1;
  units: UnitSettings;
  nextGroupId: number;
  root: GroupJSON;
  guides?: Guide[];
  dimensions?: Dimension[];
  tags?: Tag[];
  scenes?: Scene[];
  sections?: SectionPlane[];
  components?: ComponentDef[];
  nextItemId?: number;
  /** Pictures, see-through paints and notes. Left out when there are none, so older versions can still open the file. */
  materials?: MaterialDef[];
  images?: ImageJSON[];
  notes?: Note[];
}

export type V3 = [number, number, number];
/** A guide line (with dir) or guide point (without), in world space. */
export interface Guide {
  id: number;
  point: V3;
  dir?: V3;
}
/**
 * Where a dimension end is attached (WB-018): a vertex of a group's mesh, or the midpoint of an
 * edge between two vertices. `local` is the last known position in the group's own frame, used to
 * re-find the point if the vertex id changes.
 */
export type DimensionRef =
  | { group: number; vertex: number; local: V3 }
  | { group: number; edge: [number, number]; local: V3 };

const isV3 = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const isId = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
export function validDimensionRef(r: unknown): r is DimensionRef {
  if (typeof r !== 'object' || r === null) return false;
  const o = r as Record<string, unknown>;
  if (!isId(o.group) || !isV3(o.local)) return false;
  const keys = Object.keys(o).sort().join(',');
  if (keys === 'group,local,vertex') return isId(o.vertex);
  if (keys === 'edge,group,local') return Array.isArray(o.edge) && o.edge.length === 2 && o.edge.every(isId);
  return false;
}

/**
 * A linear dimension between two world points, drawn offset by `offset`.
 * With refs, a and b follow the geometry they measure; `detached` is set when a ref's geometry
 * is gone (the dimension then keeps its last position). Older files without refs load unchanged.
 */
export interface Dimension {
  id: number;
  a: V3;
  b: V3;
  offset: V3;
  refA?: DimensionRef;
  refB?: DimensionRef;
  detached?: boolean;
  /** Shown instead of the measured length; `<>` in it stands for the measurement. */
  text?: string;
  tag?: string;
}
/** Text pinned to a point in the model, drawn at point + offset with a line back to the point. */
export interface Note {
  id: number;
  text: string;
  point: V3;
  offset?: V3;
  /** What the note points at; it then moves with that geometry, like a dimension end. */
  ref?: DimensionRef;
  tag?: string;
  detached?: boolean;
}
/** What a dimension says, given its measured length already formatted. */
export function dimensionText(d: Dimension, measured: string): string {
  return d.text ? d.text.split('<>').join(measured) : measured;
}
export interface Tag {
  name: string;
  visible: boolean;
  color?: string;
  /** Parts with this tag can be seen and snapped to but not changed. Left out when off, so older versions can open the file. */
  locked?: true;
}
export interface Scene {
  name: string;
  camera: { position: V3; target: V3; perspective: boolean };
  hiddenTags: string[];
  activeSection?: number | null;
}
export interface SectionPlane {
  id: number;
  point: V3;
  normal: V3;
  active: boolean;
}
export interface ComponentDef {
  id: number;
  name: string;
  description?: string;
}

/** A group is a separate piece of geometry with its own transform; its edges never stick to anything outside it. */
export class Group {
  id: number;
  name: string;
  matrix = new Matrix4();
  mesh = new Mesh();
  children: Group[] = [];
  parent: Group | null = null;
  hidden = false;
  tag = '';
  componentId: number | null = null;
  attributes: Record<string, unknown> = {};

  constructor(id: number, name = 'Group') {
    this.id = id;
    this.name = name;
  }

  /** Matrix from this group's local space to world space. */
  worldMatrix(): Matrix4 {
    const m = this.matrix.clone();
    for (let p = this.parent; p; p = p.parent) m.premultiply(p.matrix);
    return m;
  }

  add(child: Group): void {
    child.parent = this;
    this.children.push(child);
  }

  remove(child: Group): void {
    this.children = this.children.filter((c) => c !== child);
    child.parent = null;
  }

  /** World-space bounding box of everything in this group. */
  worldBounds(): Box3 {
    const box = this.mesh.bounds(this.worldMatrix());
    for (const c of this.children) box.union(c.worldBounds());
    return box;
  }

  /** Bounding box in the group's own axes (its "board size" regardless of how it's rotated). */
  localBounds(): Box3 {
    const box = this.mesh.bounds();
    for (const c of this.children) {
      const cb = c.localBoundsIn(c.matrix);
      box.union(cb);
    }
    return box;
  }

  private localBoundsIn(m: Matrix4): Box3 {
    const box = this.mesh.bounds(m);
    for (const c of this.children) box.union(c.localBoundsIn(m.clone().multiply(c.matrix)));
    return box;
  }

  toJSON(): GroupJSON {
    return {
      id: this.id,
      name: this.name,
      matrix: this.matrix.toArray(),
      mesh: this.mesh.toJSON(),
      children: this.children.map((c) => c.toJSON()),
      ...(this.hidden ? { hidden: true } : {}),
      ...(this.tag ? { tag: this.tag } : {}),
      ...(this.componentId != null ? { componentId: this.componentId } : {}),
      ...(Object.keys(this.attributes).length ? { attributes: structuredClone(this.attributes) } : {}),
    };
  }

  static fromJSON(j: GroupJSON): Group {
    const g = new Group(j.id, j.name);
    g.matrix.fromArray(j.matrix);
    g.mesh = Mesh.fromJSON(j.mesh);
    g.hidden = !!j.hidden;
    g.tag = j.tag ?? '';
    g.componentId = j.componentId ?? null;
    g.attributes = j.attributes ? structuredClone(j.attributes) : {};
    for (const c of j.children) g.add(Group.fromJSON(c));
    return g;
  }

  /** Visit this group and every descendant. */
  *walk(): Generator<Group> {
    yield this;
    for (const c of this.children) yield* c.walk();
  }
}

/**
 * The whole model. Holds the root group, units, and an undo history made of snapshots.
 * Every change goes through `transact`, which records one undo step.
 */
export class WorkbenchDocument {
  root = new Group(0, 'Model');
  units: UnitSettings = { ...defaultUnits };
  nextGroupId = 1;
  guides: Guide[] = [];
  dimensions: Dimension[] = [];
  tags: Tag[] = [];
  scenes: Scene[] = [];
  sections: SectionPlane[] = [];
  components: ComponentDef[] = [];
  materials: MaterialDef[] = [];
  /** Picture data by id. Not part of undo snapshots: ids name the content, so old steps still find theirs. */
  images = new Map<string, string>();
  notes: Note[] = [];
  /** Shared id counter for guides, dimensions, sections and components. */
  nextItemId = 1;
  private undoStack: { label: string; state: string }[] = [];
  private redoStack: { label: string; state: string }[] = [];
  private listeners = new Set<() => void>();
  dirty = false;
  /** Goes up with every change, so a save can tell whether the model changed while it was writing. */
  revision = 0;

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    for (const fn of this.listeners) fn();
  }

  findGroup(id: number): Group | undefined {
    for (const g of this.root.walk()) if (g.id === id) return g;
    return undefined;
  }

  newGroup(name = 'Group'): Group {
    return new Group(this.nextGroupId++, name);
  }

  /** Resolve a dimension ref to a world point, or null if its geometry is gone. Updates the ref. */
  private resolveRef(ref: DimensionRef): V3 | null {
    const g = this.findGroup(ref.group);
    if (!g) return null;
    const m = g.mesh;
    let local: Vector3 | null = null;
    if ('vertex' in ref) {
      if (!m.verts.has(ref.vertex)) {
        const found = m.findVertex(new Vector3(...ref.local));
        if (found === undefined) return null;
        ref.vertex = found;
      }
      local = m.v(ref.vertex).clone();
    } else {
      const [a, b] = ref.edge;
      if (!m.verts.has(a) || !m.verts.has(b) || !m.edgeUsed(edgeKey(a, b))) return null;
      local = m.v(a).clone().add(m.v(b)).multiplyScalar(0.5);
    }
    ref.local = [local.x, local.y, local.z];
    const w = local.applyMatrix4(g.worldMatrix());
    return [w.x, w.y, w.z];
  }

  /**
   * Move attached dimensions to the geometry they measure, and flag those whose geometry is gone.
   * Runs at the end of every committed change, so the result is part of the undo snapshot.
   */
  refreshDimensions(): void {
    for (const d of this.dimensions) {
      if (!d.refA && !d.refB) continue;
      let lost = false;
      for (const end of ['A', 'B'] as const) {
        const ref = end === 'A' ? d.refA : d.refB;
        if (!ref) continue;
        const p = this.resolveRef(ref);
        if (!p) lost = true;
        else if (end === 'A') d.a = p;
        else d.b = p;
      }
      if (lost) d.detached = true;
      else delete d.detached;
    }
    for (const n of this.notes) {
      if (!n.ref) continue;
      const p = this.resolveRef(n.ref);
      if (p) {
        n.point = p;
        delete n.detached;
      } else n.detached = true;
    }
  }

  /** Run fn as one undoable step. Throwing inside fn rolls the change back. */
  transact<T>(label: string, fn: () => T): T {
    const before = this.snapshot();
    try {
      const result = fn();
      this.refreshDimensions();
      this.undoStack.push({ label, state: before });
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack = [];
      this.markChanged();
      this.emit();
      return result;
    } catch (e) {
      this.restore(before);
      throw e;
    }
  }

  /** Begin a live change (e.g. while dragging); call the returned commit or cancel. */
  begin(label: string): { commit: () => void; cancel: () => void; snapshot: string } {
    const snapshot = this.snapshot();
    return {
      snapshot,
      commit: () => {
        this.refreshDimensions();
        this.undoStack.push({ label, state: snapshot });
        this.redoStack = [];
        this.markChanged();
        this.emit();
      },
      cancel: () => {
        this.restore(snapshot);
        this.emit();
      },
    };
  }

  private markChanged(): void {
    this.dirty = true;
    this.revision++;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  undoLabel(): string | undefined {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }
  redoLabel(): string | undefined {
    return this.redoStack[this.redoStack.length - 1]?.label;
  }

  undo(): void {
    const step = this.undoStack.pop();
    if (!step) return;
    this.redoStack.push({ label: step.label, state: this.snapshot() });
    this.restore(step.state);
    this.markChanged(); // it no longer matches the saved file
    this.emit();
  }

  redo(): void {
    const step = this.redoStack.pop();
    if (!step) return;
    this.undoStack.push({ label: step.label, state: this.snapshot() });
    this.restore(step.state);
    this.markChanged();
    this.emit();
  }

  toJSON(): DocumentJSON {
    return {
      format: 'workbench3d',
      version: 1,
      units: { ...this.units },
      nextGroupId: this.nextGroupId,
      root: this.root.toJSON(),
      guides: structuredClone(this.guides),
      dimensions: structuredClone(this.dimensions),
      tags: structuredClone(this.tags),
      scenes: structuredClone(this.scenes),
      sections: structuredClone(this.sections),
      components: structuredClone(this.components),
      nextItemId: this.nextItemId,
      ...this.extrasJSON(),
    };
  }

  private extrasJSON(): Pick<DocumentJSON, 'materials' | 'images' | 'notes'> {
    const materials = this.materials.length ? usedMaterials(this.root, this.materials) : [];
    const ids = new Set(materials.map((m) => m.texture?.image));
    const images = [...this.images].filter(([id]) => ids.has(id)).map(([id, data]) => ({ id, data }));
    return {
      ...(materials.length ? { materials: structuredClone(materials) } : {}),
      ...(images.length ? { images } : {}),
      ...(this.notes.length ? { notes: structuredClone(this.notes) } : {}),
    };
  }

  /** The model for an undo step: everything but the picture data, which can be megabytes. */
  private snapshot(): string {
    const { images: _, ...rest } = this.toJSON();
    return JSON.stringify(rest);
  }

  /** Bring materials from another model (a paste, an import); returns their ids here. */
  adoptMaterials(defs: MaterialDef[], images: ImageJSON[]): Map<number, number> {
    return adoptMaterials(this, defs, images);
  }

  serialize(): string {
    return JSON.stringify(this.toJSON());
  }

  restore(text: string): void {
    // Validate and construct the replacement model *before* touching the open document.
    // An invalid file must never leave a partially replaced model on screen.
    let j: DocumentJSON;
    try {
      j = JSON.parse(text) as DocumentJSON;
    } catch {
      throw new Error('Invalid project JSON. Check that this is a complete .wb3d file.');
    }
    if (!j || typeof j !== 'object' || j.format !== 'workbench3d') throw new Error('Not a Workbench3D file');
    if (j.version !== 1) throw new Error(`Unsupported Workbench3D file version: ${String(j.version)}`);
    guardSupportedProjectFields(j);
    if (!j.root || typeof j.root !== 'object' || !Array.isArray(j.root.children) ||
        !Array.isArray(j.root.matrix) || j.root.matrix.length !== 16 ||
        !j.root.mesh || !Array.isArray(j.root.mesh.verts) ||
        !Array.isArray(j.root.mesh.faces) || !Array.isArray(j.root.mesh.lines)) {
      throw new Error('Invalid Workbench3D project: missing or damaged model data');
    }
    const nextRoot = Group.fromJSON(j.root);
    if (![...nextRoot.walk()].every((g) => g.matrix.elements.every(Number.isFinite))) {
      throw new Error('Invalid Workbench3D project: non-finite group transform');
    }
    const nextUnits = { ...defaultUnits, ...j.units };
    const nextGuides = j.guides ? structuredClone(j.guides) : [];
    const nextDimensions = (j.dimensions ? structuredClone(j.dimensions) : []).map((d) => {
      // A malformed attachment is dropped (the dimension keeps its saved points) rather than failing the file.
      for (const k of ['refA', 'refB'] as const) if (d[k] !== undefined && !validDimensionRef(d[k])) delete d[k];
      if (d.detached !== undefined && d.detached !== true) delete d.detached;
      return d;
    });
    const nextTags = j.tags ? structuredClone(j.tags) : [];
    if (Array.isArray(nextTags)) for (const t of nextTags) if (t?.locked !== undefined && t.locked !== true) delete t.locked;
    const nextScenes = j.scenes ? structuredClone(j.scenes) : [];
    const nextSections = j.sections ? structuredClone(j.sections) : [];
    const nextComponents = j.components ? structuredClone(j.components) : [];
    if (!Number.isSafeInteger(j.nextGroupId) || j.nextGroupId < 1 ||
        ![nextGuides, nextDimensions, nextTags, nextScenes, nextSections, nextComponents].every(Array.isArray)) {
      throw new Error('Invalid Workbench3D project: malformed document metadata');
    }
    const nextMaterials = checkMaterials(j.materials);
    const nextImages = checkImages(j.images);
    const nextNotes = checkNotes(j.notes);
    this.materials = nextMaterials;
    for (const { id, data } of nextImages) this.images.set(id, data);
    this.notes = nextNotes;
    this.root = nextRoot;
    this.units = nextUnits;
    this.nextGroupId = j.nextGroupId;
    this.guides = nextGuides;
    this.dimensions = nextDimensions;
    this.tags = nextTags;
    this.scenes = nextScenes;
    this.sections = nextSections;
    this.components = nextComponents;
    this.nextItemId = j.nextItemId ?? 1;
  }

  /** Load a file, clearing history. */
  load(text: string): void {
    const old = this.images;
    this.images = new Map();
    try {
      this.restore(text);
    } catch (e) {
      this.images = old;
      throw e;
    }
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.emit();
  }

  clear(): void {
    this.root = new Group(0, 'Model');
    this.nextGroupId = 1;
    this.guides = [];
    this.dimensions = [];
    this.tags = [];
    this.scenes = [];
    this.sections = [];
    this.components = [];
    this.materials = [];
    this.images = new Map();
    this.notes = [];
    this.nextItemId = 1;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.emit();
  }

  /** Move selected faces/lines of a context into a new child group. */
  makeGroup(context: Group, faceIds: number[], edgeKeys: string[], groups: Group[], name = 'Group'): Group {
    const g = this.newGroup(name);
    g.mesh = context.mesh.extract(faceIds, edgeKeys);
    context.mesh.removeEntities(faceIds, edgeKeys);
    for (const child of groups) {
      context.remove(child);
      g.add(child);
    }
    context.add(g);
    return g;
  }

  /** Dissolve a group back into its parent's geometry. */
  explode(group: Group): { faces: number[]; lines: string[]; groups: Group[] } {
    const parent = group.parent;
    if (!parent) throw new Error('Cannot explode the model root');
    const res = parent.mesh.merge(group.mesh, group.matrix);
    parent.remove(group);
    const groups: Group[] = [];
    for (const c of [...group.children]) {
      group.remove(c);
      c.matrix.premultiply(group.matrix);
      parent.add(c);
      groups.push(c);
    }
    return { ...res, groups };
  }

  /** Deep copy a group (new ids) and add it to the same parent. */
  duplicateGroup(group: Group): Group {
    const j = group.toJSON();
    const reId = (x: GroupJSON) => {
      x.id = this.nextGroupId++;
      x.children.forEach(reId);
    };
    reId(j);
    const copy = Group.fromJSON(j);
    (group.parent ?? this.root).add(copy);
    return copy;
  }

  /**
   * Keep group transforms rigid: after a scale, push the scale into the geometry so sizes
   * (Entity Info, cut lists) stay true. Negative scales (mirrors) flip faces back outward.
   */
  bakeScale(g: Group): void {
    const pos = new Vector3();
    const quat = new Quaternion();
    const scl = new Vector3();
    g.matrix.decompose(pos, quat, scl);
    if (Math.abs(scl.x - 1) < 1e-9 && Math.abs(scl.y - 1) < 1e-9 && Math.abs(scl.z - 1) < 1e-9) return;
    const rigid = new Matrix4().compose(pos, quat, new Vector3(1, 1, 1));
    let linear = rigid.clone().invert().multiply(g.matrix); // what's left after removing T*R
    const recomposed = rigid.clone().multiply(new Matrix4().makeScale(scl.x, scl.y, scl.z));
    let keep = rigid;
    if (!matricesClose(recomposed, g.matrix)) {
      // sheared (scaled along axes the group isn't aligned to): bake everything but the translation
      keep = new Matrix4().makeTranslation(pos.x, pos.y, pos.z);
      linear = keep.clone().invert().multiply(g.matrix);
    }
    const low = g.mesh.bounds().min;
    g.mesh.applyMatrix(g.mesh.verts.keys(), linear);
    bakeDrilling(g, linear, low);
    if (linear.determinant() < 0) for (const f of g.mesh.faces.values()) g.mesh.reverseFace(f);
    for (const c of g.children) {
      c.matrix.premultiply(linear);
      this.bakeScale(c);
    }
    g.matrix.copy(keep);
  }

  // ---------- components ----------

  component(id: number | null | undefined): ComponentDef | undefined {
    return id == null ? undefined : this.components.find((c) => c.id === id);
  }

  instances(componentId: number): Group[] {
    return [...this.root.walk()].filter((g) => g.componentId === componentId);
  }

  /** Turn selected geometry into a component instance (a group whose edits are shared by its copies). */
  makeComponent(context: Group, faceIds: number[], edgeKeys: string[], groups: Group[], name = 'Component'): Group {
    const g = this.makeGroup(context, faceIds, edgeKeys, groups, name);
    const def: ComponentDef = { id: this.nextItemId++, name };
    this.components.push(def);
    g.componentId = def.id;
    return g;
  }

  /** Turn an existing group into a component. */
  groupToComponent(g: Group): ComponentDef {
    const def: ComponentDef = { id: this.nextItemId++, name: g.name };
    this.components.push(def);
    g.componentId = def.id;
    return def;
  }

  /**
   * Make `g` a copy of the component called `name`: the one whose contents are the same as `g`'s if
   * there is one, else a new one. For parts built by code (add-ons, generators), so repeated parts
   * edit together and count on one cut-list line. Call it after `g` is in the model, in a transaction.
   */
  shareComponent(g: Group, name = g.name): ComponentDef {
    const above = new Set(this.ancestors(g).map((a) => a.componentId));
    const mesh = JSON.stringify(g.mesh.toJSON());
    const tried = new Set<number>();
    for (const other of this.root.walk()) {
      const id = other.componentId;
      // all copies of a component are the same, so one of each is enough to look at
      if (id == null || other === g || tried.has(id)) continue;
      tried.add(id);
      const def = this.component(id);
      if (def?.name !== name || above.has(id) || other.children.length || g.children.length) continue;
      if (JSON.stringify(other.mesh.toJSON()) !== mesh) continue;
      g.componentId = id;
      return def;
    }
    const def = this.groupToComponent(g);
    def.name = name;
    return def;
  }

  /**
   * Move `g` into `newParent` without moving it in the world: its matrix is rewritten relative to
   * the new parent. Refuses (returns false) to move a group into itself or its own contents, or
   * into a group that is a copy of the same component. Changing a component's contents updates its
   * other copies. Call inside a transaction.
   */
  reparent(g: Group, newParent: Group): boolean {
    if (!this.canReparent(g, newParent)) return false;
    const old = g.parent!;
    const world = g.worldMatrix();
    old.remove(g);
    newParent.add(g);
    g.matrix.copy(newParent.worldMatrix().invert().multiply(world));
    for (const a of [old, newParent]) {
      const inst = [a, ...this.ancestors(a)].find((x) => x.componentId != null);
      if (inst) this.syncComponent(inst);
    }
    return true;
  }

  /** Whether reparent(g, newParent) would do anything (see reparent). */
  canReparent(g: Group, newParent: Group): boolean {
    if (!g.parent || g.parent === newParent || g === newParent || isAncestor(g, newParent)) return false;
    if (g.componentId != null && [newParent, ...this.ancestors(newParent)].some((a) => a.componentId === g.componentId)) return false;
    return true;
  }

  private ancestors(g: Group): Group[] {
    const out: Group[] = [];
    for (let p = g.parent; p; p = p.parent) out.push(p);
    return out;
  }

  /** A part's name in the cut list: its component's name for component copies, else its own. */
  partName(g: Group): string {
    return (g.componentId != null && this.component(g.componentId)?.name) || g.name;
  }

  /** Copy an edited instance's contents to every other instance of the same component. */
  syncComponent(source: Group): void {
    if (source.componentId == null) return;
    const meshJSON = source.mesh.toJSON();
    const kids = source.children.map((c) => c.toJSON());
    for (const other of this.instances(source.componentId)) {
      if (other === source || isAncestor(other, source) || isAncestor(source, other)) continue;
      other.mesh = Mesh.fromJSON(meshJSON);
      const old = [...other.children];
      for (const c of old) other.remove(c);
      kids.forEach((k, i) => {
        const copy = structuredClone(k);
        // Matching nested parts keep their ids, so dimensions attached to them stay attached.
        const reId = (x: GroupJSON, was?: Group) => {
          x.id = was ? was.id : this.nextGroupId++;
          x.children.forEach((c, j) => reId(c, was?.children[j]));
        };
        reId(copy, old[i]);
        other.add(Group.fromJSON(copy));
      });
    }
  }

  /** Give an instance its own definition so edits no longer affect the others. */
  makeUnique(g: Group): ComponentDef | undefined {
    const old = this.component(g.componentId);
    if (!old) return undefined;
    const def: ComponentDef = { id: this.nextItemId++, name: `${old.name} #${this.instances(old.id).length}` };
    this.components.push(def);
    g.componentId = def.id;
    return def;
  }

  /** Drop component definitions that no longer have instances. */
  purgeComponents(): void {
    const used = new Set([...this.root.walk()].map((g) => g.componentId).filter((x) => x != null));
    this.components = this.components.filter((c) => used.has(c.id));
  }

  /** The component instance (if any) containing a group, innermost first. */
  componentOf(g: Group | null): Group | null {
    for (let p = g; p; p = p.parent) if (p.componentId != null) return p;
    return null;
  }

  isTagVisible(tag: string): boolean {
    if (!tag) return true;
    return this.tags.find((t) => t.name === tag)?.visible ?? true;
  }

  /** True when neither the group nor any ancestor is hidden directly or by a hidden tag. */
  isGroupShown(g: Group): boolean {
    for (let p: Group | null = g; p; p = p.parent) if (p.hidden || !this.isTagVisible(p.tag)) return false;
    return true;
  }

  isTagLocked(tag: string | undefined): boolean {
    return !!tag && !!this.tags.find((t) => t.name === tag)?.locked;
  }

  /**
   * The locked tag that keeps this part from being changed, or null. A lock reaches everything inside
   * the tagged part; with `inside`, a part that holds a locked one counts too, because moving or
   * deleting it would take the locked part along.
   */
  lockOn(g: Group, inside = true): string | null {
    if (!this.tags.some((t) => t.locked)) return null;
    for (let p: Group | null = g; p; p = p.parent) if (this.isTagLocked(p.tag)) return p.tag;
    if (inside) for (const d of g.walk()) if (this.isTagLocked(d.tag)) return d.tag;
    return null;
  }

  /** Lock or unlock a tag. Call inside a transaction. */
  setTagLocked(name: string, locked: boolean): void {
    const t = this.tags.find((x) => x.name === name);
    if (t && locked) t.locked = true;
    else if (t) delete t.locked;
  }

  /** Remove a tag: its parts become untagged and scenes stop referring to it. Call inside a transaction. */
  deleteTag(name: string): void {
    this.tags = this.tags.filter((t) => t.name !== name);
    for (const g of this.root.walk()) if (g.tag === name) g.tag = '';
    for (const x of [...this.dimensions, ...this.notes]) if (x.tag === name) delete x.tag;
    for (const s of this.scenes) s.hiddenTags = s.hiddenTags.filter((t) => t !== name);
  }

  /** Remove section planes; scenes that showed one of them fall back to no active section. Call inside a transaction. */
  deleteSections(ids: ReadonlySet<number>): void {
    this.sections = this.sections.filter((s) => !ids.has(s.id));
    for (const s of this.scenes) if (s.activeSection != null && ids.has(s.activeSection)) s.activeSection = null;
  }

  /** World bounds of the whole model. */
  bounds(): Box3 {
    return this.root.worldBounds();
  }
}

/** Notes from a file; a malformed attachment is dropped, a note without text or a place is refused. */
function checkNotes(raw: unknown): Note[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('Invalid Workbench3D project: malformed notes');
  return structuredClone(raw as Note[]).map((n) => {
    if (!n || !isId(n.id) || typeof n.text !== 'string' || !isV3(n.point) || (n.offset !== undefined && !isV3(n.offset))) {
      throw new Error('Invalid Workbench3D project: malformed note');
    }
    if (n.ref !== undefined && !validDimensionRef(n.ref)) delete n.ref;
    return n;
  });
}

/** Carry hole positions (joinery.ts) through a mirror or turn that was baked into a part's shape. */
function bakeDrilling(g: Group, linear: Matrix4, low: Vector3): void {
  const m = g.attributes.machining as { ops?: unknown } | undefined;
  if (!m || typeof m !== 'object' || !Array.isArray(m.ops) || !m.ops.some((o) => o?.pos)) return;
  const now = g.mesh.bounds().min;
  const origin = new Vector3().applyMatrix4(linear);
  const turn = (v: V3) => new Vector3(...v).applyMatrix4(linear).sub(origin);
  const ops = m.ops.map((o) => {
    if (!isV3(o?.pos?.at) || !isV3(o.pos.dir)) return o;
    return { ...o, pos: {
      at: new Vector3(...(o.pos.at as V3)).add(low).applyMatrix4(linear).sub(now).toArray(),
      dir: turn(o.pos.dir).normalize().toArray(),
      ...(isV3(o.pos.step) ? { step: turn(o.pos.step).toArray() } : {}),
    } };
  });
  g.attributes = { ...g.attributes, machining: { ...m, ops } };
}

function matricesClose(a: Matrix4, b: Matrix4): boolean {
  return a.elements.every((v, i) => Math.abs(v - b.elements[i]) < 1e-6);
}

function isAncestor(a: Group, b: Group): boolean {
  for (let p = b.parent; p; p = p.parent) if (p === a) return true;
  return false;
}

export function translationMatrix(v: Vector3): Matrix4 {
  return new Matrix4().makeTranslation(v.x, v.y, v.z);
}
