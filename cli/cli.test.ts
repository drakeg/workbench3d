import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkbenchDocument } from '../src/core/document';
import { ModelFolder, revisionOf } from './files';
import { serve } from './mcp';
import { applyOperations } from './operations';
import { ModelService } from './service';

let base: string;
let root: string;
let outside: string;
const service = async (write = true) => new ModelService(await ModelFolder.open(root, write));
const refusal = (code: string) => expect.objectContaining({ code });
const SHELF = { op: 'add_box', name: 'Shelf', size: [30, 10, '3/4"'], component: 'Shelf', material: 'Birch plywood', as: 'shelf' };

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'wb3d-'));
  root = join(base, 'models');
  outside = join(base, 'secret.wb3d');
  await mkdir(join(root, 'kitchen'), { recursive: true });
  await writeFile(outside, new WorkbenchDocument().serialize());
});
afterEach(() => rm(base, { recursive: true, force: true }));

describe('WB-025: only the chosen folder', () => {
  it('refuses paths that lead outside it, for reading and writing', async () => {
    const s = await service();
    for (const p of ['../secret.wb3d', 'kitchen/../../secret.wb3d', outside, '..', '']) {
      await expect(s.read(p), p).rejects.toThrow();
      await expect(s.create(p), p).rejects.toThrow();
    }
    await expect(s.read('../secret.wb3d')).rejects.toEqual(refusal('outside-root'));
    expect((await readdir(base)).sort()).toEqual(['models', 'secret.wb3d']);
  });
  it('does not follow symbolic links to files or folders, even ones that stay inside', async () => {
    const s = await service();
    await symlink(outside, join(root, 'link.wb3d'));
    await symlink(base, join(root, 'up'));
    await symlink(join(root, 'kitchen'), join(root, 'k'));
    await symlink(join(base, 'nowhere.wb3d'), join(root, 'dangling.wb3d'));
    for (const p of ['link.wb3d', 'up/secret.wb3d', 'k/new.wb3d', 'dangling.wb3d']) {
      await expect(s.read(p), p).rejects.toEqual(refusal('outside-root'));
      await expect(s.create(p), p).rejects.toEqual(refusal('outside-root'));
    }
    expect((await s.list()).files).toEqual([]);
    expect(await readdir(base)).not.toContain('nowhere.wb3d');
  });
  it('a hard link is replaced, never written through', async () => {
    const s = await service();
    await link(outside, join(root, 'hard.wb3d'));
    const before = await readFile(outside, 'utf8');
    const { revision } = await s.read('hard.wb3d');
    await s.apply('hard.wb3d', revision, [SHELF]);
    expect(await readFile(outside, 'utf8')).toBe(before);
  });
  it('touches only .wb3d models, and not a whole disk', async () => {
    const s = await service();
    for (const p of ['notes.txt', 'a.wb3d.sh', '.wb3d', 'kitchen']) await expect(s.create(p), p).rejects.toEqual(refusal('not-a-model'));
    await expect(ModelFolder.open('/')).rejects.toEqual(refusal('outside-root'));
    await expect(ModelFolder.open(join(base, 'none'))).rejects.toEqual(refusal('missing'));
  });
});

describe('WB-025: nothing is written by surprise', () => {
  it('is read-only until writing is turned on', async () => {
    const { revision } = await (await service()).create('a.wb3d');
    const s = await service(false);
    await expect(s.create('b.wb3d')).rejects.toEqual(refusal('read-only'));
    await expect(s.apply('a.wb3d', revision, [SHELF])).rejects.toEqual(refusal('read-only'));
    expect(await s.apply('a.wb3d', revision, [SHELF], true)).toMatchObject({ saved: false });
    expect(await readdir(root)).toEqual(['a.wb3d', 'kitchen']);
  });
  it('a new model never replaces a file', async () => {
    const s = await service();
    await s.create('a.wb3d', 'metric', [SHELF]);
    const before = await readFile(join(root, 'a.wb3d'), 'utf8');
    await expect(s.create('a.wb3d')).rejects.toEqual(refusal('exists'));
    expect(await readFile(join(root, 'a.wb3d'), 'utf8')).toBe(before);
  });
  it('refuses to save over a change made by the app or anyone else', async () => {
    const s = await service();
    const { revision } = await s.create('a.wb3d');
    const doc = new WorkbenchDocument();
    doc.transact('App edit', () => doc.root.add(doc.newGroup('From the app')));
    await writeFile(join(root, 'a.wb3d'), doc.serialize());
    await expect(s.apply('a.wb3d', revision, [SHELF])).rejects.toEqual(refusal('conflict'));
    expect(await readFile(join(root, 'a.wb3d'), 'utf8')).toBe(doc.serialize());
    // also when it lands between reading and saving
    await expect(s.folder.write('a.wb3d', 'x', revision)).rejects.toEqual(refusal('conflict'));
    await expect(s.apply('a.wb3d', undefined, [SHELF])).rejects.toEqual(refusal('invalid'));
  });
  it('of many saves at once from one revision, exactly one wins and nothing is left behind', async () => {
    const s = await service();
    const { revision } = await s.create('a.wb3d');
    const tries = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => s.apply('a.wb3d', revision, [{ ...SHELF, name: `S${i}` }])));
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    expect((await s.read('a.wb3d')).partCount).toBe(1);
    expect(await readdir(root)).toEqual(['a.wb3d', 'kitchen']);
    const news = await Promise.allSettled(Array.from({ length: 8 }, () => s.create('b.wb3d')));
    expect(news.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
  });
  it('a held lock stops a save and stays in place', async () => {
    const s = await service();
    const { revision } = await s.create('a.wb3d');
    await writeFile(join(root, '.a.wb3d.lock'), '');
    await expect(s.apply('a.wb3d', revision, [SHELF])).rejects.toEqual(refusal('busy'));
    expect(await readdir(root)).toContain('.a.wb3d.lock');
  });
  it('keeps what it can’t read out of the way: a newer file is refused, not rewritten', async () => {
    const s = await service();
    const newer = JSON.stringify({ ...new WorkbenchDocument().toJSON(), lasers: [] });
    await writeFile(join(root, 'n.wb3d'), newer);
    await expect(s.apply('n.wb3d', revisionOf(newer), [SHELF])).rejects.toThrow('lasers');
    expect(await readFile(join(root, 'n.wb3d'), 'utf8')).toBe(newer);
  });
});

