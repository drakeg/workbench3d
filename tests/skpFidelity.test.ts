import { describe, expect, it } from 'vitest';
import { computeFaceUv, create, faceUvBasis, parseSkp } from 'openskp';
import type { Face, SkpModel } from 'openskp';
import { Matrix4, Vector3 } from 'three';
import { WorkbenchDocument, dimensionText } from '../src/core/document';
import { importSkpModel, skpDimension, skpTexture } from '../src/core/importSkp';
import { checkImages, pictureType, remapMaterials } from '../src/core/materials';
import { Mesh, paintFace } from '../src/core/mesh';
import { CORPUS, ERAS, Era } from './helpers/skpCorpus';
import { png } from './helpers/png';

type P3 = [number, number, number];
const RED = png(1, 1, [[255, 0, 0]]);

function imported(model: SkpModel) {
  const doc = new WorkbenchDocument();
  const result = doc.transact('Import', () => importSkpModel(doc, model, 'm'));
  return { doc, result };
}
const load = (name: string, era: Era) => imported(parseSkp(CORPUS[name](era)));
const uvAt = (t: number[], p: Vector3) => [t[0] * p.x + t[1] * p.y + t[2] * p.z + t[3], t[4] * p.x + t[5] * p.y + t[6] * p.z + t[7]];
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5));

describe.each(ERAS)('WB-035: pictures and paint, %s files', (era) => {
  it('lays every picture where the reader’s own mapping puts it', () => {
    const model = parseSkp(CORPUS.textures(era));
    const { doc, result } = imported(model);
    const mesh = result.group.mesh;
    let checked = 0;
    for (const f of model.root.faces) {
      const mat = model.materials.find((m) => m.id === f.materialId)!;
      if (!mat.texture) continue;
      const mine = [...mesh.faces.values()].find((x) => mesh.normal(x).distanceTo(new Vector3(...f.normal)) < 1e-6 && doc.materials.find((m) => m.id === x.material)?.texture)!;
      const basis = faceUvBasis(f.normal) as unknown as { xr: P3; yr: P3 } | [P3, P3];
      const [xr, yr] = Array.isArray(basis) ? basis : [basis.xr, basis.yr];
      for (const id of mesh.faceVertexIds(mine)) {
        const p = mesh.v(id);
        const [u, v] = uvAt(mesh.textureMap(mine), p);
        close([u / 8, v / 4], computeFaceUv(p.toArray() as P3, xr, yr, f.uvTransform, 8, 4));
        checked++;
      }
    }
    expect(checked).toBe(8);
  });

  it('keeps see-through paint, the picture’s bytes and material names, and passes them to unpainted parts', () => {
    const { doc, result } = load('textures', era);
    expect(result.textures).toBe(1);
    const [data] = doc.images.values();
    expect(data).toMatch(/^data:image\/png;base64,/);
    const part = (n: string) => result.group.children.find((g) => g.name === n)!;
    const of = (n: string) => doc.materials.find((m) => m.id === [...part(n).mesh.faces.values()][0].material);
    expect(of('Papered')?.name).toBe('Checks');
    expect(of('Glazed')?.opacity).toBeCloseTo(0.4, 5);
    expect(part('Papered').attributes.sketchupMaterials).toEqual(['Checks']);
  });

  it('dimensions and notes follow the part they were on', () => {
    const { doc, result } = load('labels', era);
    const lower = result.group.children.find((g) => g.name === 'Lower')!;
    const [size, note] = [doc.dimensions[0], doc.notes[0]];
    doc.transact('Move', () => lower.matrix.premultiply(new Matrix4().makeTranslation(0, 0, 7)));
    expect(size.a).toEqual([0, 0, 7]);
    expect(size.b).toEqual([30, 0, 7]);
    expect(note.point).toEqual([0, 0, 8]);
    doc.transact('Delete', () => lower.parent!.remove(lower));
    expect(size.detached && note.detached).toBe(true);
    expect(dimensionText(doc.dimensions.find((d) => d.text)!, '1\'')).toBe('about 1\'');
  });
});

describe('WB-035: what can’t come across is said', () => {
  const skippedFor = (change: (m: SkpModel) => void, name = 'textures') => {
    const model = parseSkp(CORPUS[name]('classic'));
    change(model);
    const { doc, result } = imported(model);
    return { doc, result, text: result.skipped.join('; ') };
  };
  it('pictures that are missing, unreadable, tinted or projected', () => {
    const tex = (m: SkpModel) => m.materials.find((x) => x.texture)!;
    const gone = skippedFor((m) => { tex(m).texture!.data = null; });
    expect(gone.text).toContain('missing from the file');
    expect(gone.doc.images.size).toBe(0);
    expect([...gone.result.group.mesh.faces.values()][0].color).toBe('#7f7f3f'); // flat colour instead
    expect(skippedFor((m) => { tex(m).texture!.data = new Uint8Array([0x49, 0x49, 42, 0]); }).text).toContain('format browsers can’t show');
    expect(skippedFor((m) => { tex(m).colorized = true; }).text).toContain('tinting');
    expect(skippedFor((m) => { m.root.faces.find((f) => f.uvTransform)!.uvProjected = true; }).text).toContain('projected');
  });
  it('unread records, back paint, hidden faces and labels without a place', () => {
    expect(skippedFor((m) => { m.unreadRootEntities = 3; }).text).toContain('3 things the reader couldn’t read');
    expect(skippedFor((m) => { (m.root.faces[0] as Face).backMaterialId = 999; }).text).toContain('back of faces');
    expect(skippedFor((m) => { (m.root.faces[0] as Face).hidden = true; }).text).toContain('hiding of single faces');
    expect(skippedFor((m) => { m.root.dimensions[0].a = null; }, 'labels').text).toContain('without two readable points');
    const b = create();
    b.addText('Title', [0, 0, 0], undefined, { screenPosition: [0.1, 0.2] });
    expect(imported(parseSkp(b.toBytes())).result.skipped).toEqual(['text fixed to the screen']);
  });
  it('a clean file reports nothing', () => expect(load('textures', 'vff').result.skipped).toEqual([]));
});

