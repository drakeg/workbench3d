import type { AddOn } from '../src/plugins/api';
import { type JointKind, addJoint, defaultJoint, findContact } from '../src/core/joinery';

const NAMES: Record<JointKind, string> = { dado: 'Dado or rabbet', mortise: 'Mortise and tenon', dowel: 'Dowels' };

const joinery: AddOn = {
  id: 'workbench.joinery',
  name: 'Joinery',
  version: '1.0.0',
  description: 'Select two parts that touch and choose Add Joint to cut a dado, rabbet or mortise and tenon, or to place dowel holes. The Cut List prints the measurements from named edges.',
  activate(api) {
    const run = async () => {
      const picked = api.selection().groups;
      if (picked.length !== 2) {
        api.ui.toast('Select the two parts to join first.', 'error');
        return;
      }
      const ids = picked.map((g) => g.id);
      let host = '';
      let part = '';
      try {
        const c = findContact(picked[0], picked[1]);
        [host, part] = [c.host.name, c.part.name];
      } catch (e) {
        api.ui.toast((e as Error).message, 'error');
        return;
      }
      const first = await api.ui.form(`Join “${part}” to “${host}”`, [
        { name: 'kind', label: 'Joint', type: 'select', value: 'dado', options: (Object.keys(NAMES) as JointKind[]).map((value) => ({ value, label: NAMES[value] })) },
      ], 'Next');
      if (!first) return;
      const spec = defaultJoint(first.kind as JointKind);
      const answer = await api.ui.form(NAMES[spec.kind], [
        { name: 'depth', label: spec.kind === 'dado' ? 'Depth' : spec.kind === 'mortise' ? 'Tenon length' : 'Dowel length in each part', type: 'length', value: spec.depth },
        ...(spec.kind === 'dado' ? [] : [{ name: 'thickness', label: spec.kind === 'mortise' ? 'Tenon thickness' : 'Dowel diameter', type: 'length' as const, value: spec.thickness }]),
        ...(spec.kind === 'mortise' ? [{ name: 'shoulder', label: 'Shoulder at each edge', type: 'length' as const, value: spec.shoulder, min: 0 }] : []),
        ...(spec.kind === 'dowel' ? [{ name: 'count', label: 'Dowels', type: 'number' as const, value: spec.count, min: 1 }] : [{ name: 'fit', label: 'Fit clearance', type: 'length' as const, value: spec.fit, min: 0, help: 'Added to the width of the cut so the parts go together.' }]),
      ], 'Add Joint');
      if (!answer) return;
      try {
        const result = api.transact('Add Joint', () => {
          const [a, b] = ids.map((id) => api.doc.findGroup(id));
          if (!a || !b) throw new Error('One of the parts is gone.');
          return addJoint(api.doc, a, b, { ...spec, ...answer });
        });
        api.setSelection({ groups: ids });
        api.ui.toast(`Joined “${result.part}” to “${result.host}”. ${result.warnings.length ? `Check: ${result.warnings.join(' ')}` : 'Measurements are in Cut List → Joinery.'}`);
      } catch (e) {
        api.ui.toast((e as Error).message, 'error');
      }
    };
    api.registerCommand({ id: 'joinery.add', label: 'Add Joint…', run });
  },
};

export default joinery;
