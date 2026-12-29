// First-party SketchUp files for the import tests (WB-024), written on the spot with openskp's
// writers, so the repo holds no one's drawings. Each model is written in both file families:
// the classic one (SketchUp 2017 and earlier) and the zipped one (2021 and later).
import { create, createVff } from 'openskp';
import { png } from './png';

export type Era = 'classic' | 'vff';
export const ERAS: Era[] = ['classic', 'vff'];

// The two writers share the calls used here, but not a TypeScript type.
type Builder = ReturnType<typeof create>;
const start = (era: Era): Builder => (era === 'classic' ? create() : (createVff({ guidSeed: 1, saveTime: 0, definitionTime: 0 }) as unknown as Builder));
const bytes = (b: Builder): ArrayBuffer => {
  const u = b.toBytes();
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
};
type P3 = [number, number, number];
type Def = Parameters<Parameters<Builder['addComponentDefinition']>[1]>[0];

/** A closed w × d × h box from the origin, faces pointing out. */
function boxFaces(d: Pick<Def, 'addFace'>, w: number, dp: number, h: number, material?: number): void {
  const o = material === undefined ? {} : { material };
  const faces: P3[][] = [
    [[0, 0, 0], [0, dp, 0], [w, dp, 0], [w, 0, 0]],
    [[0, 0, h], [w, 0, h], [w, dp, h], [0, dp, h]],
    [[0, 0, 0], [w, 0, 0], [w, 0, h], [0, 0, h]],
    [[w, 0, 0], [w, dp, 0], [w, dp, h], [w, 0, h]],
    [[w, dp, 0], [0, dp, 0], [0, dp, h], [w, dp, h]],
    [[0, dp, 0], [0, 0, 0], [0, 0, h], [0, dp, h]],
  ];
  for (const f of faces) d.addFace(f, o);
}

