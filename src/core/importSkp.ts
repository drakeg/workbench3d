// Turns a parsed SketchUp model (from the `openskp` library) into Workbench3D groups.
//
// SketchUp and Workbench3D agree on the basics: lengths in inches, Z up, planar faces with
// holes, groups and components that are placements of shared geometry. So the import keeps
// the file's structure: every SketchUp group becomes a group, every component placement
// becomes an instance of one Workbench3D component, faces keep their colours, tags
// (layers), scenes and guide lines come across.
//
// Pictures, see-through paint, notes and linear dimensions come across too (WB-035). What the
// file has and Workbench3D can't show the same way is listed in `skipped`, never dropped quietly:
// section planes, placed images, screen text, soft edges, paint on the back of faces, and so on.
import type { Definition, Dimension as SkpDimension, Face as SkpFace, Instance, Material, SkpModel, TextEntity } from 'openskp';
import { Matrix4, Vector3 } from 'three';
import { DimensionRef, Group, Tag, V3, WorkbenchDocument } from './document';
import { addImage, addMaterial, pictureData } from './materials';
import { FacePaint, Mesh, TextureMap, edgeKey, textureAxes } from './mesh';

/** Annotations past this many are left out: each one is a label on screen. */
const MAX_LABELS = 2000;
/** Picture bytes kept from one file. */
const MAX_PICTURES = 48 * 1024 * 1024;

export interface SkpImportResult {
  /** The group that holds everything from the file. */
  group: Group;
  faces: number;
  groups: number;
  components: number;
  tags: number;
  scenes: number;
  /** Pictures used by textured materials. */
  textures: number;
  notes: number;
  dimensions: number;
  /** Things the file had that did not come across, or not exactly, for a message to the user. */
  skipped: string[];
}

/** SketchUp's default tag; geometry on it is "untagged". */
const DEFAULT_LAYERS = new Set(['Layer0', 'Untagged']);

/**
 * A placement's 4x4 transform. openskp gives 13 numbers: a 3x3 matrix in rows
 * (world = R·local), the translation, and a homogeneous scale that divides the result.
 */
export function skpMatrix(m: number[]): Matrix4 {
  if (m.length >= 16) return new Matrix4().fromArray(m); // a full column-major matrix
  if (m.length < 12) return new Matrix4();
  const w = m.length > 12 && m[12] !== 0 ? m[12] : 1;
  return new Matrix4().set(
    m[0] / w, m[1] / w, m[2] / w, m[9] / w,
    m[3] / w, m[4] / w, m[5] / w, m[10] / w,
    m[6] / w, m[7] / w, m[8] / w, m[11] / w,
    0, 0, 0, 1,
  );
}

function hex(c: { r: number; g: number; b: number }): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

function loopArea(pts: Vector3[], n: Vector3): number {
  const s = new Vector3();
  for (let i = 0; i < pts.length; i++) s.add(pts[i].clone().cross(pts[(i + 1) % pts.length]));
  return s.dot(n) / 2;
}

/**
 * Where a positioned picture lies, from SketchUp's 3x3 matrix (picture space to face plane), or
 * null if it can't be read. `exact` is false for a picture stretched by four pins, which is fitted
 * at three corners of the face instead.
 */
export function skpTexture(m: number[], n: Vector3, corners: Vector3[]): { uv: TextureMap; exact: boolean } | null {
  if (m.length < 9) return null;
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const inv = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det);
  const [x, y] = textureAxes(n);
  // [px, py, 1] · inv, a row vector
  const at = (px: number, py: number) => [0, 1, 2].map((k) => px * inv[k] + py * inv[3 + k] + inv[6 + k]);
  const plane = (u: number[], v: number[]): TextureMap => {
    const row = ([p, q, r]: number[]) => [x.x * p + y.x * q, x.y * p + y.y * q, x.z * p + y.z * q, r];
    return [...row(u), ...row(v)] as TextureMap;
  };
  const w = inv[8];
  if (Math.abs(inv[2]) < 1e-9 && Math.abs(inv[5]) < 1e-9) {
    if (Math.abs(w) < 1e-12) return null;
    return { uv: plane([inv[0] / w, inv[3] / w, inv[6] / w], [inv[1] / w, inv[4] / w, inv[7] / w]), exact: true };
  }
  const flat = corners.map((p) => [p.dot(x), p.dot(y)]);
  const area = (p: number[], q: number[], r: number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const far = (from: number[]) => flat.reduce((best, p) => (Math.hypot(p[0] - from[0], p[1] - from[1]) > Math.hypot(best[0] - from[0], best[1] - from[1]) ? p : best));
  const p = flat[0];
  const q = far(p);
  const r = flat.reduce((best, s) => (Math.abs(area(p, q, s)) > Math.abs(area(p, q, best)) ? s : best));
  const k = area(p, q, r);
  const uvs = [p, q, r].map(([px, py]) => at(px, py)).map((t) => [t[0] / t[2], t[1] / t[2]]);
  if (Math.abs(k) < 1e-9 || !uvs.flat().every(Number.isFinite)) return null;
  const fit = (j: number) => {
    const du = uvs[1][j] - uvs[0][j];
    const dv = uvs[2][j] - uvs[0][j];
    const gx = (du * (r[1] - p[1]) - dv * (q[1] - p[1])) / k;
    const gy = (dv * (q[0] - p[0]) - du * (r[0] - p[0])) / k;
    return [gx, gy, uvs[0][j] - gx * p[0] - gy * p[1]];
  };
  return { uv: plane(fit(0), fit(1)), exact: false };
}

