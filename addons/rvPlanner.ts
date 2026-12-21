import type { AddOn, WorkbenchAPI } from '../src/plugins/api';
import type { Group } from '../src/core/document';
import {
  RV_BLOCKS,
  RV_BLOCK_KINDS,
  RV_TEMPLATES,
  insertRvBlock,
  insertRvFloorPlan,
  resizeRvBlock,
  rvBlockKind,
  rvBlockSize,
  rvTemplate,
  type RvBlockKind,
} from '../src/core/rvLayout';

/** The RV block a selection belongs to: a selected group or one of its parents. */
function selectedBlock(api: WorkbenchAPI): Group | null {
  for (const start of [...api.selection().groups, api.context()]) {
    for (let g: Group | null = start; g; g = g.parent) if (rvBlockKind(g)) return g;
  }
  return null;
}

function besideModel(api: WorkbenchAPI): [number, number, number] {
  const b = api.doc.bounds();
  return b.isEmpty() ? [0, 0, 0] : [b.max.x + 24, b.min.y, 0];
}

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));

const rvPlanner: AddOn = {
  id: 'workbench.rv-planner',
  name: 'RV Planner',
  version: '1.0.0',
  description: 'Starter RV floor plans and reusable appliance and furniture blocks with editable dimensions.',
  activate(api) {
    api.registerCommand({
      id: 'rv-planner.insert-plan',
      label: 'Insert RV Floor Plan…',
      run: async () => {
        const first = RV_TEMPLATES[0];
        const v = await api.ui.form('Insert RV floor plan', [
          { name: 'template', label: 'Starter plan', type: 'select', value: first.id, options: RV_TEMPLATES.map((t) => ({ value: t.id, label: t.name })) },
          { name: 'length', label: 'Interior length (leave 0 for template)', type: 'length', value: 0, min: 0 },
          { name: 'width', label: 'Interior width (leave 0 for template)', type: 'length', value: 0, min: 0 },
        ], 'Insert');
        if (!v) return;
        const t = rvTemplate(String(v.template));
        if (!t) return;
        const length = num(v.length) > 0 ? num(v.length) : t.length;
        const width = num(v.width) > 0 ? num(v.width) : t.width;
        try {
          const plan = api.transact('Insert RV Floor Plan', () => insertRvFloorPlan(api.doc, t.id, { parent: api.context(), origin: besideModel(api), length, width }));
          api.setSelection({ groups: [plan.id] });
          api.zoomExtents();
          api.ui.toast('RV floor plan inserted. Select a block and use Resize RV Block… to change its size. Sizes are planning defaults — check your actual appliances.');
        } catch (e) {
          api.ui.toast((e as Error).message, 'error');
        }
      },
    });

    api.registerCommand({
      id: 'rv-planner.insert-block',
      label: 'Insert RV Block…',
      run: async () => {
        const v = await api.ui.form('Insert RV block', [
          { name: 'kind', label: 'Block', type: 'select', value: RV_BLOCK_KINDS[0], options: RV_BLOCK_KINDS.map((k) => ({ value: k, label: RV_BLOCKS[k].label })) },
        ], 'Next');
        if (!v) return;
        const kind = String(v.kind) as RvBlockKind;
        const def = RV_BLOCKS[kind];
        if (!def) return;
        const s = await api.ui.form(`${def.label} size`, [
          { name: 'width', label: 'Width (X)', type: 'length', value: def.width, min: 0 },
          { name: 'depth', label: 'Depth (Y)', type: 'length', value: def.depth, min: 0 },
          { name: 'height', label: 'Height (Z)', type: 'length', value: def.height, min: 0 },
        ], 'Insert');
        if (!s) return;
        try {
          const g = api.transact('Insert RV Block', () =>
            insertRvBlock(api.doc, kind, { parent: api.context(), at: besideModel(api), size: { width: num(s.width), depth: num(s.depth), height: num(s.height) } }));
          api.setSelection({ groups: [g.id] });
        } catch (e) {
          api.ui.toast((e as Error).message, 'error');
        }
      },
    });

    api.registerCommand({
      id: 'rv-planner.resize-block',
      label: 'Resize RV Block…',
      run: async () => {
        const g = selectedBlock(api);
        if (!g) {
          api.ui.toast('Select an RV block or floor footprint first.', 'error');
          return;
        }
        const cur = rvBlockSize(g);
        const copies = g.componentId != null ? api.doc.instances(g.componentId).length : 1;
        const fields = [
          { name: 'width', label: 'Width (X)', type: 'length' as const, value: cur.width, min: 0 },
          { name: 'depth', label: 'Depth (Y)', type: 'length' as const, value: cur.depth, min: 0 },
          { name: 'height', label: 'Height (Z)', type: 'length' as const, value: cur.height, min: 0 },
          ...(copies > 1 ? [{ name: 'unique', label: `Only this copy (${copies} copies share this block)`, type: 'checkbox' as const, value: false }] : []),
        ];
        const v = await api.ui.form(`Resize ${g.name}`, fields, 'Resize');
        if (!v) return;
        const size = { width: num(v.width), depth: num(v.depth), height: num(v.height) };
        if (![size.width, size.depth, size.height].every((n) => Number.isFinite(n) && n > 0)) {
          api.ui.toast('Sizes must be greater than zero.', 'error');
          return;
        }
        api.transact('Resize RV Block', () => {
          if (v.unique) api.doc.makeUnique(g);
          resizeRvBlock(api.doc, g, size);
        });
      },
    });
  },
};
export default rvPlanner;
