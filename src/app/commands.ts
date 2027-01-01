import { exportOBJ, exportSTL } from '../core/export';
import { exportGLB, exportGLTF } from '../core/exportGltf';
import { AUTOSAVE_KEY, UNREADABLE_KEY, createUnsavedGuard, recoverAutosave, unreadableWork, writeAutosave } from './recovery';
import { exportShopDrawing } from '../core/shopDrawing';
import { App, isMac } from './app';
import { isDesktopApp, isWindows } from './os';
import { isHidden } from './viewport';
import { copySelection, hasClip, paste } from './clipboard';
import { settings } from './settings';
import { FileTarget, changedOnDisk, openBinaryFile, openFile, saveFile, store } from './platform';
import { importSkpModel, parseSkpFile } from '../core/importSkp';
import { contentId } from '../core/materials';
import { importSTL } from '../core/importStl';
import { dialog, form } from '../ui/dialogs';
import { shortcutsEditor } from '../ui/shortcutsEditor';
import { assemblyDialog, sheetsDialog } from '../ui/planEditors';
import { collectProfiles } from '../core/profile';
import { exportFabricationCSV } from '../core/fabrication';
import { modelRevision } from '../core/sheetDrawing';
import { exportProfileDXF, exportProfileSVG, layoutProfiles, ProfileFileOptions } from '../core/exportProfile';
import { formatLength, MM_PER_INCH } from '../core/units';
import { connected } from '../tools/select';
import { facePlane } from '../tools/plane';
import { MAX_DIVISIONS, divideEdge, subdivideFace, taperFace } from '../core/shaping';
import { moveGroups } from '../ui/ui';
import { Group } from '../core/document';
import { AddOnManager } from '../plugins/api';

const IMPORT_FILTER = [
  { name: 'SketchUp model', extensions: ['skp'] },
  { name: 'STL 3D mesh', extensions: ['stl'] },
];
const MODEL_FILTER = [{ name: 'Workbench3D model', extensions: ['wb3d'] }];
const RECENT_KEY = 'workbench3d.recent';

export function recentFiles(): { name: string; path: string }[] {
  try {
    return JSON.parse(store.get(RECENT_KEY) ?? '[]');
  } catch {
    return [];
  }
}

function addRecent(name: string, path: string): void {
  const list = recentFiles().filter((r) => r.path !== path);
  list.unshift({ name, path });
  store.set(RECENT_KEY, JSON.stringify(list.slice(0, 10)));
}