/**
 * The offset of a dimension line from what it measures, and the measured points. A dimension held
 * to one direction measures only along it, so its far point is moved to keep the length SketchUp shows.
 */
export function skpDimension(d: SkpDimension): { a: Vector3; b: Vector3; offset: Vector3; moved: boolean } | null {
  if (!d.a || !d.b) return null;
  const a = new Vector3(...d.a);
  const b = new Vector3(...d.b);
  const along = b.clone().sub(a);
  if (along.length() < 1e-6) return null;
  let offset: Vector3;
  if (d.offsetVector) offset = new Vector3(...d.offsetVector);
  else {
    // the two file families store the plane's normal and X axis the other way round
    const dir = along.clone().normalize();
    const axes = [d.normal, d.planeX].filter((v) => v !== null).map((v) => new Vector3(...v));
    const normal = axes.sort((p, q) => Math.abs(p.dot(dir)) - Math.abs(q.dot(dir)))[0] ?? new Vector3(0, 0, 1);
    offset = normal.clone().cross(dir).normalize().multiplyScalar(d.offset);
  }
  if (offset.length() < 1e-6) return { a, b, offset, moved: false };
  const off = offset.clone().normalize();
  const skew = along.dot(off);
  const moved = Math.abs(skew) > 1e-4 * along.length();
  if (moved) b.addScaledVector(off, -skew);
  return b.distanceTo(a) < 1e-6 ? null : { a, b, offset, moved };
}

