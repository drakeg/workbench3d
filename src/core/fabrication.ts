// Part sizes and drilling as a table a shop can read or import. Every number is in the unit named at the top
// and in its column, and every row starts with the part ID that is on the sheets and in the cutting profiles.
import { layerName, type ProfileUnit } from './exportProfile';
import { type MachiningOp } from './joinery';
import type { ProfileItem, ProfileSet } from './profile';
import { MM_PER_INCH } from './units';

const quote = (v: string) => {
  // a name that starts like a formula must not run as one in a spreadsheet
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function profileSize(item: ProfileItem): { width: number; height: number } {
  const pts = item.paths.filter((p) => p.layer === 'CUT_OUTER').flatMap((p) => p.points);
  const span = (k: 'x' | 'y') => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]));
  return pts.length ? { width: span('x'), height: span('y') } : { width: 0, height: 0 };
}

export function exportFabricationCSV(set: ProfileSet, o: { unit: ProfileUnit; project: string; date: string; revision: string }): string {
  const k = o.unit === 'mm' ? MM_PER_INCH : 1;
  const n = (v: number | undefined) => (v === undefined ? '' : String(+(v * k).toFixed(o.unit === 'mm' ? 3 : 4) + 0));
  const u = `(${o.unit})`;
  const id = (i: ProfileItem) => (i.id === undefined ? '' : `P${i.id}`);
  const out = [
    `Project,${quote(o.project)}`, `Date,${o.date}`, `Model revision,${o.revision}`, `Units,${o.unit === 'mm' ? 'millimetres' : 'inches'}`, '',
    `Part ID,Part,Material,Width ${u},Height ${u},Thickness ${u},Holes on this side`,
    ...set.items.map((i) => { const s = profileSize(i); return [id(i), quote(i.name), quote(i.material ?? ''), n(s.width), n(s.height), n(i.thickness), i.holes?.length ?? 0].join(','); }),
  ];
  const holes = set.items.flatMap((i) => (i.holes ?? []).map((h) =>
    [id(i), quote(i.name), n(h.x), n(h.y), n(h.diameter), n(h.depth), layerName({ layer: 'DRILL', closed: true, points: [], depth: h.depth, circle: { c: null as never, r: h.diameter / 2 } }, o.unit), quote(h.note)].join(',')));
  if (holes.length) out.push('', `Part ID,Part,X from left ${u},Y from bottom ${u},Diameter ${u},Depth ${u},Layer,For`, ...holes);
  const other = set.items.flatMap((i) => (i.elsewhere ?? []).map((h: MachiningOp) =>
    [id(i), quote(i.name), quote(h.face), n(h.width), n(h.depth), quote(h.from), n(h.offset), quote(h.from2 ?? ''), n(h.offset2), h.count ?? 1, n(h.spacing), quote(h.note ?? '')].join(',')));
  if (other.length) out.push('', `Part ID,Drilling on another face,Face,Diameter ${u},Depth ${u},From,Offset ${u},From (2),Offset 2 ${u},Count,Spacing ${u},For`, ...other);
  if (set.warnings.length) out.push('', 'Check before cutting', ...set.warnings.map(quote));
  return out.join('\r\n') + '\r\n';
}