export const CORPUS: Record<string, (era: Era) => ArrayBuffer> = {
  /** One board placed plain, turned, mirrored, stretched and tilted. */
  transforms: (era) => {
    const b = start(era);
    const board = b.addComponentDefinition('Board', (d) => boxFaces(d, 10, 4, 1));
    b.addInstance(board, { name: 'Plain' });
    b.addInstance(board, { name: 'Turned', translation: [40, 0, 0], matrix3x3: [0, 1, 0, -1, 0, 0, 0, 0, 1] });
    b.addInstance(board, { name: 'Mirrored', translation: [0, 20, 0], matrix3x3: [-1, 0, 0, 0, 1, 0, 0, 0, 1] });
    b.addInstance(board, { name: 'Stretched', translation: [0, 40, 0], matrix3x3: [2, 0, 0, 0, 1, 0, 0, 0, 3] });
    const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    b.addInstance(board, { name: 'Tilted', translation: [0, 60, 5], matrix3x3: [c, 0, -s, 0, 1, 0, s, 0, c] });
    return bytes(b);
  },

  /** A drawer front inside a drawer inside a cabinet, the drawer used twice. */
  nested: (era) => {
    const b = start(era);
    const front = b.addComponentDefinition('Front', (d) => boxFaces(d, 12, 0.75, 6));
    const drawer = b.addComponentDefinition('Drawer', (d) => {
      boxFaces(d, 11, 18, 0.5);
      d.addInstance(front, { name: 'Front', translation: [-0.5, -0.75, 0] });
    });
    const cabinet = b.addComponentDefinition('Cabinet', (d) => {
      d.addInstance(drawer, { name: 'Top drawer', translation: [1, 0, 20] });
      d.addInstance(drawer, { name: 'Bottom drawer', translation: [1, 0, 10] });
    });
    b.addInstance(cabinet, { name: 'Cabinet', translation: [100, 50, 0], matrix3x3: [0, 1, 0, -1, 0, 0, 0, 0, 1] });
    return bytes(b);
  },

  /** Colour on faces, and colour on a placement that unpainted faces take. */
  paint: (era) => {
    const b = start(era);
    const oak = b.addMaterial('Oak', [200, 160, 100, 255]);
    const blue = b.addMaterial('Blue', [20, 60, 200, 255]);
    const block = b.addComponentDefinition('Block', (d) => {
      d.addFace([[0, 0, 0], [5, 0, 0], [5, 5, 0], [0, 5, 0]], { material: oak });
      d.addFace([[0, 0, 0], [5, 0, 0], [5, 0, 5], [0, 0, 5]]);
    });
    b.addInstance(block, { name: 'Unpainted' });
    b.addInstance(block, { name: 'Painted', translation: [10, 0, 0], material: blue });
    return bytes(b);
  },

  /** Tags, hidden things, scenes, guides, and the annotations that are reported as left out. */
  annotated: (era) => {
    const b = start(era);
    const hardware = b.addLayer('Hardware');
    const notes = b.addLayer('Notes', { hidden: true });
    const block = b.addComponentDefinition('Block', (d) => boxFaces(d, 6, 6, 6));
    b.addInstance(block, { name: 'Tagged', layer: hardware });
    b.addInstance(block, { name: 'On hidden tag', translation: [10, 0, 0], layer: notes });
    b.addInstance(block, { name: 'Hidden', translation: [20, 0, 0], hidden: true });
    b.addConstructionLine([0, -5, 0], { direction: [1, 0, 0] });
    b.addConstructionPoint([1, 2, 3]);
    b.addText('Check fit', [0, 0, 6]);
    b.addDimension([0, 0, 0], [6, 0, 0], 3);
    b.addSectionPlane([3, 3, 3], [0, 0, 1]);
    b.addScene('Front', [0, -100, 10], [0, 0, 10]);
    b.addScene('No hardware', [80, -80, 60], [0, 0, 0], { hiddenLayers: [hardware] });
    return bytes(b);
  },

  /** A 2 × 2 picture laid by default, placed with pins and turned, stretched and on a painted copy; glass. */
  textures: (era) => {
    const b = start(era);
    const checks = b.addTextureMaterial('Checks', png(2, 2, [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]]), 'checks.png', 4, 8);
    const glass = b.addMaterial('Glass', [100, 150, 200, 255], 0.4);
    const block = b.addComponentDefinition('Block', (d) => d.addFace([[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 6, 0]]));
    b.addFace([[0, 0, 0], [16, 0, 0], [16, 8, 0], [0, 8, 0]], { material: checks });
    b.addFace([[0, 0, 0], [16, 0, 0], [16, 0, 8], [0, 0, 8]], { material: checks, frontUv: [[[0, 0, 0], [0, 0]], [[0, 0, 8], [1, 0]], [[16, 0, 0], [0, -2]]] });
    b.addFace([[0, 20, 0], [10, 20, 0], [10, 20, 10], [0, 20, 10]], { material: glass });
    b.addInstance(block, { name: 'Papered', translation: [30, 0, 0], material: checks });
    b.addInstance(block, { name: 'Glazed', translation: [40, 0, 0], material: glass });
    return bytes(b);
  },

  /** Notes and dimensions, plain, with their own words, on a tag, hidden, and inside a part used twice. */
  labels: (era) => {
    const b = start(era);
    const tag = b.addLayer('Sizes');
    const shelf = b.addComponentDefinition('Shelf', (d) => {
      boxFaces(d, 30, 10, 1);
      d.addDimension([0, 0, 0], [30, 0, 0], -4);
      d.addText('Glue here', [0, 0, 1], [2, -3, 4]);
    });
    b.addInstance(shelf, { name: 'Lower' });
    b.addInstance(shelf, { name: 'Upper, turned', translation: [100, 0, 20], matrix3x3: [0, 1, 0, -1, 0, 0, 0, 0, 1] });
    b.addDimension([0, 0, 0], [6, 8, 0], [0, 5, 0]);
    b.addDimension([0, 50, 0], [12, 50, 0], [0, 0, 3], { text: 'about <>', layer: tag });
    b.addDimension([0, 60, 0], [12, 60, 0], 3, { hidden: true });
    b.addText('Two\nlines', [0, 50, 0], [0, 5, 5], { layer: tag });
    return bytes(b);
  },

  /** A panel with two cut-outs, one of them round, and an outline with no face. */
  cutouts: (era) => {
    const b = start(era);
    const round: P3[] = Array.from({ length: 24 }, (_, i) => [30 + 3 * Math.cos((i * Math.PI) / 12), 12 + 3 * Math.sin((i * Math.PI) / 12), 0]);
    b.addFace([[0, 0, 0], [48, 0, 0], [48, 24, 0], [0, 24, 0]], { holes: [[[4, 4, 0], [16, 4, 0], [16, 20, 0], [4, 20, 0]], round] });
    b.addPolyline([[0, 0, 5], [10, 0, 5], [10, 10, 5]]);
    return bytes(b);
  },
};
