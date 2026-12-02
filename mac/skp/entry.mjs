// The SketchUp reader for the native Mac app, run in JavaScriptCore.
// Bundled by scripts/build-mac-skp.mjs into mac/Sources/Workbench3D/Resources/skp-parser.js.
// It turns a .skp file into a small JSON description that Workbench3DKit's SkpImport converts
// into groups and components (the same steps as src/core/importSkp.ts in the web app).
import './polyfills.mjs';
import { parseSkp } from 'openskp';

const v3 = (p) => (p ? [p[0], p[1], p[2]] : null);

function definition(d) {
  return {
    id: d.id,
    name: d.name ?? '',
    isGroup: !!d.isGroup,
    isImage: !!d.isImage,
    vertices: d.vertices.map((v) => [v.id, v.x, v.y, v.z]),
    edges: d.edges.map((e) => [e.id, e.v1Id, e.v2Id, e.hidden ? 1 : 0]),
    faces: d.faces.map((f) => ({ n: v3(f.normal), m: f.materialId ?? null, loops: f.loops.map((l) => l.map((c) => [c.edgeId, c.orientation])) })),
    instances: d.instances.map((i) => ({
      ref: i.refIdx,
      name: i.name ?? '',
      matrix: Array.from(i.matrix ?? []),
      hidden: !!i.hidden,
      layer: i.layer ?? '',
      m: i.materialId ?? null,
      props: Object.fromEntries(Object.entries(i.properties ?? {}).map(([k, v]) => [k, String(v)])),
    })),
    texts: d.texts?.length ?? 0,
    dimensions: d.dimensions?.length ?? 0,
    sections: d.sectionPlanes?.length ?? 0,
    guideLines: (d.constructionLines ?? []).map((c) => [v3(c.point), v3(c.direction)]),
    guidePoints: (d.constructionPoints ?? []).map((p) => v3(p.position)),
  };
}

/** bytes: Uint8Array of a .skp file. Returns a JSON string, or throws with a readable message. */
globalThis.wb3dParseSkp = (bytes) => {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const m = parseSkp(buf);
  return JSON.stringify({
    version: String(m.version ?? ''),
    units: String(m.units ?? ''),
    materials: m.materials.map((x) => ({ id: x.id ?? null, color: [x.color.r, x.color.g, x.color.b], textured: !!x.texture })),
    layers: m.layers.map((l) => ({ name: l.name, hidden: !!l.hidden, color: [l.color.r, l.color.g, l.color.b] })),
    root: definition(m.root),
    definitions: [...m.definitions.values()].map(definition),
    pages: m.pages.map((p) => ({ name: p.name ?? '', eye: v3(p.eye), target: v3(p.target), parallel: !!p.parallel, hidden: p.hiddenLayers ?? [] })),
    dimensions: m.dimensions?.length ?? 0,
  });
};