/** Build the mesh of one definition, in its own coordinates. `paint` says how each face is painted. */
function definitionMesh(def: Definition, paint: (f: SkpFace, corners: Vector3[]) => FacePaint): Mesh {
  const mesh = new Mesh();
  const vid = new Map<number, number>();
  const pos = new Map(def.vertices.map((v) => [v.id, new Vector3(v.x, v.y, v.z)]));
  const vertex = (id: number): number | undefined => {
    let v = vid.get(id);
    if (v === undefined) {
      const p = pos.get(id);
      if (!p) return undefined;
      v = mesh.newVertex(p);
      vid.set(id, v);
    }
    return v;
  };
  const edges = new Map(def.edges.map((e) => [e.id, e]));
  const usedEdges = new Set<number>();

  for (const f of def.faces) {
    const loops: number[][] = [];
    for (const loop of f.loops) {
      const ids: number[] = [];
      for (const ce of loop) {
        const e = edges.get(ce.edgeId);
        if (!e) continue;
        usedEdges.add(e.id);
        const start = ce.orientation >= 0 ? e.v1Id : e.v2Id;
        const v = vertex(start);
        if (v !== undefined && ids[ids.length - 1] !== v) ids.push(v);
      }
      if (ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
      if (ids.length >= 3) loops.push(ids);
    }
    if (loops.length === 0) continue;
    const n = new Vector3(...f.normal);
    // The outer loop is the one with the largest area; the rest are holes.
    let outerIdx = 0;
    let best = -1;
    loops.forEach((l, i) => {
      const a = Math.abs(loopArea(l.map((id) => mesh.v(id)), n));
      if (a > best) {
        best = a;
        outerIdx = i;
      }
    });
    let outer = loops[outerIdx];
    if (loopArea(outer.map((id) => mesh.v(id)), n) < 0) outer = [...outer].reverse();
    const holes = loops.filter((_, i) => i !== outerIdx);
    mesh.addFace(outer, holes, paint(f, outer.map((id) => mesh.v(id))));
  }

  // Edges that bound no face are loose lines.
  for (const e of def.edges) {
    if (usedEdges.has(e.id) || e.hidden) continue;
    const a = vertex(e.v1Id);
    const b = vertex(e.v2Id);
    if (a !== undefined && b !== undefined && a !== b) mesh.lines.add(edgeKey(a, b));
  }
  return mesh;
}

/**
 * Add everything in a SketchUp model to `doc`, inside one new group named `name` placed
 * in `parent` (the model root by default). Call it inside a transaction for undo.
 */
export function importSkpModel(doc: WorkbenchDocument, model: SkpModel, name: string, parent: Group = doc.root): SkpImportResult {
  const result: SkpImportResult = { group: doc.newGroup(name), faces: 0, groups: 0, components: 0, tags: 0, scenes: 0, textures: 0, notes: 0, dimensions: 0, skipped: [] };
  const skipped = new Set<string>();

  // Paint: a flat colour always, and a document material when there is a picture or it is see-through.
  const paints = new Map<number, { name: string; color: string; material?: number; textured: boolean }>();
  const pictures = new Set<string>();
  let pictureBytes = 0;
  const texture = (m: Material) => {
    const t = m.texture;
    if (!t) return undefined;
    if (!t.data?.length) return void skipped.add('pictures missing from the file (their faces use the flat colour)');
    if (!(t.width > 0 && t.height > 0)) return void skipped.add('pictures without a size (their faces use the flat colour)');
    if (pictureBytes + t.data.length > MAX_PICTURES) return void skipped.add('pictures past 48 MB in one file (their faces use the flat colour)');
    const data = pictureData(t.data);
    if (!data) return void skipped.add('pictures in a format browsers can’t show, such as TIFF (their faces use the flat colour)');
    if (m.colorized) skipped.add('tinting of pictures (they keep their own colours)');
    pictureBytes += t.data.length;
    const image = addImage(doc, data);
    pictures.add(image);
    return { image, width: t.width, height: t.height };
  };
  const byId = new Map(model.materials.filter((m) => m.id != null).map((m) => [m.id!, m]));
  // read on first use, so paint nothing uses costs nothing
  const paintOf = (id: number | null) => {
    const m = id == null ? undefined : byId.get(id);
    if (!m) return undefined;
    let p = paints.get(m.id!);
    if (!p) {
      const color = hex(m.color);
      const pic = texture(m);
      const opacity = Math.max(0, Math.min(1, m.transparency));
      const material = pic || opacity < 1 ? addMaterial(doc, { name: m.name, color, ...(opacity < 1 ? { opacity } : {}), ...(pic ? { texture: pic } : {}) }) : undefined;
      paints.set(m.id!, (p = { name: m.name, color, material, textured: !!pic }));
    }
    return p;
  };
  const facePaint = (inherited: number | null) => (f: SkpFace, corners: Vector3[]): FacePaint => {
    const own = f.materialId ?? null;
    const p = paintOf(own) ?? paintOf(inherited);
    if (f.backMaterialId != null && f.backMaterialId !== f.materialId) skipped.add('paint on the back of faces');
    if (f.hidden) skipped.add('hiding of single faces (they are shown)');
    if (!p) return {};
    const out: FacePaint = { color: p.color, material: p.material };
    if (!p.textured || own == null) return out;
    if (f.uvProjected) skipped.add('projected pictures (laid flat on each face instead)');
    else if (f.uvTransform) {
      const t = skpTexture(f.uvTransform, new Vector3(...f.normal), corners);
      if (!t?.exact) skipped.add('exact fit of pictures stretched by four pins (fitted at three corners)');
      if (t) out.uv = t.uv;
    }
    return out;
  };
  /** The names of the materials a definition's faces use, kept as part data. */
  const nameCache = new Map<string, string[]>();
  const materialNames = (def: Definition, inherited: number | null) => {
    const key = `${def.id}|${inherited ?? ''}`;
    let names = nameCache.get(key);
    if (!names) {
      const all = def.faces.map((f) => (paintOf(f.materialId) ?? paintOf(inherited))?.name).filter((x): x is string => !!x);
      nameCache.set(key, (names = [...new Set(all)].sort()));
    }
    return [...names];
  };

  // Tags
  for (const l of model.layers) {
    if (DEFAULT_LAYERS.has(l.name) || doc.tags.some((t) => t.name === l.name)) continue;
    const tag: Tag = { name: l.name, visible: !l.hidden, color: hex(l.color) };
    doc.tags.push(tag);
    result.tags++;
  }
  const tagOf = (layer: string) => (layer && !DEFAULT_LAYERS.has(layer) && doc.tags.some((t) => t.name === layer) ? layer : '');

  // One Workbench3D component per SketchUp component definition that gets placed.
  const componentIds = new Map<number, number>();
  const componentFor = (def: Definition): number => {
    let id = componentIds.get(def.id);
    if (id === undefined) {
      id = doc.nextItemId++;
      doc.components.push({ id, name: def.name || 'Component' });
      componentIds.set(def.id, id);
      result.components++;
    }
    return id;
  };

  // Definition meshes are built once per (definition, inherited paint).
  const meshCache = new Map<string, Mesh>();
  const meshOf = (def: Definition, inherited: number | null): Mesh => {
    const key = `${def.id}|${inherited ?? ''}`;
    let m = meshCache.get(key);
    if (!m) {
      m = definitionMesh(def, facePaint(inherited));
      meshCache.set(key, m);
    }
    return m.clone();
  };

  const place = (inst: Instance, into: Group, inherited: number | null, depth: number) => {
    const def = model.definitions.get(inst.refIdx);
    if (!def) return;
    if (def.isImage) {
      skipped.add('images');
      return;
    }
    if (depth > 64) {
      skipped.add('components nested more than 64 deep');
      return;
    }
    const paint = paintOf(inst.materialId) ? inst.materialId : inherited;
    const g = doc.newGroup(inst.name || def.name || (def.isGroup ? 'Group' : 'Component'));
    g.matrix.copy(skpMatrix(inst.matrix));
    g.mesh = meshOf(def, paint);
    g.hidden = inst.hidden;
    g.tag = tagOf(inst.layer);
    if (!def.isGroup) g.componentId = componentFor(def);
    if (Object.keys(inst.properties).length) g.attributes = { sketchup: { ...inst.properties } };
    const names = materialNames(def, paint);
    if (names.length) g.attributes = { ...g.attributes, sketchupMaterials: names };
    result.groups++;
    result.faces += g.mesh.faces.size;
    into.add(g);
    for (const child of def.instances) place(child, g, paint, depth + 1);
    annotate(def, g);
  };

  // Notes and dimensions, in world coordinates, once for every placement of what holds them.
  // like SketchUp, what holds a note can hide it too: by its tag, or by being hidden itself
  const onTag = (layer: string | undefined, g: Group) => {
    let tag = tagOf(layer ?? '');
    for (let p: Group | null = g; p && !tag; p = p.parent) tag = p.tag;
    return tag ? { tag } : {};
  };
  const inHidden = (g: Group) => {
    for (let p: Group | null = g; p; p = p.parent) if (p.hidden) return true;
    return false;
  };
  const arr = (v: Vector3): V3 => [v.x, v.y, v.z];
  let corners: Map<string, { g: Group; v: number }[]> | null = null;
  const cell = (p: Vector3) => p.toArray().map((x) => Math.round(x * 1000) || 0).join();
  /** The corner at a point, if it's in the annotation's own group or only one part has one there. */
  const attach = (p: Vector3, own: Group): DimensionRef | undefined => {
    if (!corners) {
      corners = new Map();
      for (const g of result.group.walk()) {
        const m = g.worldMatrix();
        for (const [v, q] of g.mesh.verts) {
          const key = cell(q.clone().applyMatrix4(m));
          const list = corners.get(key);
          if (list) list.push({ g, v });
          else corners.set(key, [{ g, v }]);
        }
      }
    }
    const here = corners.get(cell(p)) ?? [];
    const hit = here.find((x) => x.g === own) ?? (here.length === 1 ? here[0] : undefined);
    return hit && { group: hit.g.id, vertex: hit.v, local: arr(hit.g.mesh.v(hit.v)) };
  };
  const pending: (() => void)[] = [];
  const annotate = (def: Definition, g: Group) => {
    if (def.sectionPlanes.length) skipped.add('section planes');
    if (def.edges.some((e) => e.soft || e.smooth)) skipped.add('softened and smoothed edges (they are drawn)');
    for (const t of def.texts) pending.push(() => addNote(t, g));
    for (const d of def.dimensions) pending.push(() => addDimension(d, g));
  };
  const room = () => {
    if (result.notes + result.dimensions < MAX_LABELS) return true;
    skipped.add(`notes and dimensions past the first ${MAX_LABELS}`);
    return false;
  };
  const addNote = (t: TextEntity, g: Group) => {
    const text = t.text.trim();
    if (!text) return;
    if (t.hidden || inHidden(g)) return void skipped.add('hidden notes');
    if (t.leaderType === 0 || !t.point) return void skipped.add('text fixed to the screen');
    if (!room()) return;
    const m = g.worldMatrix();
    const p = new Vector3(...t.point).applyMatrix4(m);
    let offset = new Vector3();
    if (t.leader && t.leaderType === 1) {
      // held in the saved view's frame: across and up the screen
      const c = model.camera;
      if (c) {
        const look = new Vector3(...c.target).sub(new Vector3(...c.eye)).normalize();
        const right = look.clone().cross(new Vector3(...c.up)).normalize();
        offset = right.clone().multiplyScalar(t.leader[0]).addScaledVector(right.cross(look), t.leader[1]);
      }
    } else if (t.leader) offset = new Vector3(...t.point).add(new Vector3(...t.leader)).applyMatrix4(m).sub(p);
    const ref = attach(p, g);
    doc.notes.push({ id: doc.nextItemId++, text, point: arr(p), ...(offset.length() > 1e-6 ? { offset: arr(offset) } : {}), ...(ref ? { ref } : {}), ...onTag(t.layer, g) });
    result.notes++;
  };
  const addDimension = (d: SkpDimension, g: Group) => {
    if (d.hidden || inHidden(g)) return void skipped.add('hidden dimensions');
    const s = skpDimension(d);
    if (!s) return void skipped.add('dimensions without two readable points, such as radius and angle ones');
    if (!room()) return;
    const m = g.worldMatrix();
    const [a, b] = [s.a.clone().applyMatrix4(m), s.b.clone().applyMatrix4(m)];
    const offset = s.a.clone().add(s.offset).applyMatrix4(m).sub(a);
    // one that measures along a direction is left where it is: its far point is not a corner
    const refA = s.moved ? undefined : attach(a, g);
    const refB = s.moved ? undefined : attach(b, g);
    doc.dimensions.push({ id: doc.nextItemId++, a: arr(a), b: arr(b), offset: arr(offset), ...(refA ? { refA } : {}), ...(refB ? { refB } : {}), ...(d.text.trim() ? { text: d.text.trim() } : {}), ...onTag(d.layer, g) });
    result.dimensions++;
  };

  // The model's own top-level geometry and placements.
  const top = result.group;
  parent.add(top);
  top.mesh = definitionMesh(model.root, facePaint(null));
  const topNames = materialNames(model.root, null);
  if (topNames.length) top.attributes = { sketchupMaterials: topNames };
  result.faces += top.mesh.faces.size;
  for (const inst of model.root.instances) place(inst, top, null, 0);
  annotate(model.root, top);
  // some files list dimensions only on the model
  if (![model.root, ...model.definitions.values()].some((d) => d.dimensions.length)) for (const d of model.dimensions) pending.push(() => addDimension(d, top));
  for (const add of pending) add();
  result.textures = pictures.size;
  if (model.unreadRootEntities > 0) {
    skipped.add(`${model.unreadRootEntities} thing${model.unreadRootEntities === 1 ? '' : 's'} the reader couldn’t read: geometry may be missing, so check against the original`);
  }

  // Guides
  for (const c of model.root.constructionLines) {
    doc.guides.push({ id: doc.nextItemId++, point: [...c.point], dir: [...c.direction] });
  }
  for (const p of model.root.constructionPoints) doc.guides.push({ id: doc.nextItemId++, point: [...p.position] });

  // Scenes (only into a model that has none, so they don't mix with the user's own)
  if (doc.scenes.length === 0) {
    for (const p of model.pages) {
      if (!p.eye || !p.target) continue;
      doc.scenes.push({
        name: p.name || `Scene ${doc.scenes.length + 1}`,
        camera: { position: [...p.eye], target: [...p.target], perspective: !p.parallel },
        hiddenTags: p.hiddenLayers.filter((n) => doc.tags.some((t) => t.name === n)),
      });
      result.scenes++;
    }
  }

  result.skipped = [...skipped];
  return result;
}

/** Read .skp bytes. Loads the parser on first use (it's large, so it isn't in the main bundle). */
export async function parseSkpFile(bytes: ArrayBuffer): Promise<SkpModel> {
  const { parseSkp } = await import('openskp');
  return parseSkp(bytes);
}
