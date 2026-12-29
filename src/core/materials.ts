/**
 * Materials a flat face colour can't express: pictures and see-through paint. Faces refer to them
 * by id and keep a flat `color` beside it, which exports, drawings and cut lists use.
 *
 * Picture data is kept apart from the material and named by its content, so two materials can share
 * one picture and undo steps don't each hold a copy.
 */
import type { Group } from './document';
import type { Face } from './mesh';

export interface MaterialDef {
  id: number;
  name: string;
  color: string;
  /** 0 (clear) to 1 (solid, the default). */
  opacity?: number;
  /** A picture and the size of one repeat, in inches. */
  texture?: { image: string; width: number; height: number };
}
export interface ImageJSON {
  id: string;
  /** A base64 data: address. Never a link, so opening a model fetches nothing. */
  data: string;
}

const DATA = /^data:image\/(?:png|jpeg|gif|bmp|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** The picture type of some bytes, by their signature; null for anything a browser may not draw. */
export function pictureType(b: Uint8Array): string | null {
  const has = (at: number, ...sig: number[]) => sig.every((v, i) => b[at + i] === v);
  if (has(0, 0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (has(0, 0xff, 0xd8, 0xff)) return 'jpeg';
  if (has(0, 0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (has(0, 0x42, 0x4d)) return 'bmp';
  if (has(0, 0x52, 0x49, 0x46, 0x46) && has(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  return null;
}

/** Bytes as a data: address, or null if they aren't a supported picture. */
export function pictureData(bytes: Uint8Array): string | null {
  const type = pictureType(bytes);
  if (!type) return null;
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/${type};base64,${btoa(s)}`;
}

/** A short name for some text's content (cyrb53). Not a security check. */
export function contentId(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}-${text.length.toString(36)}`;
}

interface Holder {
  materials: MaterialDef[];
  images: Map<string, string>;
  nextItemId: number;
}

/** Store a picture and return its id. */
export function addImage(doc: Holder, data: string): string {
  let id = contentId(data);
  while (doc.images.has(id) && doc.images.get(id) !== data) id += '_';
  doc.images.set(id, data);
  return id;
}

/** Add a material, or find the one just like it. */
export function addMaterial(doc: Holder, m: Omit<MaterialDef, 'id'>): number {
  const key = (x: Omit<MaterialDef, 'id'>) => JSON.stringify([x.name, x.color, x.opacity ?? 1, x.texture?.image, x.texture?.width, x.texture?.height]);
  const same = doc.materials.find((x) => key(x) === key(m));
  if (same) return same.id;
  const id = doc.nextItemId++;
  doc.materials.push({ ...m, id });
  return id;
}

export function adoptMaterials(doc: Holder, defs: MaterialDef[], images: ImageJSON[]): Map<number, number> {
  const pictures = new Map(checkImages(images).map((i) => [i.id, addImage(doc, i.data)]));
  const ids = new Map<number, number>();
  for (const { id, ...m } of checkMaterials(defs)) {
    if (m.texture) {
      const image = pictures.get(m.texture.image);
      if (image) m.texture.image = image;
      else delete m.texture;
    }
    ids.set(id, addMaterial(doc, m));
  }
  return ids;
}

/** Point faces at their materials' new ids; a material that didn't come along leaves the flat colour. */
export function remapMaterials(faces: Iterable<Face>, ids: ReadonlyMap<number, number>): void {
  for (const f of faces) {
    if (f.material == null) continue;
    const id = ids.get(f.material);
    if (id != null) f.material = id;
    else {
      delete f.material;
      delete f.uv;
    }
  }
}

export function usedMaterials(root: Group, materials: MaterialDef[]): MaterialDef[] {
  const used = new Set<number>();
  for (const g of root.walk()) for (const f of g.mesh.faces.values()) if (f.material != null) used.add(f.material);
  return materials.filter((m) => used.has(m.id));
}

const size = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function checkMaterials(raw: unknown): MaterialDef[] {
  if (raw === undefined) return [];
  const ok = Array.isArray(raw) && raw.every((m) =>
    m && Number.isInteger(m.id) && typeof m.name === 'string' && /^#[0-9a-f]{6}$/i.test(m.color) &&
    (m.opacity === undefined || (typeof m.opacity === 'number' && m.opacity >= 0 && m.opacity <= 1)) &&
    (m.texture === undefined || (m.texture && typeof m.texture.image === 'string' && size(m.texture.width) && size(m.texture.height))));
  if (!ok) throw new Error('Invalid Workbench3D project: malformed materials');
  return structuredClone(raw as MaterialDef[]);
}

export function checkImages(raw: unknown): ImageJSON[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || !raw.every((i) => i && typeof i.id === 'string' && typeof i.data === 'string' && DATA.test(i.data))) {
    throw new Error('Invalid Workbench3D project: malformed pictures');
  }
  return raw as ImageJSON[];
}