describe('SketchUp geometry helpers', () => {
  it('fits a four-pin picture at three corners and says it is not exact', () => {
    const corners = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]].map((p) => new Vector3(...(p as P3)));
    const t = skpTexture([1, 0, 0.01, 0, 1, 0, 0, 0, 1], new Vector3(0, 0, 1), corners)!;
    expect(t.exact).toBe(false);
    expect(t.uv.every(Number.isFinite)).toBe(true);
    close(uvAt(t.uv, corners[0]), [0, 0]);
    expect(skpTexture([0, 0, 0, 0, 0, 0, 0, 0, 0], new Vector3(0, 0, 1), corners)).toBeNull();
  });
  it('a dimension held to one direction keeps the length SketchUp shows', () => {
    const base = { text: '', hidden: false, planeX: null, normal: null, offset: 0 };
    const d = skpDimension({ ...base, a: [0, 0, 0], b: [12, 5, 0], offsetVector: [0, -3, 0] })!;
    expect(d.a.distanceTo(d.b)).toBeCloseTo(12, 9);
    expect(d.moved).toBe(true);
    expect(skpDimension({ ...base, a: [1, 1, 1], b: [1, 1, 1] })).toBeNull();
  });
});

describe('painted geometry', () => {
  const square = () => {
    const doc = new WorkbenchDocument();
    const image = 'data:image/png;base64,AAAA';
    const ids = doc.adoptMaterials([{ id: 9, name: 'P', color: '#112233', texture: { image: 'x', width: 4, height: 4 } }], [{ id: 'x', data: image }]);
    const g = doc.newGroup('G');
    const f = g.mesh.addPolygon([[0, 0, 5], [10, 0, 5], [10, 10, 5], [0, 10, 5]].map((p) => new Vector3(...(p as P3))))!;
    Object.assign(f, { color: '#112233', material: ids.get(9) });
    doc.root.add(g);
    return { doc, g, f };
  };
  it('a picture rides along when geometry moves, turns, is split or merged', () => {
    const { g, f } = square();
    f.uv = [1, 0, 0, 2, 0, 1, 0, 3];
    const m = new Matrix4().makeRotationZ(0.7).setPosition(3, 4, 5);
    const at = new Vector3(2, 9, 5);
    const before = uvAt(g.mesh.textureMap(f), at);
    const into = new Mesh();
    const { faces } = into.merge(g.mesh, m);
    close(uvAt(into.faces.get(faces[0])!.uv!, at.clone().applyMatrix4(m)), before);
    const a = g.mesh.vertexAt(new Vector3(5, 0, 5));
    const b = g.mesh.vertexAt(new Vector3(5, 10, 5));
    g.mesh.addLine(a, b);
    expect(g.mesh.faces.size).toBe(2);
    for (const half of g.mesh.faces.values()) expect(half.uv).toEqual([1, 0, 0, 2, 0, 1, 0, 3]);
  });
  it('push/pull keeps the picture on the face and papers the new sides', () => {
    const { g, f } = square();
    g.mesh.pushPull(f.id, 3);
    expect([...g.mesh.faces.values()].every((x) => x.material === f.material)).toBe(true);
  });
  it('painting takes the picture off', () => {
    const { doc, f } = square();
    doc.transact('Paint', () => paintFace(f, '#ffffff'));
    expect(doc.toJSON().materials).toBeUndefined();
    expect(doc.toJSON().images).toBeUndefined();
    doc.undo();
    expect(doc.toJSON().images).toHaveLength(1);
  });
  it('undo steps don’t hold picture data', () => {
    const { doc } = square();
    doc.transact('Edit', () => doc.root.children[0].name = 'H');
    expect(JSON.stringify((doc as unknown as { undoStack: unknown }).undoStack)).not.toContain('base64');
  });
  it('a missing material leaves the flat colour', () => {
    const { f } = square();
    remapMaterials([f], new Map());
    expect(f).toMatchObject({ color: '#112233' });
    expect(f.material).toBeUndefined();
  });
});

describe('file safety', () => {
  it('a model without pictures or notes is written as before, so older versions open it', () => {
    const keys = Object.keys(new WorkbenchDocument().toJSON());
    for (const k of ['materials', 'images', 'notes']) expect(keys).not.toContain(k);
  });
  it('refuses pictures that are links or scripts, and leaves the open model alone', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Edit', () => doc.root.add(doc.newGroup('Mine')));
    const before = doc.serialize();
    for (const data of ['https://example.com/a.png', 'data:image/svg+xml;base64,AAAA', 'data:text/html;base64,AAAA']) {
      expect(() => checkImages([{ id: 'a', data }])).toThrow('malformed pictures');
      expect(() => doc.load(JSON.stringify({ ...new WorkbenchDocument().toJSON(), images: [{ id: 'a', data }] }))).toThrow();
    }
    expect(() => doc.load(JSON.stringify({ ...new WorkbenchDocument().toJSON(), notes: [{ id: 1, text: 5 }] }))).toThrow('malformed note');
    expect(doc.serialize()).toBe(before);
  });
  it('knows pictures by their bytes, not their name', () => {
    expect(pictureType(RED)).toBe('png');
    expect(pictureType(new TextEncoder().encode('<svg onload=…>'))).toBeNull();
  });
});