export function registerCommands(app: App, addOns: AddOnManager): void {
  let target: FileTarget | null = null;
  const baseName = () => app.fileName.replace(/\.wb3d$/i, '');
  const setName = (n: string) => {
    app.fileName = n;
    app.emit('change');
  };

  const save = async (as: boolean): Promise<boolean> => {
    if (!as && target && (await changedOnDisk(target))) {
      const choice = await dialog(
        'The file has changed',
        `<p>Something else changed “${esc(target.name)}” after you opened or last saved it. Replacing it loses that change.</p>`,
        ['Cancel', 'Replace', 'Save a Copy…'],
      );
      if (choice === 'Save a Copy…') as = true;
      else if (choice !== 'Replace') return false;
    }
    const revision = app.doc.revision;
    const t = await saveFile(`${baseName()}.wb3d`, JSON.stringify(app.doc.toJSON(), null, 1), MODEL_FILTER, as ? null : target);
    if (!t) return false;
    target = t.handle || t.path ? t : null;
    // an edit made while the file was being written is not in it
    app.doc.dirty = app.doc.revision !== revision;
    setName(t.name);
    if (t.path) addRecent(t.name, t.path);
    if (!app.doc.dirty) store.remove(AUTOSAVE_KEY);
    app.toast(`Saved ${t.name}`);
    return true;
  };

  const saveOrExplain = async (as: boolean): Promise<void> => {
    try {
      await save(as);
    } catch (e) {
      app.toast(`Couldn't save model: ${(e as Error).message ?? e}. Your work is still open.`, 'error');
    }
  };

  const confirmDiscard = createUnsavedGuard({
    isDirty: () => app.doc.dirty,
    ask: async () => {
      const choice = await dialog(
        'Unsaved changes',
        '<p>Save the current model before continuing?</p>',
        ['Cancel', "Don't Save", 'Save'],
      );
      return choice === 'Save' ? 'save' : choice === "Don't Save" ? 'discard' : 'cancel';
    },
    save: () => save(false),
    onError: (e) => app.toast(`Couldn't save model: ${(e as Error).message ?? e}. Your work is still open.`, 'error'),
  });

  const cmds: Parameters<App['registerCommand']>[0][] = [
    // ----- File
    {
      id: 'file.new',
      label: 'New Model',
      menu: 'File',
      shortcut: 'Mod+N',
      run: async () => {
        if (!(await confirmDiscard())) return;
        app.doc.clear();
        app.resetModes();
        const st = settings();
        app.doc.units = { system: st.units, fraction: st.fraction, mmDecimals: st.mmDecimals };
        app.contextId = 0;
        target = null;
        setName('Untitled');
        store.remove(AUTOSAVE_KEY);
        app.vp.setStandardView('iso', app.modelBounds());
      },
    },
    {
      id: 'file.open',
      label: 'Open…',
      menu: 'File',
      shortcut: 'Mod+O',
      run: async () => {
        if (!(await confirmDiscard())) return;
        try {
          const r = await openFile(MODEL_FILTER);
          if (!r) return;
          openText(r.text, r.target);
        } catch (e) {
          app.toast(`Couldn't open model: ${(e as Error).message ?? e}. Your current model was not replaced.`, 'error');
        }
      },
    },
    {
      id: 'file.openRecent',
      label: 'Open Recent',
      menu: 'File',
      enabled: () => isDesktopApp,
      run: () => {},
      submenu: () => {
        const items: { label: string; run: () => void; enabled?: boolean; separatorBefore?: boolean }[] = recentFiles().map((r) => ({
          label: r.name,
          run: () => openPath(r.path),
        }));
        items.push({ label: 'Clear Menu', run: () => store.set(RECENT_KEY, '[]'), enabled: items.length > 0, separatorBefore: items.length > 0 });
        return items;
      },
    },
    { id: 'file.save', label: 'Save', menu: 'File', shortcut: 'Mod+S', run: async () => { await saveOrExplain(false); } },
    // Mac apps duplicate a document rather than "Save As"
    { id: 'file.saveAs', label: isMac ? 'Duplicate…' : 'Save As…', menu: 'File', shortcut: 'Mod+Shift+S', run: async () => { await saveOrExplain(true); } },
    {
      id: 'file.import',
      label: 'Import…',
      menu: 'File',
      separatorBefore: true,
      run: async () => {
        const r = await openBinaryFile(IMPORT_FILTER);
        if (r) await app.importFile(r.name, r.bytes);
      },
    },
    {
      id: 'file.exportSTL',
      label: 'Export STL (3D printing)…',
      menu: 'File',
      separatorBefore: true,
      run: async () => {
        const v = await form(
          'Export STL',
          [
            {
              name: 'unit',
              label: 'File units',
              type: 'select',
              value: 'mm',
              options: [
                { value: 'mm', label: 'Millimetres (most slicers)' },
                { value: 'in', label: 'Inches' },
              ],
            },
          ],
          app.doc.units,
          'Export',
        );
        if (!v) return;
        await saveFile(`${baseName()}.stl`, exportSTL(app.doc.root, v.unit as 'mm' | 'in'), [{ name: 'STL', extensions: ['stl'] }]);
      },
    },
    {
      id: 'file.exportOBJ',
      label: 'Export OBJ…',
      menu: 'File',
      run: () => saveFile(`${baseName()}.obj`, exportOBJ(app.doc.root, app.doc.units.system === 'metric' ? 'mm' : 'in'), [{ name: 'OBJ', extensions: ['obj'] }]).then(() => {}),
    },
    {
      id: 'file.exportGLB',
      label: 'Export glTF Binary (.glb)…',
      menu: 'File',
      run: async () => {
        await saveFile(`${baseName()}.glb`, exportGLB(app.doc.root), [{ name: 'glTF binary', extensions: ['glb'] }]);
      },
    },
    {
      id: 'file.exportGLTF',
      label: 'Export glTF JSON (.gltf)…',
      menu: 'File',
      run: async () => {
        await saveFile(`${baseName()}.gltf`, exportGLTF(app.doc.root), [{ name: 'glTF JSON', extensions: ['gltf'] }]);
      },
    },
    {
      id: 'file.exportDrawing',
      label: 'Export Shop Views (PDF)…',
      menu: 'File',
      run: async () => {
        try {
          const bytes = exportShopDrawing(app.doc.root, baseName(), (tag) => app.doc.isTagVisible(tag), {
            units: app.doc.units,
            partName: (g) => app.doc.partName(g),
            section: app.doc.sections.find((x) => x.active) ?? null,
          });
          await saveFile(`${baseName()}-shop-views.pdf`, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, [
            { name: 'Printable shop views', extensions: ['pdf'] },
          ]);
        } catch (e) {
          app.toast(`Couldn't export shop views: ${(e as Error).message}`, 'error');
        }
      },
    },
    {
      id: 'file.sheets',
      label: 'Drawing Sheets…',
      menu: 'File',
      run: async () => {
        try {
          await sheetsDialog(app, baseName());
        } catch (e) {
          app.toast(`Couldn't open the sheets: ${(e as Error).message}`, 'error');
        }
      },
    },
    {
      id: 'file.assembly',
      label: 'Assembly Steps…',
      menu: 'File',
      run: async () => {
        try {
          await assemblyDialog(app, baseName());
        } catch (e) {
          app.toast(`Couldn't open the assembly steps: ${(e as Error).message}`, 'error');
        }
      },
    },
    {
      id: 'file.exportProfiles',
      label: 'Export Cutting Profiles (DXF, SVG, CSV)…',
      menu: 'File',
      run: async () => {
        try {
          const faces = [...app.selection.faces];
          const groups = app.selectedGroups();
          const picked = faces.length > 0 || groups.length > 0;
          const collect = (drilling: boolean) => collectProfiles(
            { faces: faces.length ? { group: app.context, ids: faces } : undefined, groups: picked ? groups : [app.doc.root] },
            { isTagVisible: (tag) => app.doc.isTagVisible(tag), partName: (g) => app.doc.partName(g), drilling, verify: true },
          );
          let set = collect(false);
          const n = set.items.length;
          const v = await form(
            `Export ${n === 1 ? 'Cutting Profile' : `${n} Cutting Profiles`}`,
            [
              {
                name: 'format',
                label: 'File type',
                type: 'select',
                value: 'dxf',
                options: [
                  { value: 'dxf', label: 'DXF (CNC and CAD)' },
                  { value: 'svg', label: 'SVG (laser and drawing apps)' },
                  { value: 'csv', label: 'CSV (part sizes and drilling)' },
                ],
                help: picked ? 'Exports what you selected: faces as they are, parts by their largest flat side.' : 'Nothing is selected, so every visible part is exported by its largest flat side.',
              },
              {
                name: 'unit',
                label: 'File units',
                type: 'select',
                value: app.doc.units.system === 'metric' ? 'mm' : 'in',
                options: [
                  { value: 'in', label: 'Inches' },
                  { value: 'mm', label: 'Millimetres' },
                ],
              },
              {
                name: 'arcs',
                label: 'Curves',
                type: 'select',
                value: 'arcs',
                options: [
                  { value: 'arcs', label: 'True arcs and circles' },
                  { value: 'lines', label: 'Short straight lines' },
                ],
              },
              { name: 'drilling', label: 'Add drilling and centre lines', type: 'checkbox', value: false, help: 'Exports the drilled side of each part, with hole diameter and depth in the layer names.' },
              { name: 'notes', label: 'Add part IDs, names and sizes', type: 'checkbox', value: false, help: 'On their own NOTES layer.' },
            ],
            app.doc.units,
            'Export',
          );
          if (!v) return;
          const o: ProfileFileOptions = { unit: v.unit as 'mm' | 'in', arcs: v.arcs === 'arcs', notes: !!v.notes, units: app.doc.units };
          const ext = v.format as 'dxf' | 'svg' | 'csv';
          if (v.drilling || ext === 'csv') set = collect(true);
          const text = ext === 'dxf' ? exportProfileDXF(set, o) : ext === 'svg' ? exportProfileSVG(set, o)
            : exportFabricationCSV(set, { unit: o.unit, project: baseName(), date: new Date().toISOString().slice(0, 10), revision: modelRevision(app.doc) });
          const saved = await saveFile(`${baseName()}-profiles.${ext}`, text, [
            { name: ext === 'dxf' ? 'DXF drawing' : ext === 'svg' ? 'SVG drawing' : 'Part and drilling table', extensions: [ext] },
          ]);
          if (!saved) return;
          const size = layoutProfiles(set, o);
          const f = (x: number) => formatLength(o.unit === 'mm' ? x / MM_PER_INCH : x, app.doc.units);
          app.toast([`Exported ${n} profile${n === 1 ? '' : 's'}, ${f(size.width)} × ${f(size.height)} overall, in ${o.unit === 'mm' ? 'millimetres' : 'inches'}.`, ...set.warnings].join(' '));
        } catch (e) {
          app.toast(`Couldn't export profiles: ${(e as Error).message}`, 'error');
        }
      },
    },
    {
      id: 'file.exportPNG',
      label: 'Export Image (PNG)…',
      menu: 'File',
      run: async () => {
        const data = app.vp.screenshot();
        const bin = atob(data.split(',')[1]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await saveFile(`${baseName()}.png`, bytes.buffer, [{ name: 'PNG image', extensions: ['png'] }]);
      },
    },
    // ----- Edit
    {
      id: 'edit.undo',
      label: 'Undo',
      dynamicLabel: () => (app.doc.undoLabel() ? `Undo ${app.doc.undoLabel()}` : 'Undo'),
      menu: 'Edit',
      shortcut: 'Mod+Z',
      run: () => app.doc.undo(),
      enabled: () => app.doc.canUndo(),
    },
    {
      id: 'edit.redo',
      label: 'Redo',
      dynamicLabel: () => (app.doc.redoLabel() ? `Redo ${app.doc.redoLabel()}` : 'Redo'),
      menu: 'Edit',
      shortcut: isMac ? 'Mod+Shift+Z' : 'Mod+Y',
      run: () => app.doc.redo(),
      enabled: () => app.doc.canRedo(),
    },
    {
      id: 'edit.cut',
      label: 'Cut',
      menu: 'Edit',
      shortcut: 'Mod+X',
      separatorBefore: true,
      enabled: () => !app.selectionEmpty(),
      run: () => {
        if (copySelection(app)) app.runCommand('edit.delete');
      },
    },
    {
      id: 'edit.copy',
      label: 'Copy',
      menu: 'Edit',
      shortcut: 'Mod+C',
      context: true,
      enabled: () => app.selection.faces.size + app.selection.edges.size + app.selection.groups.size > 0,
      run: () => {
        copySelection(app);
      },
    },
    {
      id: 'edit.paste',
      label: 'Paste',
      menu: 'Edit',
      shortcut: 'Mod+V',
      enabled: () => hasClip(),
      run: () => {
        if (paste(app, false)) app.setTool('move');
      },
    },
    { id: 'edit.pasteInPlace', label: 'Paste in Place', menu: 'Edit', shortcut: 'Mod+Shift+V', enabled: () => hasClip(), run: () => void paste(app, true) },
    {
      id: 'edit.selectAll',
      label: 'Select All',
      menu: 'Edit',
      shortcut: 'Mod+A',
      separatorBefore: true,
      run: () => {
        const ctx = app.context;
        const loose = !isHidden(ctx); // not when Isolate has put it out of sight
        app.setSelection({ faces: loose ? ctx.mesh.faces.keys() : [], edges: loose ? ctx.mesh.allEdges().keys() : [], groups: ctx.children.filter((c) => app.isShown(c)).map((c) => c.id) });
      },
    },
    { id: 'edit.selectNone', label: 'Select None', menu: 'Edit', shortcut: 'Mod+Shift+A', run: () => app.clearSelection() },
    {
      id: 'edit.rename',
      label: 'Rename…',
      menu: 'Edit',
      shortcut: isWindows ? 'F2' : undefined,
      context: true,
      enabled: () => app.selection.groups.size === 1,
      run: () => app.emit('rename'),
    },
    {
      id: 'edit.delete',
      label: 'Delete',
      menu: 'Edit',
      shortcut: 'Delete',
      context: true,
      enabled: () => !app.selectionEmpty(),
      run: () => {
        const sel = app.selection;
        const groups = app.selectedGroups();
        const items = app.selectedItems;
        app.doc.transact('Delete', () => {
          app.context.mesh.erase(sel.faces, sel.edges);
          for (const g of groups) g.parent?.remove(g);
          app.doc.guides = app.doc.guides.filter((x) => !items.has(x.id));
          app.doc.dimensions = app.doc.dimensions.filter((x) => !items.has(x.id));
          app.doc.notes = app.doc.notes.filter((x) => !items.has(x.id));
          app.doc.deleteSections(items);
          app.doc.purgeComponents();
        });
        app.clearSelection();
      },
    },
    {
      id: 'edit.labelText',
      label: 'Edit Text…',
      menu: 'Edit',
      enabled: () => app.selectedItems.size === 1 && [...app.doc.notes, ...app.doc.dimensions.filter((d) => d.text)].some((x) => app.selectedItems.has(x.id)),
      run: async () => {
        const id = [...app.selectedItems][0];
        const note = app.doc.notes.find((x) => x.id === id);
        const now = note?.text ?? app.doc.dimensions.find((x) => x.id === id)?.text;
        if (now === undefined) return;
        const v = await form(note ? 'Note' : 'Dimension Text', [{ name: 'text', label: note ? 'Text' : 'Text (<> shows the measurement; blank goes back to it)', type: 'text', value: now }], app.doc.units, 'Apply');
        if (!v) return;
        const text = String(v.text).trim();
        if (text === now || (note && !text)) return;
        app.doc.transact('Edit Text', () => {
          const n = app.doc.notes.find((x) => x.id === id);
          const d = app.doc.dimensions.find((x) => x.id === id);
          if (n) n.text = text;
          else if (d && text) d.text = text;
          else if (d) delete d.text;
        });
      },
    },
    {
      id: 'edit.group',
      label: 'Make Group',
      menu: 'Edit',
      shortcut: 'Mod+G',
      separatorBefore: true,
      context: true,
      enabled: () => hasGeometrySelection(),
      run: () => {
        const { faces, edges, groups } = groupable();
        const g = app.doc.transact('Make Group', () => app.doc.makeGroup(app.context, faces, edges, groups));
        app.setSelection({ groups: [g.id] });
      },
    },
    {
      id: 'edit.component',
      label: 'Make Component…',
      menu: 'Edit',
      shortcut: 'G',
      context: true,
      enabled: () => hasGeometrySelection(),
      run: async () => {
        const v = await form(
          'Make component',
          [
            { name: 'name', label: 'Name', type: 'text', value: 'Component' },
            { name: 'description', label: 'Description', type: 'text', value: '' },
          ],
          app.doc.units,
          'Create',
        );
        if (!v) return;
        const name = String(v.name).trim() || 'Component';
        const sel = groupable();
        const g = app.doc.transact('Make Component', () => {
          // a single selected group becomes the component as-is
          const one = sel.groups.length === 1 && !sel.faces.length && !sel.edges.length ? sel.groups[0] : null;
          if (one) {
            const def = app.doc.groupToComponent(one);
            def.name = name;
            def.description = String(v.description || '') || undefined;
            one.name = name;
            return one;
          }
          const c = app.doc.makeComponent(app.context, sel.faces, sel.edges, sel.groups, name);
          const def = app.doc.component(c.componentId)!;
          if (v.description) def.description = String(v.description);
          return c;
        });
        app.setSelection({ groups: [g.id] });
      },
    },
    {
      id: 'edit.makeUnique',
      label: 'Make Unique',
      menu: 'Edit',
      context: true,
      enabled: () => app.selectedGroups().some((g) => g.componentId != null && app.doc.instances(g.componentId).length > 1),
      run: () => {
        const ids = app.selectedGroups().map((g) => g.id);
        app.doc.transact('Make Unique', () => {
          for (const id of ids) {
            const g = app.doc.findGroup(id);
            if (g) app.doc.makeUnique(g);
          }
        });
        app.emit('selection');
      },
    },
    {
      id: 'edit.explode',
      label: 'Explode',
      menu: 'Edit',
      context: true,
      enabled: () => app.selection.groups.size > 0,
      run: () => {
        const groups = app.selectedGroups();
        const sel = { faces: [] as number[], edges: [] as string[], groups: [] as number[] };
        app.doc.transact('Explode', () => {
          for (const g of groups) {
            const r = app.doc.explode(g);
            app.doc.purgeComponents();
            sel.faces.push(...r.faces);
            sel.edges.push(...r.lines);
            sel.groups.push(...r.groups.map((x) => x.id));
          }
        });
        app.setSelection(sel);
      },
    },
    {
      id: 'edit.editGroup',
      label: 'Edit Group',
      menu: 'Edit',
      context: true,
      enabled: () => app.selection.groups.size === 1,
      run: () => app.enterGroup([...app.selection.groups][0]),
    },
    { id: 'edit.closeGroup', label: 'Close Group', menu: 'Edit', context: true, enabled: () => app.context !== app.doc.root, run: () => app.exitGroup() },
    {
      id: 'edit.moveTo',
      label: 'Move to Group…',
      menu: 'Edit',
      context: true,
      enabled: () => app.selection.groups.size > 0 && moveTargets().length > 0,
      run: async () => {
        const ids = [...app.selection.groups];
        const v = await form('Move to group', [{ name: 'to', label: 'Into', type: 'select', options: moveTargets(), help: 'The parts stay where they are in the model.' }], app.doc.units, 'Move');
        if (v) moveGroups(app, ids, Number(v.to));
      },
    },
    {
      id: 'edit.hide',
      label: 'Hide',
      menu: 'Edit',
      separatorBefore: true,
      context: true,
      enabled: () => app.selection.groups.size > 0,
      run: () => {
        const ids = [...app.selection.groups];
        app.doc.transact('Hide', () => ids.forEach((id) => app.doc.findGroup(id) && (app.doc.findGroup(id)!.hidden = true)));
        app.clearSelection();
      },
    },
    {
      id: 'edit.unhideAll',
      label: 'Unhide All',
      menu: 'Edit',
      run: () => app.doc.transact('Unhide All', () => [...app.doc.root.walk()].forEach((g) => (g.hidden = false))),
    },
    {
      id: 'edit.reverseFaces',
      label: 'Reverse Faces',
      menu: 'Edit',
      context: true,
      enabled: () => app.selection.faces.size > 0,
      run: () => {
        const ids = [...app.selection.faces];
        app.doc.transact('Reverse Faces', () => {
          for (const id of ids) {
            const f = app.context.mesh.faces.get(id);
            if (f) app.context.mesh.reverseFace(f);
          }
        });
      },
    },
    {
      id: 'edit.selectConnected',
      label: 'Select All Connected',
      menu: 'Edit',
      context: true,
      enabled: () => app.selection.faces.size > 0 || app.selection.edges.size > 0,
      run: () => {
        const startFace = [...app.selection.faces][0];
        const start = startFace !== undefined ? { kind: 'face' as const, id: startFace } : { kind: 'edge' as const, id: [...app.selection.edges][0] };
        const r = connected(app, start);
        app.setSelection({ faces: r.faces, edges: r.edges });
      },
    },
    {
      id: 'view.zoomSelection',
      label: 'Zoom Selection',
      menu: 'View',
      context: true,
      enabled: () => !app.selectionEmpty(),
      run: () => app.vp.zoomExtents(selectionBounds()),
    },
    // ----- Shaping
    {
      id: 'tools.taper',
      label: 'Taper Face…',
      menu: 'Tools',
      separatorBefore: true,
      context: true,
      enabled: () => app.selection.faces.size === 1,
      run: async () => {
        const id = [...app.selection.faces][0];
        const face = app.context.mesh.faces.get(id)!;
        const own = new Set(app.context.mesh.faceEdgeKeys({ ...face, holes: [] }));
        const edges = [...app.selection.edges].filter((k) => own.has(k));
        const some = edges.length > 0 && edges.length < own.size;
        const v = await form(
          'Taper',
          [
            { name: 'amount', label: some ? `Selected sides (${edges.length}) move in by` : 'Each side moves in by', type: 'length', value: app.doc.units.system === 'metric' ? 10 / 25.4 : 0.5, help: 'At this end of the solid. Select edges with the face to taper only those sides.' },
            { name: 'length', label: 'Taper length', type: 'length', value: 0, min: 0, help: '0 tapers the whole side.' },
          ],
          app.doc.units,
          'Taper',
        );
        if (!v) return;
        app.doc.transact('Taper', () => taperFace(app.context.mesh, id, v.amount as number, { edges: some ? edges : undefined, length: (v.length as number) || undefined }));
      },
    },
    {
      id: 'tools.divide',
      label: 'Divide Edge…',
      menu: 'Tools',
      context: true,
      enabled: () => app.selection.edges.size === 1 && !app.selection.faces.size,
      run: async () => {
        const key = [...app.selection.edges][0];
        const v = await form('Divide edge', [{ name: 'n', label: 'Equal parts', type: 'number', value: 2, help: `2 to ${MAX_DIVISIONS}` }], app.doc.units, 'Divide');
        if (!v) return;
        const edges = app.doc.transact('Divide Edge', () => divideEdge(app.context.mesh, key, v.n as number));
        app.setSelection({ edges });
      },
    },
    {
      id: 'tools.subdivide',
      label: 'Subdivide Face…',
      menu: 'Tools',
      context: true,
      enabled: () => app.selection.faces.size > 0,
      run: async () => {
        const ids = [...app.selection.faces];
        const v = await form(
          'Subdivide',
          [
            { name: 'across', label: 'Across', type: 'number', value: 2, help: 'Along the most level side of each face' },
            { name: 'up', label: 'Up', type: 'number', value: 2 },
          ],
          app.doc.units,
          'Subdivide',
        );
        if (!v) return;
        const faces = app.doc.transact('Subdivide', () => ids.flatMap((id) => subdivideFace(app.context.mesh, id, v.across as number, v.up as number)));
        app.setSelection({ faces });
      },
    },
    {
      id: 'draw.planeFromFace',
      label: 'Draw on Plane of Face',
      menu: 'Draw',
      separatorBefore: true,
      context: true,
      enabled: () => app.selection.faces.size === 1,
      run: () => app.setDrawPlane(facePlane(app, app.context.id, [...app.selection.faces][0])),
    },
    { id: 'draw.clearPlane', label: 'Clear Drawing Plane', menu: 'Draw', enabled: () => !!app.drawPlane, run: () => app.setDrawPlane(null) },
    // ----- View
    {
      id: 'view.isolate',
      label: 'Isolate Selection',
      dynamicLabel: () => (app.isolated ? 'Show Everything' : 'Isolate Selection'),
      menu: 'View',
      shortcut: 'Shift+I',
      context: true,
      enabled: () => app.isolated || app.selection.groups.size > 0,
      run: () => app.isolate(app.isolated ? null : [...app.selection.groups]),
    },
    { id: 'view.extents', label: 'Zoom Extents', menu: 'View', shortcut: 'Shift+Z', run: () => app.vp.zoomExtents(app.modelBounds()) },
    ...(['iso', 'top', 'front', 'right', 'back', 'left', 'bottom'] as const).map((v, i) => ({
      id: `view.${v}`,
      label: `${v === 'iso' ? 'Iso' : v[0].toUpperCase() + v.slice(1)} View`,
      menu: 'View',
      separatorBefore: i === 0,
      shortcut: i < 6 ? `Mod+${i + 1}` : undefined,
      run: () => app.vp.setStandardView(v, app.modelBounds()),
    })),
    {
      id: 'view.perspective',
      label: 'Toggle Perspective / Parallel',
      dynamicLabel: () => (app.vp.perspective ? 'Parallel Projection' : 'Perspective'),
      menu: 'View',
      separatorBefore: true,
      run: () => {
        app.vp.perspective = !app.vp.perspective;
        app.vp.requestRender();
        app.toast(app.vp.perspective ? 'Perspective' : 'Parallel projection');
      },
    },
    {
      id: 'view.xray',
      label: 'Toggle X-Ray',
      dynamicLabel: () => (app.xray ? 'Hide X-Ray' : 'Show X-Ray'),
      menu: 'View',
      shortcut: 'Shift+X',
      run: () => {
        app.xray = !app.xray;
        app.refresh();
      },
    },
    {
      id: 'view.grid',
      label: 'Toggle Grid',
      dynamicLabel: () => (app.vp.showGrid ? 'Hide Grid' : 'Show Grid'),
      menu: 'View',
      run: () => app.vp.setGridVisible(!app.vp.showGrid),
    },
    {
      id: 'view.inspector',
      label: 'Toggle Inspector',
      dynamicLabel: () => (document.querySelector('.app')?.classList.contains('no-panel') ? 'Show Inspector' : 'Hide Inspector'),
      menu: 'View',
      shortcut: isMac ? 'Ctrl+Mod+I' : undefined,
      run: () => {
        document.querySelector('.app')?.classList.toggle('no-panel');
        app.vp.resize();
      },
    },
    {
      id: 'view.sectionCut',
      label: 'Toggle Section Cut',
      menu: 'View',
      separatorBefore: true,
      enabled: () => app.doc.sections.length > 0,
      run: () => {
        const active = app.doc.sections.find((x) => x.active);
        const sel = app.doc.sections.find((x) => app.selectedItems.has(x.id));
        app.doc.transact('Section Cut', () => {
          if (active) active.active = false;
          else {
            const target = sel ?? app.doc.sections[app.doc.sections.length - 1];
            target.active = true;
          }
        });
      },
    },
    {
      id: 'view.sectionPlanes',
      label: 'Toggle Section Planes',
      dynamicLabel: () => (app.showSectionPlanes ? 'Hide Section Planes' : 'Show Section Planes'),
      menu: 'View',
      run: () => {
        app.showSectionPlanes = !app.showSectionPlanes;
        app.refresh();
      },
    },
    {
      id: 'section.activate',
      label: 'Activate Section Cut',
      menu: 'View',
      context: true,
      enabled: () => app.doc.sections.some((x) => app.selectedItems.has(x.id) && !x.active),
      run: () => {
        const id = app.doc.sections.find((x) => app.selectedItems.has(x.id))!.id;
        app.doc.transact('Section Cut', () => app.doc.sections.forEach((x) => (x.active = x.id === id)));
      },
    },
    {
      id: 'edit.deleteGuides',
      label: 'Delete All Guides',
      menu: 'Edit',
      enabled: () => app.doc.guides.length > 0,
      run: () => {
        app.doc.transact('Delete Guides', () => (app.doc.guides = []));
      },
    },
    {
      id: 'scene.add',
      label: 'Add Scene',
      menu: 'View',
      separatorBefore: true,
      run: () => {
        const name = `Scene ${app.doc.scenes.length + 1}`;
        app.doc.transact('Add Scene', () => app.doc.scenes.push(app.captureScene(name)));
        app.activeScene = app.doc.scenes.length - 1;
        app.emit('change');
      },
    },
    {
      id: 'scene.update',
      label: 'Update Scene',
      menu: 'View',
      enabled: () => app.activeScene >= 0 && app.activeScene < app.doc.scenes.length,
      run: () => {
        const i = app.activeScene;
        app.doc.transact('Update Scene', () => (app.doc.scenes[i] = app.captureScene(app.doc.scenes[i].name)));
      },
    },
    {
      id: 'scene.next',
      label: 'Next Scene',
      menu: 'View',
      shortcut: 'PageDown',
      enabled: () => app.doc.scenes.length > 0,
      run: () => app.goToScene((app.activeScene + 1) % app.doc.scenes.length),
    },
    {
      id: 'scene.prev',
      label: 'Previous Scene',
      menu: 'View',
      shortcut: 'PageUp',
      enabled: () => app.doc.scenes.length > 0,
      run: () => app.goToScene((app.activeScene - 1 + app.doc.scenes.length) % app.doc.scenes.length),
    },
    // ----- Window / settings
    {
      id: 'model.units',
      label: 'Units…',
      menu: 'View',
      separatorBefore: true,
      run: async () => {
        const v = await form(
          'Model units',
          [
            {
              name: 'system',
              label: 'Units',
              type: 'select',
              value: app.doc.units.system,
              options: [
                { value: 'imperial', label: 'Feet & inches' },
                { value: 'metric', label: 'Metric (mm)' },
              ],
            },
            {
              name: 'fraction',
              label: 'Imperial precision',
              type: 'select',
              value: String(app.doc.units.fraction),
              options: [2, 4, 8, 16, 32, 64].map((d) => ({ value: String(d), label: `1/${d}"` })),
            },
            {
              name: 'mmDecimals',
              label: 'Metric precision',
              type: 'select',
              value: String(app.doc.units.mmDecimals),
              options: [
                { value: '0', label: '1 mm' },
                { value: '1', label: '0.1 mm' },
                { value: '2', label: '0.01 mm' },
              ],
            },
          ],
          app.doc.units,
          'Apply',
        );
        if (!v) return;
        app.doc.transact('Units', () => {
          app.doc.units = { system: v.system as 'imperial' | 'metric', fraction: parseInt(String(v.fraction), 10), mmDecimals: parseInt(String(v.mmDecimals), 10) };
        });
        app.emit('selection');
      },
    },
    {
      id: 'app.settings',
      label: isWindows ? 'Settings' : 'Settings…',
      // Mac: in the app menu with ⌘, (the native menu puts it there). Windows has no settings shortcut.
      menu: isMac ? 'App' : 'File',
      shortcut: isMac ? 'Mod+,' : undefined,
      separatorBefore: true,
      run: () => app.emit('settings'),
    },
    // ----- Add-ons
    {
      id: 'addons.manage',
      label: 'Add-on Manager…',
      menu: 'Add-ons',
      run: () => addOnManagerDialog(app, addOns),
    },
    // ----- Help
    {
      id: 'help.help',
      label: 'Workbench3D Help',
      menu: 'Help',
      shortcut: isWindows ? 'F1' : 'Mod+Shift+/',
      run: () => {
        window.open('https://github.com/drakeg/workbench3d#quick-start', '_blank', 'noopener');
      },
    },
    { id: 'help.shortcuts', label: 'Keyboard Shortcuts', menu: 'Help', shortcut: isWindows ? undefined : 'Shift+?', run: () => shortcutsDialog(app) },
    {
      id: 'help.about',
      label: 'About Workbench3D',
      // the Mac About item lives in the app menu
      menu: isMac ? 'App' : 'Help',
      run: () =>
        dialog(
          'Workbench3D',
          `<p><b>Workbench3D ${__APP_VERSION__}</b>: an open-source push/pull 3D modeler for woodworking, welding and fabrication, home and RV interior design.</p>
           <p>MIT licensed. Contributions and add-ons are welcome.</p>
           <p><a href="https://github.com/drakeg/workbench3d" target="_blank" rel="noopener">github.com/drakeg/workbench3d</a></p>`,
        ),
    },
  ];
  for (const c of cmds) app.registerCommand(c);

  function openText(text: string, t: FileTarget) {
    app.doc.load(text);
    app.resetModes();
    app.contextId = 0;
    target = t.handle || t.path ? { ...t, seen: contentId(text) } : null;
    setName(t.name);
    if (t.path) addRecent(t.name, t.path);
    // the model it replaced was saved or given up, so it must not come back at the next start
    store.remove(AUTOSAVE_KEY);
    app.vp.zoomExtents(app.modelBounds());
  }

  async function openPath(path: string) {
    if (!(await confirmDiscard())) return;
    try {
      const fs = await import('@tauri-apps/plugin-fs');
      openText(await fs.readTextFile(path), { name: path.split(/[\\/]/).pop() ?? 'model', path });
    } catch (e) {
      app.toast(`Couldn't open ${path}: ${(e as Error).message ?? e}`, 'error');
    }
  }
  // used by Finder/Explorer "open with" and drag-and-drop
  app.openFileText = async (text: string, name: string, path?: string) => {
    if (!(await confirmDiscard())) return;
    try {
      openText(text, { name, path });
    } catch (e) {
      app.toast(`Couldn't open ${name}: ${(e as Error).message}`, 'error');
    }
  };
  app.openFilePath = openPath;

  // Import a SketchUp file into the open model, as one group, in the group being edited.
  app.importFile = async (name: string, bytes: ArrayBuffer) => {
    if (/\.stl$/i.test(name)) {
      const choice = await form(
        'Import STL',
        [{ name: 'unit', label: 'STL coordinates are in', type: 'select', value: 'mm', options: [
          { value: 'mm', label: 'Millimetres (most STL files)' },
          { value: 'in', label: 'Inches' },
        ] }],
        app.doc.units,
        'Import',
      );
      if (!choice) return;
      try {
        const parsed = importSTL(bytes, choice.unit as 'mm' | 'in');
        const base = name.replace(/\.stl$/i, '');
        const group = app.doc.transact(`Import ${base}`, () => {
          const group = app.doc.newGroup(base);
          group.mesh = parsed.mesh;
          app.context.add(group);
          return group;
        });
        app.setSelection({ groups: [group.id] });
        app.vp.zoomExtents(app.modelBounds());
        app.toast(`Imported ${name}: ${parsed.triangles} triangles${parsed.skipped ? ` (${parsed.skipped} degenerate skipped)` : ''}. STL units are not embedded in the file.`);
      } catch (e) {
        app.toast(`Couldn't import ${name}: ${(e as Error).message ?? e}`, 'error');
      }
      return;
    }
    if (!/\.skp$/i.test(name)) {
      app.toast(`Workbench3D imports SketchUp (.skp) and STL (.stl) files. ${name} isn't a supported format.`, 'error');
      return;
    }
    app.toast(`Importing ${name}…`);
    try {
      const base = name.replace(/\.skp$/i, '');
      const model = await parseSkpFile(bytes);
      const r = app.doc.transact(`Import ${base}`, () => importSkpModel(app.doc, model, base, app.context));
      app.setSelection({ groups: [r.group.id] });
      app.vp.zoomExtents(app.modelBounds());
      const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
      const parts = [n(r.faces, 'face'), n(r.groups, 'group or component', 'groups and components')];
      if (r.tags) parts.push(n(r.tags, 'tag'));
      if (r.scenes) parts.push(n(r.scenes, 'scene'));
      if (r.textures) parts.push(n(r.textures, 'picture'));
      if (r.notes) parts.push(n(r.notes, 'note'));
      if (r.dimensions) parts.push(n(r.dimensions, 'dimension'));
      const summary = `Imported ${name}: ${parts.join(', ')}.`;
      if (!r.skipped.length) return app.toast(summary);
      const imported = app.doc.revision;
      const choice = await dialog(
        'Some things were left out',
        `<p>${esc(summary)}</p><p>These did not come across, or not exactly:</p><ul class="import-skipped">${r.skipped.map((s) => `<li>${esc(s)}</li>`).join('')}</ul><p>The SketchUp file itself was not changed.</p>`,
        ['Undo Import', 'Keep'],
      );
      // only while the import is still the last change
      if (choice === 'Undo Import' && app.doc.revision === imported) app.doc.undo();
    } catch (e) {
      app.toast(`Couldn't import ${name}: ${(e as Error).message ?? e}`, 'error');
    }
  };
  app.saveCurrent = async () => { await save(false); };

  /** Groups the selected ones could go into, named by where they are. */
  function moveTargets(): { value: string; label: string }[] {
    const moving = app.selectedGroups();
    const path = (g: Group): string => (g.parent && g.parent !== app.doc.root ? `${path(g.parent)} › ` : '') + g.name;
    return [...app.doc.root.walk()]
      .filter((g) => !app.doc.lockOn(g, false) && moving.every((m) => app.doc.canReparent(m, g)))
      .map((g) => ({ value: String(g.id), label: g === app.doc.root ? 'Top level of the model' : path(g) }));
  }

  function hasGeometrySelection(): boolean {
    const s = app.selection;
    return s.faces.size > 0 || s.edges.size > 0 || s.groups.size > 0;
  }

  /** The selection as group-able pieces: faces bring their edges along. */
  function groupable(): { faces: number[]; edges: string[]; groups: Group[] } {
    const sel = app.selection;
    const mesh = app.context.mesh;
    const edges = new Set(sel.edges);
    for (const id of sel.faces) {
      const f = mesh.faces.get(id);
      if (f) for (const k of mesh.faceEdgeKeys(f)) edges.add(k);
    }
    return { faces: [...sel.faces], edges: [...edges].filter((k) => mesh.lines.has(k)), groups: app.selectedGroups() };
  }

  function selectionBounds() {
    const ctx = app.context;
    const m = ctx.worldMatrix();
    const box = ctx.mesh.bounds().makeEmpty();
    for (const v of ctx.mesh.verticesOf(app.selection.faces, app.selection.edges)) box.expandByPoint(ctx.mesh.v(v).clone().applyMatrix4(m));
    for (const g of app.selectedGroups()) box.union(g.worldBounds());
    return box.isEmpty() ? app.modelBounds() : box;
  }

  // keep an autosave so a closed tab or crash doesn't lose work
  let timer = 0;
  let warned = false;
  const autosave = () => {
    clearTimeout(timer);
    timer = 0;
    if (!app.doc.dirty) return;
    const ok = writeAutosave(store, app.fileName, app.doc.toJSON());
    if (!ok && !warned) app.toast('This model couldn’t be autosaved (browser storage is full or blocked). Save it to a file to keep your work.', 'error');
    warned = !ok;
  };
  app.on('change', () => {
    clearTimeout(timer);
    timer = app.doc.dirty ? window.setTimeout(autosave, 800) : 0;
  });
  // closing or switching away inside that delay must not lose the last edit
  const flush = () => { if (timer) autosave(); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}

export { kbd } from './os';

function shortcutsDialog(app: App): void {
  const rows: string[] = [];
  const nav = [
    ['Orbit', isMac ? 'Middle-drag, or ⌥-drag' : 'Middle-drag, or Alt-drag'],
    ['Pan', isMac ? 'Right-drag, ⇧+middle-drag, or ⌥⇧-drag' : 'Right-drag, Shift+middle-drag, or Alt+Shift-drag'],
    ['Zoom', 'Scroll wheel / pinch'],
    ['Lock axis while drawing', '→ red, ← green, ↑ blue, ↓ unlock'],
    ['Copy while moving / rotating', isMac ? 'Tap ⌥ (Option)' : 'Tap Ctrl'],
    ['Exact value', 'Just type it (e.g. 24, 48 or 3/4) then Enter'],
  ];
  for (const [a, b] of nav) rows.push(`<tr><td>${a}</td><td>${b}</td></tr>`);
  const box = document.createElement('div');
  box.append(shortcutsEditor(app));
  box.insertAdjacentHTML('beforeend', `<h3>Mouse and drawing</h3><table class="shortcuts">${rows.join('')}</table>`);
  dialog('Keyboard shortcuts', box, ['Close'], true);
}

function addOnManagerDialog(app: App, addOns: AddOnManager): void {
  const wrap = document.createElement('div');
  const render = () => {
    const saved = new Set(addOns.saved().map((s) => s.id));
    const rows = [...addOns.loaded.values()]
      .map(
        ({ addOn, builtin }) => `<tr>
          <td><b>${esc(addOn.name)}</b> <small>${esc(addOn.version ?? '')}</small><br><small>${esc(addOn.description ?? '')}</small></td>
          <td>${builtin ? '<span class="tag">built-in</span>' : saved.has(addOn.id) ? `<button data-remove="${esc(addOn.id)}">Remove</button>` : ''}</td>
        </tr>`,
      )
      .join('');
    wrap.innerHTML = `
      <p>Add-ons add tools and commands. They're plain JavaScript modules: see <code>docs/ADDONS.md</code> in the project for how to write one.</p>
      <p class="warn">Add-ons run with full access to the app and your model. Only load code you trust.</p>
      <table class="addons">${rows}</table>
      <p><button class="primary" data-load>Load add-on file…</button></p>`;
    wrap.querySelector<HTMLButtonElement>('[data-load]')!.onclick = async () => {
      const r = await openFile([{ name: 'JavaScript add-on', extensions: ['js', 'mjs'] }]);
      if (!r) return;
      try {
        const added = await addOns.install(r.text);
        app.toast(`Loaded ${added.map((a) => a.name).join(', ')}`);
        render();
      } catch (e) {
        app.toast(`Couldn't load add-on: ${(e as Error).message}`, 'error');
      }
    };
    wrap.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach((b) => {
      b.onclick = () => {
        addOns.uninstall(b.dataset.remove!);
        app.toast('Removed. It will be gone after the app restarts.');
        render();
      };
    });
  };
  render();
  dialog('Add-on Manager', wrap, ['Close'], true);
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function restoreAutosave(app: App): boolean {
  const r = recoverAutosave(store, (text) => app.doc.load(text));
  if (r.status !== 'restored') return false;
  app.doc.dirty = true;
  app.fileName = r.name;
  return true;
}

/** Offer the work an earlier start could not open. It stays in storage until a copy is saved. */
export async function offerUnreadableWork(app: App): Promise<void> {
  const work = unreadableWork(store);
  if (!work) return;
  const choice = await dialog(
    'Recovered work needs attention',
    '<p>Workbench3D found unsaved work it can’t open, possibly from a newer version. It has been kept. Save a copy so you can open it after updating.</p>',
    ['Keep for Later', 'Save a Copy…'],
  );
  if (choice !== 'Save a Copy…') return;
  try {
    const ext = work.name.split('.').pop()!;
    if (await saveFile(work.name, work.text, [{ name: 'Recovered work', extensions: [ext] }])) store.remove(UNREADABLE_KEY);
  } catch (e) {
    app.toast(`Couldn't save the copy: ${(e as Error).message ?? e}. The recovered work is still kept.`, 'error');
  }
}
