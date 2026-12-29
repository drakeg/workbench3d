// The Sheets and Assembly Steps windows. Every change goes into the model as one undo step; the preview is
// the same drawing the files are written from.
import type { App } from '../app/app';
import { saveFile } from '../app/platform';
import { checkAssembly, movePart, renderAssembly, suggestSteps, updateAssembly } from '../core/assembly';
import {
  type AssemblyPlan, HATCHES, type HiddenLines, PAPERS, type PaperId, type Plans, SCALES, type SectionStyle, type Sheet, type SheetView, VIEW_NAMES, type ViewDir,
  editPlans, newView, paperSize, readPlans, readStyle, scaleText, standardSheet, styleFor,
} from '../core/plans';
import { type Page, partId, renderSheet, renderSheets, sectionLetters } from '../core/sheetDrawing';
import { pageToDXF, pageToSVG, pagesToPDF } from '../core/sheetExport';
import { dialog } from './dialogs';

type Kid = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { data?: Record<string, string> } = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  const { data, ...rest } = props;
  Object.assign(e, rest);
  if (data) Object.assign(e.dataset, data);
  e.append(...kids.filter((k): k is Node | string => !!k));
  return e;
}
const button = (text: string, onclick: () => void, o: { title?: string; disabled?: boolean; act?: string } = {}) =>
  h('button', { type: 'button', textContent: text, onclick, title: o.title ?? '', disabled: !!o.disabled, ...(o.act ? { data: { act: o.act } } : {}) });
function pick(label: string, value: string, options: [string, string][], onpick: (v: string) => void, name = ''): HTMLSelectElement {
  const s = h('select', { ariaLabel: label, title: label, name });
  for (const [v, t] of options) s.append(h('option', { value: v, textContent: t }));
  s.value = value;
  s.onchange = () => onpick(s.value);
  return s;
}
function tick(label: string, checked: boolean, onpick: (v: boolean) => void): HTMLLabelElement {
  const i = h('input', { type: 'checkbox', checked });
  i.onchange = () => onpick(i.checked);
  return h('label', { className: 'plan-tick' }, i, label);
}
const field = (label: string, input: HTMLElement) => h('label', { className: 'plan-field' }, h('span', { textContent: label }), input);

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const bufferOf = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const fileName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim() || 'sheet';

/** Shared by both windows: run a change as one undo step, explain a failure, draw again. */
function editor(app: App, redraw: () => void) {
  return (label: string, fn: (p: Plans) => void) => {
    try {
      app.doc.transact(label, () => editPlans(app.doc, fn));
    } catch (e) {
      app.toast((e as Error).message, 'error');
    }
    redraw();
  };
}
const undoButtons = (app: App, redraw: () => void) => [
  button('Undo', () => { app.doc.undo(); redraw(); }, { disabled: !app.doc.canUndo(), title: app.doc.undoLabel() ?? '' }),
  button('Redo', () => { app.doc.redo(); redraw(); }, { disabled: !app.doc.canRedo(), title: app.doc.redoLabel() ?? '' }),
];

