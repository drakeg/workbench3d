import { describe, expect, it } from 'vitest';
import { buildScene, parseSkp } from 'openskp';
import { Box3, Vector3 } from 'three';
import { Group, WorkbenchDocument } from '../src/core/document';
import { collectTriangles } from '../src/core/export';
import { importSkpModel } from '../src/core/importSkp';
import { collectRows } from '../addons/cutlist';
import * as THREE from 'three';
import { CORPUS, ERAS, Era } from './helpers/skpCorpus';

const r = (v: number) => +v.toFixed(3) || 0;

function load(name: string, era: Era) {
  const file = CORPUS[name](era);
  const doc = new WorkbenchDocument();
  const result = doc.transact('Import', () => importSkpModel(doc, parseSkp(file), name));
  return { file, doc, result, part: (n: string) => [...result.group.walk()].find((g) => g.name === n)! };
}

function volume(g: Group): number {
  return collectTriangles(g).reduce((v, t) => v + t.a.dot(t.b.clone().cross(t.c)) / 6, 0);
}

function boundsOf(g: Group): Box3 {
  const box = new Box3();
  for (const t of collectTriangles(g)) for (const p of [t.a, t.b, t.c]) box.expandByPoint(p);
  return box;
}

/** The imported model in words: enough to notice any lost, moved, resized or repainted part. */
function describeModel(doc: WorkbenchDocument) {
  const group = (g: Group): unknown => {
    const b = g.worldBounds();
    return {
      name: g.name,
      ...(g.componentId != null ? { component: doc.component(g.componentId)?.name } : {}),
      ...(g.tag ? { tag: g.tag } : {}),
      ...(g.hidden ? { hidden: true } : {}),
      faces: g.mesh.faces.size,
      ...(g.mesh.lines.size ? { lines: g.mesh.lines.size } : {}),
      colors: [...new Set([...g.mesh.faces.values()].map((f) => f.color ?? 'none'))].sort(),
      bounds: b.isEmpty() ? 'empty' : [b.min.toArray().map(r).join(' '), b.max.toArray().map(r).join(' ')].join(' to '),
      ...(g.children.length ? { parts: g.children.map(group) } : {}),
    };
  };
  return {
    model: doc.root.children.map(group),
    components: doc.components.map((c) => c.name),
    tags: doc.tags.map((t) => `${t.name}${t.visible ? '' : ' (hidden)'}`),
    scenes: doc.scenes.map((s) => ({ name: s.name, position: s.camera.position.map(r), target: s.camera.target.map(r), hiddenTags: s.hiddenTags })),
    guides: doc.guides.map((g) => ({ point: g.point.map(r), dir: g.dir?.map(r) })),
    ...(doc.materials.length ? { materials: doc.materials.map((m) => ({ name: m.name, color: m.color, opacity: m.opacity, size: m.texture && [m.texture.width, m.texture.height] })) } : {}),
    ...(doc.notes.length ? { notes: doc.notes.map((n) => ({ text: n.text, point: n.point.map(r), offset: n.offset?.map(r), tag: n.tag, on: n.ref && doc.findGroup(n.ref.group)?.name })) } : {}),
    ...(doc.dimensions.length ? { dimensions: doc.dimensions.map((d) => ({ a: d.a.map(r), b: d.b.map(r), offset: d.offset.map(r), text: d.text, tag: d.tag, on: [d.refA, d.refB].map((x) => (x ? doc.findGroup(x.group)?.name : 'free')) })) } : {}),
  };
}

describe.each(ERAS)('WB-024: SketchUp import corpus, %s files', (era) => {
  it.each(Object.keys(CORPUS))('%s matches its model snapshot', (name) => {
    const { doc, result } = load(name, era);
    expect({ ...describeModel(doc), skipped: [...result.skipped].sort() }).toMatchSnapshot();
  });

  it.each(Object.keys(CORPUS).filter((n) => !['annotated', 'labels'].includes(n)))('%s lands where openskp’s own scene puts it', (name) => {
    const { file, result } = load(name, era);
    const s = buildScene(file).bounds!;
    // openskp's scene is in metres, Y-up: (x, y, z) -> (x, z, -y)
    const inches = (v: number[]) => new Vector3(v[0], -v[2], v[1]).multiplyScalar(1 / 0.0254);
    const ref = new Box3().setFromPoints([inches(s.min), inches(s.max)]);
    const box = boundsOf(result.group);
    if (name === 'cutouts') ref.max.z = Math.max(0, box.max.z); // the loose outline has no triangles
    expect(box.min.distanceTo(ref.min)).toBeLessThan(1e-3);
    expect(box.max.distanceTo(ref.max)).toBeLessThan(1e-3);
  });

  it('turned, mirrored, stretched and tilted copies keep their volume and stay one component', () => {
    const { part } = load('transforms', era);
    const names = ['Plain', 'Turned', 'Mirrored', 'Stretched', 'Tilted'];
    expect(new Set(names.map((n) => part(n).componentId)).size).toBe(1);
    expect(names.map((n) => r(Math.abs(volume(part(n)))))).toEqual([40, 40, 40, 240, 40]);
    expect(volume(part('Plain'))).toBeGreaterThan(0); // faces point out
  });

  it('nested component copies count in the cut list', () => {
    const { doc, part } = load('nested', era);
    expect(part('Top drawer').componentId).toBe(part('Bottom drawer').componentId);
    const rows = collectRows({ doc, THREE } as never);
    expect(rows.map((x) => [x.name, x.qty]).sort()).toEqual([['Drawer', 2], ['Front', 2]]);
  });

  it('is one exact undo step, and survives save and reopen', () => {
    for (const name of Object.keys(CORPUS)) {
      const { doc } = load(name, era);
      const again = new WorkbenchDocument();
      again.load(doc.serialize());
      expect(again.serialize()).toBe(doc.serialize());
      doc.undo();
      expect(doc.serialize()).toBe(new WorkbenchDocument().serialize());
    }
  });

  it('a cut-off file is refused with an error, or read, but never hangs or half-imports', () => {
    const file = CORPUS.nested(era);
    for (const part of [0, 0.02, 0.3, 0.7, 0.98]) {
      const doc = new WorkbenchDocument();
      const before = doc.serialize();
      try {
        doc.transact('Import', () => importSkpModel(doc, parseSkp(file.slice(0, Math.floor(file.byteLength * part))), 'cut off'));
      } catch (e) {
        expect(e).toBeInstanceOf(Error);
        expect(doc.serialize()).toBe(before);
        expect(doc.canUndo()).toBe(false);
      }
    }
  });
});

it('both file families import to the same model', () => {
  for (const name of Object.keys(CORPUS)) expect(describeModel(load(name, 'vff').doc), name).toEqual(describeModel(load(name, 'classic').doc));
});

it('a file that isn’t SketchUp is refused', () => {
  expect(() => parseSkp(new TextEncoder().encode('ISO-10303-21; not a SketchUp file').buffer as ArrayBuffer)).toThrow();
});