describe('WB-025: operations', () => {
  const find = (doc: WorkbenchDocument, name: string) => [...doc.root.walk()].find((g) => g.name === name)!;
  const sizeOf = (doc: WorkbenchDocument, id: number) => {
    const b = doc.findGroup(id)!.mesh.bounds();
    return b.max.clone().sub(b.min).toArray();
  };

  it('all or none: a bad one undoes those before it', () => {
    const doc = new WorkbenchDocument();
    const before = doc.serialize();
    for (const bad of [
      { op: 'move', id: 99, by: [1, 0, 0] }, { op: 'explode' }, { op: 'constructor' }, { op: 'add_box', name: 'X', size: [1, 0, 1] },
      { op: 'add_box', name: 'X', size: [1, 1, '1/0"'] }, { op: 'delete', id: 0 }, { op: 'paint', id: '$shelf', color: 'red' },
      { op: 'move', id: '$shelf', by: [1, 0, 0], extra: 1 }, { op: 'move', id: '$shelf' }, { op: 'move', id: '$shelf', by: [Infinity, 0, 0] }, null,
    ]) {
      expect(() => applyOperations(doc, [SHELF, bad]), JSON.stringify(bad)).toThrow(/Operation 2.*Nothing was changed/);
      expect(doc.serialize()).toBe(before);
    }
    expect(doc.canUndo()).toBe(false);
  });
  it('a list is one undo step', () => {
    const doc = new WorkbenchDocument();
    applyOperations(doc, [SHELF, { op: 'copy', id: '$shelf', by: [0, 0, 12], count: 3 }]);
    expect(doc.root.children).toHaveLength(4);
    doc.undo();
    expect(doc.root.children).toHaveLength(0);
  });
  it('resizing or painting one copy changes every copy; only: true changes one', () => {
    const doc = new WorkbenchDocument();
    const { made } = applyOperations(doc, [SHELF, { op: 'copy', id: '$shelf', by: [0, 0, 12], as: 'top' }]);
    const r = applyOperations(doc, [{ op: 'resize', id: made.shelf, size: [36, 10, 0.75] }, { op: 'paint', id: made.shelf, color: '#C8A064' }]);
    expect(r.copiesChanged).toBe(1);
    expect(sizeOf(doc, made.top)).toEqual([36, 10, 0.75]);
    expect([...doc.findGroup(made.top)!.mesh.faces.values()].every((f) => f.color === '#c8a064')).toBe(true);
    applyOperations(doc, [{ op: 'resize', id: made.top, size: [20, 10, 0.75], only: true }]);
    expect(sizeOf(doc, made.shelf)).toEqual([36, 10, 0.75]);
    expect(sizeOf(doc, made.top)).toEqual([20, 10, 0.75]);
    expect(doc.findGroup(made.top)!.componentId).not.toBe(doc.findGroup(made.shelf)!.componentId);
  });
  it('a part added to one copy of a component appears in the others', () => {
    const doc = new WorkbenchDocument();
    const { made } = applyOperations(doc, [
      { op: 'add_group', name: 'Drawer', as: 'd' }, { op: 'make_component', id: '$d' },
      { op: 'copy', id: '$d', by: [0, 0, 8], as: 'e' },
      { op: 'add_box', name: 'Front', size: [12, 0.75, 6], parent: '$d', as: 'front' },
      { op: 'paint', id: '$d', color: '#112233' },
    ]);
    const other = doc.findGroup(made.e)!;
    expect(other.children.map((g) => g.name)).toEqual(['Front']);
    expect([...other.children[0].mesh.faces.values()][0].color).toBe('#112233');
    expect(new Set([...doc.root.walk()].map((g) => g.id)).size).toBe([...doc.root.walk()].length);
  });
  it('moves and turns in model directions, also inside a turned group', () => {
    const doc = new WorkbenchDocument();
    const { made } = applyOperations(doc, [
      { op: 'add_group', name: 'Case', as: 'case' }, { ...SHELF, parent: '$case' },
      { op: 'rotate', id: '$case', axis: 'z', degrees: 90, about: [0, 0, 0] },
      { op: 'move', id: '$shelf', by: [5, 0, 0] },
    ]);
    const b = doc.findGroup(made.shelf)!.worldBounds();
    expect(b.min.toArray().map((v) => +v.toFixed(6) || 0)).toEqual([-5, 0, 0]);
    expect(b.max.toArray().map((v) => +v.toFixed(6))).toEqual([5, 30, 0.75]);
    applyOperations(doc, [{ op: 'put_in', id: made.shelf, parent: 0 }]);
    expect(find(doc, 'Shelf').parent).toBe(doc.root);
    expect(find(doc, 'Shelf').worldBounds().min.x).toBeCloseTo(-5, 6);
  });
  it('material reaches every copy and the cut list counts them together', async () => {
    const s = await service();
    const { revision, made } = (await s.create('a.wb3d', 'imperial', [SHELF, { op: 'copy', id: '$shelf', by: [0, 0, 12], count: 2 }])) as { revision: string; made: Record<string, number> };
    await s.apply('a.wb3d', revision, [{ op: 'set', id: made.shelf, material: 'Oak' }]);
    expect((await s.cutList('a.wb3d')).rows).toMatchObject([{ name: 'Shelf', qty: 3, material: 'Oak', length: '2\' 6"', inches: [0.75, 10, 30] }]);
  });
});

