/** What the command line and the MCP server can do, on top of guarded file access. */
import { Vector3 } from 'three';
import { cutListRows } from '../src/core/cutlistRows';
import { Group, WorkbenchDocument } from '../src/core/document';
import { formatLength } from '../src/core/units';
import { ModelFolder, RefusedError } from './files';
import { applyOperations } from './operations';

const MAX_SHOWN = 1000;
const r = (v: number) => Math.round(v * 1e4) / 1e4 || 0;
const xyz = (v: Vector3) => [r(v.x), r(v.y), r(v.z)];
const fileText = (doc: WorkbenchDocument) => JSON.stringify(doc.toJSON(), null, 1);

export class ModelService {
  constructor(readonly folder: ModelFolder) {}

  list() {
    return this.folder.list();
  }

  private async load(file: string): Promise<{ doc: WorkbenchDocument; revision: string }> {
    const { text, revision } = await this.folder.read(file);
    const doc = new WorkbenchDocument();
    try {
      doc.load(text);
    } catch (e) {
      throw new RefusedError('invalid', `${file} can't be opened: ${(e as Error).message}`);
    }
    return { doc, revision };
  }

  async read(file: string) {
    const { doc, revision } = await this.load(file);
    return { file, revision, ...describe(doc) };
  }

  async cutList(file: string) {
    const { doc, revision } = await this.load(file);
    const f = (n: number) => formatLength(n, doc.units);
    return {
      file,
      revision,
      rows: cutListRows(doc).map((x) => ({
        name: x.name, qty: x.qty, material: x.material, stock: x.stock,
        thickness: f(x.t), width: f(x.w), length: f(x.l), inches: [r(x.t), r(x.w), r(x.l)], ids: x.ids,
        ...(x.stale ? { warning: 'resized after its joinery was worked out' } : {}),
      })),
    };
  }

  async create(file: string, units: unknown = 'imperial', operations?: unknown) {
    if (units !== 'imperial' && units !== 'metric') throw new RefusedError('invalid', 'units must be imperial or metric');
    const doc = new WorkbenchDocument();
    doc.units = { ...doc.units, system: units };
    const done = operations === undefined ? undefined : applyOperations(doc, operations);
    const revision = await this.folder.write(file, fileText(doc), null);
    return { file, revision, ...(done ?? {}) };
  }

  /** Change a model that is still at `revision`. A dry run does everything but save. */
  async apply(file: string, revision: unknown, operations: unknown, dryRun = false) {
    if (typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision)) throw new RefusedError('invalid', 'Give the revision the model was read at.');
    if (!dryRun && !this.folder.canWrite) throw new RefusedError('read-only', 'Writing is off. Start with --allow-write to let models be changed.');
    const now = await this.load(file);
    if (now.revision !== revision) throw new RefusedError('conflict', `${file} changed since it was read (now revision ${now.revision}). Nothing was written. Read it again and redo the change.`);
    const done = applyOperations(now.doc, operations);
    if (dryRun) return { file, revision, saved: false, ...done };
    return { file, revision: await this.folder.write(file, fileText(now.doc), revision), saved: true, ...done };
  }
}

function describe(doc: WorkbenchDocument) {
  let shown = 0;
  let total = 0;
  for (const g of doc.root.walk()) if (g !== doc.root) total++;
  const part = (g: Group): object => {
    shown++;
    const size = g.localBounds();
    const at = g.worldBounds();
    const kids = g.children.filter(() => shown < MAX_SHOWN).map(part);
    return {
      id: g.id,
      name: g.name,
      ...(size.isEmpty() ? {} : { size: xyz(size.getSize(new Vector3())), from: xyz(at.min), to: xyz(at.max) }),
      ...(g.componentId != null ? { component: doc.component(g.componentId)?.name, copies: doc.instances(g.componentId).length } : {}),
      ...(g.tag ? { tag: g.tag } : {}),
      ...(doc.isGroupShown(g) ? {} : { hidden: true }),
      ...(typeof g.attributes.material === 'string' && g.attributes.material ? { material: g.attributes.material } : {}),
      ...(kids.length ? { parts: kids } : {}),
    };
  };
  const box = doc.bounds();
  const parts = doc.root.children.filter(() => shown < MAX_SHOWN).map(part);
  return {
    units: doc.units.system,
    lengths: 'inches',
    ...(box.isEmpty() ? {} : { size: xyz(box.getSize(new Vector3())) }),
    looseFaces: doc.root.mesh.faces.size,
    tags: doc.tags.map((t) => ({ name: t.name, visible: t.visible })),
    ...(doc.notes.length ? { notes: doc.notes.slice(0, 100).map((n) => n.text) } : {}),
    parts,
    partCount: total,
    ...(shown < total ? { note: `Only the first ${shown} parts are shown.` } : {}),
  };
}
