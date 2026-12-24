import type { AddOn, WorkbenchAPI } from '../src/plugins/api';
import type { Group } from '../src/core/document';
import { formatEditableLength } from '../src/core/units';
import {
  CABINET_DEFAULTS,
  CABINET_TYPE_NAMES,
  CabinetRecipe,
  CabinetType,
  buildCabinetInto,
  JOINERY,
  cabinetHardware,
  cabinetName,
  cabinetNotes,
  cabinetParts,
  insertCabinet,
  insertRun,
  parseWidths,
  SHAKER,
  recipeOf,
  sharedChoices,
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
async function askRecipe(api: WorkbenchAPI, start: CabinetRecipe, editing: boolean): Promise<{ recipe: CabinetRecipe; run: number[] | null; uppers: boolean } | null> {
  const f = api.units.format;
  // fields show the exact number: a 1/64" clearance mustn't read as 0
  const exact = (n: number) => formatEditableLength(n, api.units.settings());
  let r: CabinetRecipe = { ...start };
  let runText = '';
  let uppers = false;
  const form = document.createElement('form');
  form.className = 'cabinet-builder';
  form.addEventListener('submit', (e) => e.preventDefault());
  /** What an empty field of the recipe means. */
  const fallback = (name: keyof CabinetRecipe): number => {
    if (name === 'doorThickness') return r.thickness;
    if (name === 'bottomRailWidth') return r.railWidth ?? SHAKER.railWidth;
    return ({ ...SHAKER, ...JOINERY } as unknown as Record<string, number>)[name];
  };
  const pick = (name: keyof CabinetRecipe, label: string, options: [string, string][], value: unknown) =>
    `<label>${label} <select name="${name}">${options.map(([v, text]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
  const len = (name: keyof CabinetRecipe, label: string, hint = '') =>
    `<label>${label} <input name="${name}" type="text" inputmode="decimal" size="8" value="${esc(exact((r[name] as number | undefined) ?? fallback(name)))}" ${hint ? `title="${esc(hint)}"` : ''}></label>`;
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
        <label>Back material <input name="backMaterial" type="text" size="10" value="${esc(r.backMaterial)}"></label>
      </fieldset>
      <fieldset><legend>Joinery</legend>
        ${pick('joinery', 'Panels', [['butt', 'Butt joints'], ['dado', 'Dados and rabbets']], r.joinery ?? 'butt')}
        ${pick('backJoint', 'Back', [['captured', 'Between the sides'], ['rabbet', 'In a rabbet'], ['groove', 'In a groove']], r.backJoint ?? 'captured')}
        ${r.shelves ? pick('shelfMount', 'Shelves', [['adjustable', 'Adjustable, on pins'], ['fixed', 'Fixed']], r.shelfMount ?? 'adjustable') : ''}
        ${r.joinery === 'dado' || (r.backJoint ?? 'captured') !== 'captured' ? `${len('dadoDepth', 'Depth')} ${len('fitClearance', 'Fit clearance', 'Added to the width of dados and grooves so the panels go in')}` : ''}
        ${r.backJoint === 'groove' ? len('backInset', 'Groove from back edge') : ''}
        <label class="check"><input name="hardware" type="checkbox" ${r.hardware ? 'checked' : ''}> Hinge and shelf-pin drilling</label>
        ${r.hardware && r.doors ? len('hingeInset', 'Hinge from door end', 'Centre of the first hinge cup') : ''}
        ${r.hardware && r.doors === 1 ? pick('hingeSide', 'Hinges on', [['left', 'Left'], ['right', 'Right']], r.hingeSide ?? 'left') : ''}
      </fieldset>
      <fieldset><legend>Inside and doors</legend>
        <label>Shelves <input name="shelves" type="number" min="0" max="12" step="1" value="${r.shelves}"></label>
        <label>Doors <select name="doors">${[0, 1, 2].map((n) => `<option value="${n}" ${r.doors === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        ${len('reveal', 'Door gap')}
        ${r.type === 'wall' ? '' : `${len('toeKickHeight', 'Toe kick height')} ${len('toeKickDepth', 'set back')}`}
        ${r.type === 'base' ? `<label class="check"><input name="stretchers" type="checkbox" ${r.stretchers ? 'checked' : ''}> Stretchers instead of a top (for a countertop)</label>` : ''}
      </fieldset>
      ${
        r.doors
          ? `<fieldset><legend>Door style</legend>
        <label>Style <select name="doorStyle"><option value="slab" ${(r.doorStyle ?? 'slab') === 'slab' ? 'selected' : ''}>Slab</option><option value="shaker" ${r.doorStyle === 'shaker' ? 'selected' : ''}>Shaker (frame and panel)</option></select></label>
        ${len('doorThickness', 'Thickness')}
        ${
          r.doorStyle === 'shaker'
            ? `${len('stileWidth', 'Stiles')} ${len('railWidth', 'Rails')} ${len('bottomRailWidth', 'Bottom rail')}
               <label>Middle rails <input name="midRails" type="number" min="0" max="3" step="1" value="${r.midRails ?? 0}"></label>
               ${len('panelThickness', 'Panel')} ${len('panelClearance', 'Panel play', 'Total, so the panel can move with the seasons')} ${len('grooveDepth', 'Groove depth')}
               <label>Panel material <input name="panelMaterial" type="text" size="9" value="${esc(r.panelMaterial ?? r.material)}"></label>
               ${pick('doorJoint', 'Rail joint', [['stub', 'Stub tongues'], ['mortise', 'Mortise and tenon']], r.doorJoint ?? 'stub')} ${r.doorJoint === 'mortise' ? len('tenonLength', 'Tenon length') : ''}
               <label>Frame wood <input name="frameMaterial" type="text" size="9" value="${esc(r.frameMaterial ?? SHAKER.frameMaterial)}"></label>`
            : ''
        }
      </fieldset>`
          : ''
      }
      ${
        editing
          ? ''
          : `<fieldset><legend>Run (optional)</legend>
        <label>Widths <input name="run" type="text" size="18" placeholder="15, 24, 36" value="${esc(runText)}" title="Build several cabinets side by side, one per width"></label>
        ${r.type === 'base' ? `<label class="check"><input name="uppers" type="checkbox" ${uppers ? 'checked' : ''}> Matching wall cabinets above</label>` : ''}
      </fieldset>`
      }
      <div class="cb-summary" aria-live="polite"></div>`;
    summary();
  };
  const runWidths = () => (runText.trim() ? parseWidths(runText, api.units.parse) : null);
  const summary = () => {
    const el = form.querySelector<HTMLElement>('.cb-summary')!;
    const widths = runWidths();
    const problems = runText.trim() && !widths ? ['Run widths must be lengths separated by commas, like 15, 24, 36.'] : validateCabinet(r);
    if (widths && !problems.length) {
      const all = widths.flatMap((w) => validateCabinet({ ...r, width: w }).map((p) => `${f(w)}: ${p}`));
      if (all.length) problems.push(...all);
    }
    if (problems.length) {
      el.innerHTML = `<p class="error">${problems.map(esc).join('<br>')}</p>`;
      return;
    }
    // with a run, preview the first cabinet in it
    const shown = widths && widths.length ? { ...r, width: widths[0] } : r;
    const counts = new Map<string, { n: number; size: string; stock: string }>();
    const count = (name: string, size: number[], stock: string) => {
      const [t, w, l] = [...size].sort((a, b) => a - b);
      const k = `${name}|${stock}|${f(l)}|${f(w)}`;
      const c = counts.get(k);
      if (c) c.n++;
      else counts.set(k, { n: 1, size: `${f(l)} × ${f(w)} × ${f(t)}`, stock });
    };
    for (const p of cabinetParts(shown)) {
      if (p.pieces) {
        // a shaker door: list its stiles, rails and panel at cutting size
        for (const piece of p.pieces) {
          const lo = [Infinity, Infinity, Infinity];
          const hi = [-Infinity, -Infinity, -Infinity];
          for (const b of piece.boxes) for (let i = 0; i < 3; i++) {
            lo[i] = Math.min(lo[i], b.at[i]);
            hi[i] = Math.max(hi[i], b.at[i] + b.size[i]);
          }
          count(piece.name, hi.map((v, i) => v - lo[i]), piece.stock);
        }
      } else count(p.component ?? p.name, p.size, p.stock);
    }
    const head = widths
      ? `${widths.length} ${CABINET_TYPE_NAMES[r.type].toLowerCase()}s side by side (${widths.map(f).join(' + ')} = ${f(widths.reduce((a, b) => a + b, 0))})${uppers && r.type === 'base' ? ', with matching wall cabinets' : ''}. Parts of the first, ${f(widths[0])} wide:`
      : `${esc(cabinetName(r))}: ${[...counts.values()].reduce((n, c) => n + c.n, 0)} parts`;
    el.innerHTML = `<p class="muted">${head}</p>
      <table class="cutlist compact"><tbody>${[...counts.entries()]
        .map(([k, c]) => `<tr><td>${c.n}</td><td>${esc(k.split('|')[0])}</td><td>${esc(c.size)}</td><td class="muted">${esc(c.stock)}</td></tr>`)
        .join('')}</tbody></table>
      ${widths ? '' : cabinetHardware(shown).map((h) => `<p>${h.qty} × ${esc(h.name)}</p>`).join('')}
      ${cabinetNotes(shown).map((n) => `<p class="muted">${esc(n)}</p>`).join('')}`;
  };
  form.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-type]');
    if (!b) return;
    const type = b.dataset.type as CabinetType;
    if (type === r.type) return;
    // keep the material choices, take the new type's typical sizes
    r = { ...CABINET_DEFAULTS[type], ...sharedChoices(r) };
    render();
  });
  form.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const name = t.name as keyof CabinetRecipe;
    if (!name) return;
    if ((t.name as string) === 'run') runText = t.value;
    else if ((t.name as string) === 'uppers') uppers = (t as HTMLInputElement).checked;
    else if (name === 'doorStyle') {
      r = { ...r, doorStyle: t.value as 'slab' | 'shaker' };
      render();
      return;
    } else if (name === 'joinery' || name === 'backJoint' || name === 'shelfMount' || name === 'doorJoint' || name === 'hingeSide') {
      r = { ...r, [name]: t.value } as CabinetRecipe;
      render();
      form.querySelector<HTMLElement>(`[name=${name}]`)?.focus();
      return;
    } else if (name === 'hardware') {
      r = { ...r, hardware: (t as HTMLInputElement).checked };
      render();
      form.querySelector<HTMLElement>('[name=hardware]')?.focus();
      return;
    } else if (name === 'midRails') r = { ...r, midRails: Number(t.value) };
    else if (name === 'backMaterial') r = { ...r, backMaterial: t.value.trim() || 'Plywood' };
    else if (name === 'panelMaterial') r = { ...r, panelMaterial: t.value.trim() || undefined };
    else if (name === 'frameMaterial') r = { ...r, frameMaterial: t.value.trim() || SHAKER.frameMaterial };
    else if (name === 'material') {
      // the back and door panels follow the carcass until they are given their own material
      const material = t.value.trim() || 'Plywood';
      const same = r.backMaterial === r.material;
      r = { ...r, material, ...(same ? { backMaterial: material } : {}) };
      const field = (n: string, v: string) => { const el = form.querySelector<HTMLInputElement>(`[name=${n}]`); if (el) el.value = v; };
      field('backMaterial', r.backMaterial);
      field('panelMaterial', r.panelMaterial ?? r.material);
    }
    else if (name === 'shelves') r = { ...r, shelves: Number(t.value) };
    else if (name === 'doors') {
      r = { ...r, doors: Number(t.value) as 0 | 1 | 2 };
      render();
      return;
    }
    else if (name === 'stretchers') r = { ...r, stretchers: (t as HTMLInputElement).checked };
    else {
      const v = api.units.parse(t.value);
      t.toggleAttribute('aria-invalid', v === null);
      if (v === null) return;
      r = { ...r, [name]: v };
      // fields left alone keep following the one they copy
      for (const n of ['doorThickness', 'bottomRailWidth'] as const) {
        const el = form.querySelector<HTMLInputElement>(`[name=${n}]`);
        if (el && r[n] === undefined) el.value = exact(fallback(n));
      }
    }
    summary();
  });
  render();
  for (;;) {
    const choice = await api.ui.dialog(editing ? 'Edit Cabinet' : 'Cabinet Builder', form, ['Cancel', editing ? 'Rebuild Cabinet' : 'Build Cabinet'], { wide: true });
    if (choice !== 'Build Cabinet' && choice !== 'Rebuild Cabinet') return null;
    const widths = runWidths();
    if (runText.trim() && !widths) {
      api.ui.toast('Run widths must be lengths separated by commas, like 15, 24, 36.', 'error');
      continue;
    }
    const problems = [...validateCabinet(r), ...(widths ?? []).flatMap((w) => validateCabinet({ ...r, width: w }))];
    if (!problems.length) return { recipe: r, run: widths && widths.length ? widths : null, uppers: uppers && r.type === 'base' };
    api.ui.toast(problems[0], 'error');
  }
}

const cabinetBuilder: AddOn = {
  id: 'workbench.cabinet-builder',
  name: 'Cabinet Builder',
  version: '1.1.0',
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
      const ans = await askRecipe(api, last(), false);
      if (!ans) return;
      const r = ans.recipe;
      api.storage.set('last', JSON.stringify(r));
      const bounds = api.doc.bounds();
      // next to whatever is already there, like a row of cabinets
      const at = (z: number): [number, number, number] => (bounds.isEmpty() ? [0, 0, z] : [bounds.max.x, Math.max(0, bounds.min.y), z]);
      if (ans.run) {
        const widths = ans.run;
        const run = api.transact(`Build cabinet run`, () =>
          insertRun(api.doc, r, widths, { wall: ans.uppers ? { ...CABINET_DEFAULTS.wall, ...sharedChoices(r) } : undefined, parent: api.context(), origin: at(r.type === 'wall' ? 54 : 0) }),
        );
        api.setSelection({ groups: [run.id] });
        api.zoomExtents();
        api.ui.toast(`${run.children.length} cabinets built. Open Cut List for one cutting plan for the whole run.`);
        return;
      }
      const cab = api.transact(`Build ${cabinetName(r)}`, () => insertCabinet(api.doc, r, api.context(), at(r.type === 'wall' ? 54 : 0)));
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
      const ans = await askRecipe(api, recipeOf(cab)!, true);
      if (!ans) return;
      const r = ans.recipe;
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
