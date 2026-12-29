// The parts of a model as cut-list rows, for the Cut List add-on and the command line.
import { Vector3 } from 'three';
import type { CutListRow } from './cutlistTable';
import type { Group, WorkbenchDocument } from './document';
import { Machining, machiningIsCurrent, opsKey, readMachining } from './joinery';
import { Notch, findNotch } from './notch';

export interface Row extends CutListRow {
  /** What the part is cut from, e.g. "2x4" or "3/4" plywood", when the Lumber add-on made it. */
  stock: string;
  band: number;
  notch: Notch | null;
  /** Part IDs, as printed on sheets and assembly plans. */
  ids?: number[];
  /** Joints and drilling recorded on the part. */
  machining: Machining | null;
  /** The part was resized after its joinery was worked out. */
  stale: boolean;
}

/** Every visible group that holds geometry of its own counts as a part, as in the printed shop views. */
export function cutParts(doc: WorkbenchDocument): Group[] {
  const out: Group[] = [];
  for (const g of doc.root.walk()) if (g !== doc.root && g.mesh.faces.size > 0 && doc.isGroupShown(g)) out.push(g);
  return out;
}

const key64 = (n: number) => Math.round(n * 64);
const sameNotch = (a: Notch | null, b: Notch | null) => (a && b ? key64(a.width) === key64(b.width) && key64(a.length) === key64(b.length) : a === b);

export function cutListRows(doc: WorkbenchDocument): Row[] {
  const rows: Row[] = [];
  for (const g of cutParts(doc)) {
    const s = g.mesh.bounds().getSize(new Vector3());
    const [t, w, l] = [s.x, s.y, s.z].sort((a, b) => a - b);
    const material = String(g.attributes.material ?? '');
    const stock = String(g.attributes.stock ?? '');
    // component copies are listed under the component's name, so twins land on one line
    const name = doc.partName(g);
    const band = Number(g.attributes.edgeBand) || 0;
    const notch = findNotch(g.mesh);
    const machining = readMachining(g.attributes.machining);
    const stale = !!machining && !machiningIsCurrent(machining, g.mesh);
    const ops = machining ? opsKey(machining.ops) : '';
    const existing = rows.find((r) => r.name === name && r.material === material && key64(r.t) === key64(t) && key64(r.w) === key64(w) && key64(r.l) === key64(l) && key64(r.band) === key64(band) && sameNotch(r.notch, notch) && r.stale === stale && (r.machining ? opsKey(r.machining.ops) : '') === ops);
    if (existing) { existing.qty++; existing.ids!.push(g.id); }
    else rows.push({ name, material, stock, t, w, l, qty: 1, band, notch, machining, stale, ids: [g.id] });
  }
  rows.sort((a, b) => a.material.localeCompare(b.material) || b.t - a.t || b.l - a.l);
  return rows;
}
