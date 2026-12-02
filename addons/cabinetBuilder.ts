import type { AddOn, WorkbenchAPI } from '../src/plugins/api';
import type { Group } from '../src/core/document';
import {
  CABINET_DEFAULTS,
  CABINET_TYPE_NAMES,
  CabinetRecipe,
  CabinetType,
  buildCabinetInto,
  cabinetName,
  cabinetParts,
  insertCabinet,
  recipeOf,
  validateCabinet,
} from '../src/core/cabinetBuilder';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The cabinet a selection belongs to: the selected group or the group being edited, or one of their parents. */
function selectedCabinet(api: WorkbenchAPI): Group | null {
  const starts = [...api.selection().groups, api.context()];
  for (const g0 of starts) for (let g: Group | null = g0; g; g = g.parent) if (recipeOf(g)) return g;
  return null;
}

/**
 * The Cabinet Builder dialog. Resolves with the recipe, or null if cancelled.
 * Fields take any unit (34 1/2", 876mm); the parts list and problems update as you type.
 */
async function askRecipe(api: WorkbenchAPI, start: CabinetRecipe, editing: boolean): Promise<CabinetRecipe | null> {
  const f = api.units.format;
  let r: CabinetRecipe = { ...start };
  const form = document.createElement('form');
  form.className = 'cabinet-builder';
  form.addEventListener('submit', (e) => e.preventDefault());
  const len = (name: keyof CabinetRecipe, label: string, hint = '') =>
    `<label>${label} <input name="${name}" type="text" inputmode="decimal" size="8" value="${esc(f(r[name] as number))}" ${hint ? `title="${esc(hint)}"` : ''}></label>`;
  const render = () => {
    form.innerHTML = `
      <div class="cb-type segmented" role="radiogroup" aria-label="Cabinet type">
        ${(['base', 'wall', 'tall'] as CabinetType[])
          .map((t) => `<button type="button" role="radio" data-type="${t}" aria-checked="${r.type === t}">${CABINET_TYPE_NAMES[t]}</button>`)
          .join('')}
      </div>
      <fieldset><legend>Size (outside)</legend>
        ${len('width', 'Width')} ${len('depth', 'Depth', 'Carcass depth, not counting the doors')} ${len('height', 'Height', r.type === 'wall' ? '' : 'Including the toe kick')}
      </fieldset>
      <fieldset><legend>Material</legend>
        ${len('thickness', 'Sheet thickness', '3/4" plywood is often 23/32"')} ${len('backThickness', 'Back')}
        <label>Material <input name="material" type="text" size="10" value="${esc(r.material)}"></label>
      </fieldset>
      <fieldset><legend>Inside and doors</legend>
        <label>Shelves <input name="shelves" type="number" min="0" max="12" step="1" value="${r.shelves}"></label>
        <label>Doors <select name="doors">${[0, 1, 2].map((n) => `<option value="${n}" ${r.doors === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        ${len('reveal', 'Door gap')}
        ${r.type === 'wall' ? '' : `${len('toeKickHeight', 'Toe kick height')} ${len('toeKickDepth', 'set back')}`}
        ${r.type === 'base' ? `<label class="check"><input name="stretchers" type="checkbox" ${r.stretchers ? 'checked' : ''}> Stretchers instead of a top (for a countertop)</label>` : ''}
      </fieldset>
      <div class="cb-summary" aria-live="polite"></div>`;
    summary();
  };
  const summary = () => {
    const el = form.querySelector<HTMLElement>('.cb-summary')!;
    const problems = validateCabinet(r);
    if (problems.length) {
      el.innerHTML = `<p class="error">${problems.map(esc).join('<br>')}</p>`;
      return;
    }
    const counts = new Map<string, { n: number; size: string; stock: string }>();
    for (const p of cabinetParts(r)) {
      const name = p.component ?? p.name;
      const [t, w, l] = [...p.size].sort((a, b) => a - b);
      const k = `${name}|${p.stock}`;
      const c = counts.get(k);
      if (c) c.n++;
      else counts.set(k, { n: 1, size: `${f(l)} × ${f(w)} × ${f(t)}`, stock: p.stock });
    }
    el.innerHTML = `<p class="muted">${esc(cabinetName(r))}: ${[...counts.values()].reduce((n, c) => n + c.n, 0)} parts</p>
      <table class="cutlist compact"><tbody>${[...counts.entries()]
        .map(([k, c]) => `<tr><td>${c.n}</td><td>${esc(k.split('|')[0])}</td><td>${esc(c.size)}</td><td class="muted">${esc(c.stock)}</td></tr>`)
        .join('')}</tbody></table>`;
  };
  form.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-type]');
    if (!b) return;
    const type = b.dataset.type as CabinetType;
    if (type === r.type) return;
    // keep the material choices, take the new type's typical sizes
    r = { ...CABINET_DEFAULTS[type], thickness: r.thickness, backThickness: r.backThickness, material: r.material, backMaterial: r.backMaterial };
    render();
  });
  form.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const name = t.name as keyof CabinetRecipe;
    if (!name) return;
    if (name === 'material') r = { ...r, material: t.value.trim() || 'Plywood', backMaterial: t.value.trim() || 'Plywood' };
    else if (name === 'shelves') r = { ...r, shelves: Number(t.value) };
    else if (name === 'doors') r = { ...r, doors: Number(t.value) as 0 | 1 | 2 };
    else if (name === 'stretchers') r = { ...r, stretchers: (t as HTMLInputElement).checked };
    else {
      const v = api.units.parse(t.value);
      t.toggleAttribute('aria-invalid', v === null);
      if (v === null) return;
      r = { ...r, [name]: v };
    }
    summary();
  });
  render();
  for (;;) {
    const choice = await api.ui.dialog(editing ? 'Edit Cabinet' : 'Cabinet Builder', form, ['Cancel', editing ? 'Rebuild Cabinet' : 'Build Cabinet'], { wide: true });
    if (choice !== 'Build Cabinet' && choice !== 'Rebuild Cabinet') return null;
    const problems = validateCabinet(r);
    if (!problems.length) return r;
    api.ui.toast(problems[0], 'error');
  }
}

const cabinetBuilder: AddOn = {
  id: 'workbench.cabinet-builder',
  name: 'Cabinet Builder',
  version: '1.0.0',
  description: 'Build a base, wall or tall cabinet from its sizes: sides, top or stretchers, bottom, back, shelves, toe kick and doors, ready for the Cut List. Select a cabinet and choose Edit Cabinet to change it.',
  activate(api) {
    const last = (): CabinetRecipe => {
      try {
        const saved = JSON.parse(api.storage.get('last') ?? 'null');
        if (saved?.type in CABINET_DEFAULTS) return { ...CABINET_DEFAULTS[saved.type as CabinetType], ...saved };
      } catch {
        /* first use */
      }
      return { ...CABINET_DEFAULTS.base };
    };
    const build = async () => {
      const r = await askRecipe(api, last(), false);
      if (!r) return;
      api.storage.set('last', JSON.stringify(r));
      const bounds = api.doc.bounds();
      // next to whatever is already there, like a row of cabinets
      const origin: [number, number, number] = bounds.isEmpty() ? [0, 0, r.type === 'wall' ? 54 : 0] : [bounds.max.x, Math.max(0, bounds.min.y), r.type === 'wall' ? 54 : 0];
      const cab = api.transact(`Build ${cabinetName(r)}`, () => insertCabinet(api.doc, r, api.context(), origin));
      api.setSelection({ groups: [cab.id] });
      api.zoomExtents();
      api.ui.toast(`${cabinetName(r)} built: ${cab.children.length} parts. Open Cut List to lay them out on sheets.`);
    };
    const edit = async () => {
      const cab = selectedCabinet(api);
      if (!cab) {
        api.ui.toast('Select a cabinet made with the Cabinet Builder first.', 'error');
        return;
      }
      const r = await askRecipe(api, recipeOf(cab)!, true);
      if (!r) return;
      const id = cab.id;
      api.transact(`Edit ${cab.name}`, () => {
        const g = api.doc.findGroup(id)!;
        buildCabinetInto(api.doc, g, r);
        g.name = cabinetName(r);
      });
      api.setSelection({ groups: [id] });
      api.ui.toast(`Rebuilt as ${cabinetName(r)}.`);
    };
    api.registerCommand({ id: 'cabinet.build', label: 'Cabinet Builder…', run: build });
    api.registerCommand({ id: 'cabinet.edit', label: 'Edit Cabinet…', run: edit });
    api.registerTool({
      id: 'cabinet-builder',
      name: 'Cabinet Builder',
      icon: api.icons.cabinet,
      activate: (app) => {
        void (selectedCabinet(api) ? edit() : build());
        app.setTool('select');
      },
    });
  },
};

export default cabinetBuilder;