export async function sheetsDialog(app: App, project: string): Promise<void> {
  const { doc } = app;
  let plans = readPlans(doc); // a newer version's plans stop here, before the window opens
  if (!plans.sheets.length) {
    doc.transact('Add Sheet', () => editPlans(doc, (p) => p.sheets.push(standardSheet(doc, p, doc.units.system === 'metric' ? 'a4' : 'letter'))));
    plans = readPlans(doc);
  }
  let current = plans.sheets[0].id;
  let chosen = plans.sheets[0].views[0]?.id ?? -1;
  let styleTag = '';
  const cache = new Map<string, unknown>();
  let drawnAt = -1;
  const root = h('form', { className: 'plan-editor' });
  root.onsubmit = (e) => e.preventDefault();
  const side = h('div', { className: 'plan-side' });
  const paper = h('div', { className: 'plan-paper' });
  root.append(side, paper);

  const options = () => ({ units: doc.units, project, date: today(), cache });
  const sheetOf = (p: Plans) => p.sheets.find((s) => s.id === current)!;
  let page: Page;

  const drawPaper = (sheet: Sheet) => {
    page = renderSheet(doc, plans, sheet, { ...options(), number: `${plans.sheets.indexOf(sheet) + 1} of ${plans.sheets.length}` });
    paper.innerHTML = pageToSVG(page, 'in').replace(/^<\?xml.*\n/, '');
    const svg = paper.querySelector('svg')!;
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    const f = page.frames.find((q) => q.view === chosen);
    if (f) {
      const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      for (const [k, v] of Object.entries({ x: f.x0 - 0.08, y: f.y0 - 0.08, width: f.x1 - f.x0 + 0.16, height: f.y1 - f.y0 + 0.16, class: 'plan-chosen' })) r.setAttribute(k, String(v));
      svg.append(r);
    }
    paper.append(h('div', { className: 'plan-warnings' }, ...page.warnings.map((w) => h('p', { textContent: w }))));
  };
  const redraw = () => {
    try { plans = readPlans(doc); } catch { return; }
    // moving views and renaming don't change the model's shape, but any other edit might
    if (drawnAt !== doc.revision) cache.clear();
    drawnAt = doc.revision;
    if (!plans.sheets.length) { side.replaceChildren(h('p', { textContent: 'No sheets.' }), button('Add Sheet', () => edit('Add Sheet', addSheet), { act: 'add-sheet' }), ...undoButtons(app, redraw)); paper.replaceChildren(); return; }
    if (!plans.sheets.some((s) => s.id === current)) current = plans.sheets[0].id;
    const sheet = sheetOf(plans);
    if (!sheet.views.some((v) => v.id === chosen)) chosen = sheet.views[0]?.id ?? -1;
    drawPaper(sheet);
    drawSide(sheet);
  };
  const edit = editor(app, redraw);
  /** For changes that only touch the plans, the worked-out views stay good. */
  const editKept = (label: string, fn: (p: Plans) => void) => {
    const kept = new Map(cache);
    try { doc.transact(label, () => editPlans(doc, fn)); } catch (e) { app.toast((e as Error).message, 'error'); }
    cache.clear();
    for (const [k, v] of kept) cache.set(k, v);
    drawnAt = doc.revision;
    redraw();
  };
  const addSheet = (p: Plans) => { const from = p.sheets.find((s) => s.id === current); const s = standardSheet(doc, p, from?.paper ?? 'letter', from?.landscape ?? true); p.sheets.push(s); current = s.id; };
  const onSheet = (label: string, fn: (s: Sheet, p: Plans) => void) => editKept(label, (p) => fn(sheetOf(p), p));
  const onView = (label: string, fn: (v: SheetView) => void) => onSheet(label, (s) => { const v = s.views.find((q) => q.id === chosen); if (v) fn(v); });

  const sectionName = (id: number) => { const i = doc.sections.findIndex((s) => s.id === id); return i < 0 ? 'Deleted section' : `Section plane ${i + 1}${doc.sections[i].active ? ' (active)' : ''}`; };
  const drawSide = (sheet: Sheet) => {
    const at = plans.sheets.indexOf(sheet);
    const name = h('input', { value: sheet.name, name: 'sheetName' });
    name.onchange = () => onSheet('Rename Sheet', (s) => (s.name = name.value.trim() || s.name));
    const note = h('input', { value: sheet.note, name: 'sheetNote', placeholder: 'Printed in the title block' });
    note.onchange = () => onSheet('Sheet Note', (s) => (s.note = note.value));
    const letters = sectionLetters(sheet);
    const view = sheet.views.find((v) => v.id === chosen);
    const tags = ['', ...new Set([...doc.tags.map((t) => t.name), ...Object.keys(plans.styles).filter(Boolean)])];
    if (!tags.includes(styleTag)) styleTag = '';
    const style = styleFor(plans, styleTag);
    const setStyle = (change: Partial<SectionStyle>) => editKept('Section Style', (p) => (p.styles[styleTag] = readStyle({ ...styleFor(p, styleTag), ...change })));
    const color = h('input', { type: 'color', value: style.color, ariaLabel: 'Line colour' });
    color.onchange = () => setStyle({ color: color.value });
    const fillColor = h('input', { type: 'color', value: style.fill.startsWith('#') ? style.fill : '#e6e9ed', ariaLabel: 'Fill colour' });
    fillColor.onchange = () => setStyle({ fill: fillColor.value });
    const number = (value: number, key: 'weight' | 'priority', step: number) => { const i = h('input', { type: 'number', value: String(value), step: String(step), name: key }); i.onchange = () => setStyle({ [key]: i.valueAsNumber }); return i; };
    const scales = SCALES.includes(view?.scale ?? 1) ? SCALES : [...SCALES, view!.scale].sort((a, b) => a - b);

    side.replaceChildren(
      h('fieldset', {}, h('legend', { textContent: 'Sheet' }),
        field('Show', pick('Sheet', String(sheet.id), plans.sheets.map((s, i) => [String(s.id), `${i + 1}. ${s.name}`]), (v) => { current = Number(v); chosen = -1; redraw(); }, 'sheet')),
        field('Name', name),
        field('Paper', pick('Paper', sheet.paper, Object.entries(PAPERS).map(([k, p]) => [k, p.name]), (v) => onSheet('Paper Size', (s) => (s.paper = v as PaperId)), 'paper')),
        field('Turned', pick('Orientation', sheet.landscape ? 'l' : 'p', [['l', 'Landscape'], ['p', 'Portrait']], (v) => onSheet('Paper Orientation', (s) => (s.landscape = v === 'l')), 'orientation')),
        field('Note', note),
        h('div', { className: 'plan-buttons' },
          button('Add', () => edit('Add Sheet', addSheet), { act: 'add-sheet' }),
          button('Duplicate', () => onSheet('Duplicate Sheet', (s, p) => { const c = structuredClone(s); c.id = p.nextId++; c.name = `${s.name} copy`; for (const v of c.views) v.id = p.nextId++; p.sheets.splice(at + 1, 0, c); current = c.id; })),
          button('↑', () => onSheet('Reorder Sheets', (s, p) => { p.sheets.splice(at, 1); p.sheets.splice(at - 1, 0, s); }), { title: 'Move the sheet earlier', disabled: at === 0 }),
          button('↓', () => onSheet('Reorder Sheets', (s, p) => { p.sheets.splice(at, 1); p.sheets.splice(at + 1, 0, s); }), { title: 'Move the sheet later', disabled: at === plans.sheets.length - 1 }),
          button('Delete', () => onSheet('Delete Sheet', (_, p) => p.sheets.splice(at, 1)), { act: 'delete-sheet' }))),
      h('fieldset', {}, h('legend', { textContent: 'View' }),
        field('Selected', pick('View', String(chosen), sheet.views.map((v) => [String(v.id), `${VIEW_NAMES[v.dir]}${v.section == null ? '' : ` ${letters.get(v.section)}`}`]), (v) => { chosen = Number(v); redraw(); }, 'view')),
        ...(view ? [
          field('Scale', pick('Scale', String(view.scale), scales.map((s) => [String(s), scaleText(s)]), (v) => onView('View Scale', (q) => (q.scale = Number(v))), 'scale')),
          field('Section', pick('Section cut', String(view.section ?? ''), [...(view.dir === 'section' ? [] : [['', 'Not cut'] as [string, string]]), ...doc.sections.map((s) => [String(s.id), sectionName(s.id)] as [string, string]), ...(view.section != null && !doc.sections.some((s) => s.id === view.section) ? [[String(view.section), 'Deleted section'] as [string, string]] : [])], (v) => onView('Section Cut', (q) => { q.section = v ? Number(v) : null; const s = doc.sections.find((x) => x.id === q.section); if (q.dir === 'section' && s) q.anchor = [...s.point]; }), 'section')),
          field('Hidden lines', pick('Hidden lines', view.hidden, [['hide', 'Left out'], ['dash', 'Dashed'], ['show', 'Thin, solid']], (v) => onView('Hidden Lines', (q) => (q.hidden = v as HiddenLines)), 'hidden')),
          field('Shows', pick('Shows', String(view.group ?? ''), [['', 'Whole model'], ...(view.group != null && !doc.findGroup(view.group) ? [[String(view.group), 'Deleted part'] as [string, string]] : []), ...doc.root.children.flatMap((g) => [g, ...g.children]).slice(0, 300).map((g) => [String(g.id), `${g.parent === doc.root ? '' : '   '}${doc.partName(g)} (${partId(g)})`] as [string, string])], (v) => onView('View Contents', (q) => (q.group = v ? Number(v) : null)), 'group')),
          h('div', { className: 'plan-buttons' }, view.dir !== 'iso' && tick('Dimensions', view.dims, (v) => onView('View Dimensions', (q) => (q.dims = v))), tick('Part IDs', view.ids, (v) => onView('Part IDs', (q) => (q.ids = v))),
            button('Remove', () => onSheet('Remove View', (s) => (s.views = s.views.filter((q) => q.id !== chosen))), { act: 'remove-view' })),
        ] : []),
        field('Add view', pick('Add view', '', [['', 'Choose…'], ...Object.entries(VIEW_NAMES).filter(([k]) => k !== 'section') as [string, string][], ...doc.sections.map((s) => [`section:${s.id}`, sectionName(s.id)] as [string, string])], (v) => {
          if (!v) return;
          const [dir, id] = v.split(':');
          onSheet('Add View', (s, p) => { const w = newView(doc, p, s, dir as ViewDir, id ? Number(id) : null); s.views.push(w); chosen = w.id; });
        }, 'addView')),
        h('small', { textContent: 'Drag a view on the paper to move it. Hold Shift to keep it in line.' })),
      h('fieldset', {}, h('legend', { textContent: 'Cut faces' }),
        field('Tag', pick('Style for tag', styleTag, tags.map((t) => [t, t ? `${t}${Object.hasOwn(plans.styles, t) ? '' : ' (as everything else)'}` : 'Everything else']), (v) => { styleTag = v; redraw(); }, 'styleTag')),
        field('Hatch', pick('Hatch', style.hatch, Object.entries(HATCHES), (v) => setStyle({ hatch: v as SectionStyle['hatch'] }), 'hatch')),
        field('Lines', color),
        field('Fill', h('span', { className: 'plan-pair' }, pick('Fill', style.fill.startsWith('#') ? 'color' : style.fill, [['none', 'None'], ['part', 'Part colour'], ['color', 'Colour']], (v) => setStyle({ fill: v === 'color' ? fillColor.value : v }), 'fill'), style.fill.startsWith('#') && fillColor)),
        field('Weight (pt)', number(style.weight, 'weight', 0.1)),
        field('Priority', number(style.priority, 'priority', 1)),
        h('small', { textContent: 'Where cut parts overlap, the higher priority is drawn.' }),
        styleTag && Object.hasOwn(plans.styles, styleTag) && button('Same as Everything Else', () => editKept('Section Style', (p) => delete p.styles[styleTag]))),
      h('div', { className: 'plan-buttons' }, ...undoButtons(app, redraw)),
    );
  };

  // dragging: the picture follows the pointer, and the model changes once at the end
  let drag: { x: number; y: number; k: number; id: number } | null = null;
  const moved = (e: PointerEvent): [number, number] => {
    const d: [number, number] = [(e.clientX - drag!.x) * drag!.k, (e.clientY - drag!.y) * drag!.k];
    if (e.shiftKey) d[Math.abs(d[0]) > Math.abs(d[1]) ? 1 : 0] = 0;
    return d;
  };
  const live = (d: [number, number]) => {
    const p = structuredClone(plans);
    const v = sheetOf(p).views.find((q) => q.id === drag!.id)!;
    v.at = [v.at[0] + d[0], v.at[1] + d[1]];
    return p;
  };
  paper.onpointerdown = (e) => {
    const svg = paper.querySelector('svg');
    if (!svg || !(e.target as Element).closest('svg')) return;
    const r = svg.getBoundingClientRect();
    const k = paperSize(sheetOf(plans))[0] / r.width;
    const [x, y] = [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
    const f = [...page.frames].reverse().find((q) => x > q.x0 - 0.1 && x < q.x1 + 0.1 && y > q.y0 - 0.1 && y < q.y1 + 0.1);
    if (!f) return;
    e.preventDefault();
    if (chosen !== f.view) { chosen = f.view; redraw(); }
    drag = { x: e.clientX, y: e.clientY, k, id: f.view };
    paper.setPointerCapture(e.pointerId);
  };
  paper.onpointermove = (e) => {
    if (!drag) return;
    const saved = plans;
    plans = live(moved(e));
    drawPaper(sheetOf(plans));
    plans = saved;
  };
  paper.onpointerup = (e) => {
    if (!drag) return;
    const d = moved(e);
    const id = drag.id;
    drag = null;
    if (Math.hypot(...d) > 0.01) onSheet('Move View', (s) => { const v = s.views.find((q) => q.id === id)!; v.at = [v.at[0] + d[0], v.at[1] + d[1]]; });
    else redraw();
  };
  paper.onpointercancel = () => { drag = null; redraw(); };

  redraw();
  for (;;) {
    const choice = await dialog('Drawing Sheets', root, ['Close', 'Export DXF', 'Export SVG', 'Export PDF'], true);
    if (!choice || choice === 'Close') return;
    try {
      if (!plans.sheets.length) throw new Error('add a sheet first');
      const sheet = sheetOf(plans);
      const unit = doc.units.system === 'metric' ? 'mm' : 'in';
      if (choice === 'Export PDF') await saveFile(`${project}-sheets.pdf`, bufferOf(pagesToPDF(renderSheets(doc, plans, options()))), [{ name: 'Drawing sheets', extensions: ['pdf'] }]);
      else {
        const p = renderSheet(doc, plans, sheet, { ...options(), number: `${plans.sheets.indexOf(sheet) + 1} of ${plans.sheets.length}` });
        const ext = choice === 'Export SVG' ? 'svg' : 'dxf';
        await saveFile(`${project}-${fileName(sheet.name)}.${ext}`, ext === 'svg' ? pageToSVG(p, unit) : pageToDXF(p, unit), [{ name: ext === 'svg' ? 'SVG drawing' : 'DXF drawing', extensions: [ext] }]);
      }
    } catch (e) {
      app.toast(`Couldn't export the sheet: ${(e as Error).message}`, 'error');
    }
  }
}

export async function assemblyDialog(app: App, project: string): Promise<void> {
  const { doc } = app;
  const picked = app.selectedGroups();
  const target = picked.length === 1 && (picked[0].children.length || picked[0].mesh.faces.size) ? picked[0] : doc.root;
  // looked up each time: undo replaces the group objects
  const group = () => { const g = doc.findGroup(target.id); if (!g) throw new Error('The assembly was deleted from the model'); return g; };
  const find = (p: Plans): AssemblyPlan | undefined => p.assemblies.find((a) => a.group === target.id);
  let plans = readPlans(doc);
  if (!find(plans)) {
    doc.transact('Assembly Steps', () => editPlans(doc, (p) => p.assemblies.push({ group: target.id, steps: suggestSteps(doc, group(), p) })));
    plans = readPlans(doc);
  }
  const root = h('form', { className: 'plan-steps' });
  root.onsubmit = (e) => e.preventDefault();
  const redraw = () => {
    plans = readPlans(doc);
    const plan = find(plans);
    if (!plan) { root.replaceChildren(h('p', { textContent: 'No steps.' }), button('Suggest Steps', () => edit('Assembly Steps', (p) => p.assemblies.push({ group: target.id, steps: suggestSteps(doc, group(), p) }))), ...undoButtons(app, redraw)); return; }
    const check = checkAssembly(doc, plan);
    const onPlan = (label: string, fn: (a: AssemblyPlan, p: Plans) => void) => edit(label, (p) => fn(find(p)!, p));
    const kids: Kid[] = [
      h('p', { className: 'muted', textContent: 'Steps print in this order, with each part’s ID. The IDs match the sheets, the cut list CSV and the cutting profiles.' }),
      check.stale && h('div', { className: 'plan-stale' },
        h('span', { textContent: `The model changed after these steps were written.${check.unused.length ? ` Not in any step: ${check.unused.map(partId).join(', ')}.` : ''}` }),
        button('Update Steps', () => onPlan('Update Steps', (a, p) => updateAssembly(doc, a, p)), { act: 'update-steps', title: 'Drop missing parts, accept changed ones and add new parts in a last step' })),
      ...plan.steps.map((s, i) => {
        const title = h('input', { value: s.title, ariaLabel: `Step ${i + 1} title` });
        title.onchange = () => onPlan('Step Title', (a) => (a.steps[i].title = title.value));
        const note = h('textarea', { value: s.note, rows: 2, placeholder: 'What to do: glue, clamps, screws…', ariaLabel: `Step ${i + 1} note` });
        note.onchange = () => onPlan('Step Note', (a) => (a.steps[i].note = note.value));
        const r = check.steps.get(s.id)!;
        const swap = (d: number) => onPlan('Reorder Steps', (a) => { const [x] = a.steps.splice(i, 1); a.steps.splice(i + d, 0, x); });
        return h('section', { className: 'plan-step' },
          h('div', { className: 'plan-step-head' }, h('b', { textContent: `${i + 1}.` }), title,
            button('↑', () => swap(-1), { title: 'Move up', disabled: i === 0 }), button('↓', () => swap(1), { title: 'Move down', disabled: i === plan.steps.length - 1 }),
            button('Delete', () => onPlan('Delete Step', (a) => a.steps.splice(i, 1)), { title: s.parts.length ? 'Its parts are then in no step' : '' })),
          note,
          h('ul', {}, ...s.parts.map((q) => {
            const g = doc.findGroup(q.id);
            const state = r.missing.includes(q.id) ? ' (no longer in the model)' : r.changed.includes(q.id) ? ' (changed)' : '';
            return h('li', { className: state ? 'plan-bad' : '' }, h('span', { textContent: `${partId(q.id)} ${g ? doc.partName(g) : ''}${state}` }),
              plan.steps.length > 1 && pick('Move to step', String(s.id), plan.steps.map((t, j) => [String(t.id), `Step ${j + 1}`]), (v) => onPlan('Move Part', (a) => movePart(a, q.id, Number(v)))));
          })));
      }),
      h('div', { className: 'plan-buttons' },
        button('Add Step', () => onPlan('Add Step', (a, p) => a.steps.push({ id: p.nextId++, title: 'New step', note: '', parts: [] }))),
        button('Start Over', () => onPlan('Suggest Steps', (a, p) => (a.steps = suggestSteps(doc, group(), p))), { title: 'Replace the steps with a new suggestion. Undo brings them back.' }),
        ...undoButtons(app, redraw)),
    ];
    root.replaceChildren(...kids.filter((k): k is Node => k instanceof Node));
  };
  const edit = editor(app, redraw);
  redraw();
  const name = target === doc.root ? project : doc.partName(target);
  for (;;) {
    if ((await dialog(`Assembly Steps: ${name}`, root, ['Close', 'Export PDF'], true)) !== 'Export PDF') return;
    try {
      const plan = find(plans);
      if (!plan) throw new Error('there are no steps');
      const pages = renderAssembly(doc, plan, { units: doc.units, project, date: today() });
      if (await saveFile(`${project}-assembly.pdf`, bufferOf(pagesToPDF(pages)), [{ name: 'Assembly instructions', extensions: ['pdf'] }]))
        if (pages.some((p) => p.warnings.length)) app.toast('The steps are out of date or incomplete. The PDF says so in red.', 'error');
    } catch (e) {
      app.toast(`Couldn't export the steps: ${(e as Error).message}`, 'error');
    }
  }
}