it('WB-037: parts on a locked tag are refused', () => {
  const doc = new WorkbenchDocument();
  const { made } = applyOperations(doc, [{ ...SHELF, tag: 'Frame' }]);
  doc.setTagLocked('Frame', true);
  expect(() => applyOperations(doc, [{ op: 'paint', id: made.shelf, color: '#C8A064' }])).toThrow(/locked tag Frame/);
  expect(() => applyOperations(doc, [{ ...SHELF, parent: made.shelf }])).toThrow(/locked tag Frame/);
});

describe('WB-025: MCP server', () => {
  const talk = async (write: boolean, messages: unknown[]) => {
    const [input, output] = [new PassThrough(), new PassThrough()];
    const out = text(output);
    input.end(messages.map((m) => (typeof m === 'string' ? m : JSON.stringify({ jsonrpc: '2.0', ...(m as object) }))).join('\n'));
    await serve(await service(write), input, output);
    output.end();
    return (await out).trim().split('\n').map((l) => JSON.parse(l));
  };
  const call = (id: number, name: string, args: object = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } });

  it('greets, lists tools and says when it can’t understand', async () => {
    const r = await talk(false, [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' }, 'nonsense', { id: 3, method: 'resources/list' }, call(4, 'apply_operations'),
    ]);
    expect(r).toHaveLength(5);
    expect(r[0].result).toMatchObject({ protocolVersion: '2025-03-26', serverInfo: { name: 'workbench3d' } });
    expect(r[1].result.tools.map((t: { name: string }) => t.name)).toEqual(['list_models', 'read_model', 'cut_list', 'check_operations']);
    expect(r.slice(2).map((x) => x.error.code)).toEqual([-32700, -32601, -32602]);
  });
  it('makes and changes a model, and reports refusals as tool errors', async () => {
    const [made] = await talk(true, [call(1, 'create_model', { file: 'kitchen/a.wb3d', operations: [SHELF] })]);
    const { revision } = made.result.structuredContent;
    const [ok, stale, out] = await talk(true, [
      call(1, 'apply_operations', { file: 'kitchen/a.wb3d', revision, operations: [{ ...SHELF, name: 'Two', at: [0, 0, 12] }] }),
      call(2, 'apply_operations', { file: 'kitchen/a.wb3d', revision, operations: [SHELF] }),
      call(3, 'read_model', { file: '../secret.wb3d' }),
    ]);
    expect(ok.result.structuredContent.saved).toBe(true);
    expect(stale.result).toMatchObject({ isError: true });
    expect(stale.result.content[0].text).toMatch(/^conflict: /);
    expect(out.result.content[0].text).toMatch(/^outside-root: /);
  });
});
