import type { App } from '../app/app';
import { kbd, menuLabel, os } from '../app/os';
import { openFile, saveFile } from '../app/platform';
import { isFixed, PRESETS, readShortcutFile, shortcutFromEvent, ShortcutItem, writeShortcutFile } from '../app/shortcuts';

const FILES = [{ name: 'Shortcuts', extensions: ['json'] }];

/**
 * The list of shortcuts, each one a button: click it, press the new keys. Keys that are already
 * taken are never assigned twice; the row offers to move them instead.
 */
export function shortcutsEditor(app: App): HTMLElement {
  const root = document.createElement('div');
  root.className = 'shortcuts-editor';
  let recording: { id: string; stop: () => void } | null = null;
  let note: { id: string; text: string; replace?: () => void } | null = null;

  let summary: { text: string; problems: string[]; undo?: () => void } | null = null;

  const button = (text: string, cls: string, run: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.onclick = run;
    return b;
  };

  const done = (id: string, r: ReturnType<App['shortcuts']['set']>, retry: () => void) => {
    summary = null;
    note = r.ok ? null : { id, text: `${r.reason}.`, replace: r.usedBy ? retry : undefined };
    render(id);
  };

  /** Swap to a whole set of keys, say what couldn't be used, and offer the way back. */
  const use = (raw: Record<string, unknown>, what: string) => {
    const plan = app.shortcuts.plan(raw);
    const before = app.shortcuts.current();
    app.shortcuts.replaceAll(plan.overrides);
    note = null;
    summary = {
      text: `${what} in use.${plan.problems.length ? ' Not everything could be used:' : ''}`,
      problems: plan.problems,
      undo: () => {
        app.shortcuts.replaceAll(before);
        summary = null;
        render();
      },
    };
    render();
  };
  const attempt = (fn: () => Promise<void>) => () =>
    void fn().catch((e) => {
      summary = { text: String((e as Error)?.message ?? e), problems: [] };
      render();
    });

  const record = (item: ShortcutItem) => {
    recording?.stop();
    note = null;
    const onKey = (e: KeyboardEvent) => {
      // on the window and in the capture phase, so the dialog and the app never see the key
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.key === 'Escape') {
        recording?.stop();
        return render(item.id);
      }
      const keys = shortcutFromEvent(e, os);
      if (!keys) return;
      recording?.stop();
      done(item.id, app.shortcuts.set(item.id, keys), () => done(item.id, app.shortcuts.set(item.id, keys, true), () => {}));
    };
    const onPointer = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('.shortcut-key.recording')) return;
      recording?.stop();
      // let the click land before the rows are rebuilt
      setTimeout(() => { if (!recording && root.isConnected) render(); });
    };
    const stop = () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
      app.shortcuts.recording = false;
      recording = null;
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    app.shortcuts.recording = true;
    recording = { id: item.id, stop };
    render(item.id);
  };

  const render = (focus?: string) => {
    root.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'shortcuts-head';
    const help = document.createElement('span');
    help.textContent = 'Click a shortcut, then press the new keys. Escape cancels.';
    const all = button(menuLabel('Reset All'), 'shortcuts-reset-all', () => {
      note = null;
      summary = null;
      app.shortcuts.resetAll();
      render();
    });
    all.disabled = !app.shortcuts.customized;
    head.append(help, all);
    const sets = document.createElement('div');
    sets.className = 'shortcuts-head shortcuts-sets';
    const pick = document.createElement('select');
    pick.setAttribute('aria-label', 'Shortcut preset');
    const now = app.shortcuts.preset();
    for (const p of [...PRESETS, ...(now ? [] : [{ id: 'own', name: 'My own keys', about: '' }])]) pick.append(new Option(menuLabel(p.name), p.id));
    pick.value = now ?? 'own';
    pick.title = PRESETS.find((p) => p.id === now)?.about ?? '';
    pick.onchange = () => {
      const p = PRESETS.find((x) => x.id === pick.value);
      if (p) use(p.keys, p.name);
    };
    const load = button('Import…', 'shortcuts-import', attempt(async () => {
      const f = await openFile(FILES);
      if (f) use(readShortcutFile(f.text), f.target.name);
    }));
    const save = button('Export…', 'shortcuts-export', attempt(async () => void (await saveFile('workbench3d-shortcuts.json', writeShortcutFile(app.shortcuts.current()), FILES))));
    save.disabled = !app.shortcuts.customized;
    const files = document.createElement('span');
    files.append(load, ' ', save);
    sets.append(pick, files);
    const table = document.createElement('table');
    table.className = 'shortcuts';
    for (const item of app.shortcuts.items().sort((a, b) => Number(b.id.startsWith('tool:')) - Number(a.id.startsWith('tool:')))) {
      const now = app.shortcuts.get(item.id);
      const tr = document.createElement('tr');
      tr.dataset.id = item.id;
      const name = document.createElement('td');
      name.textContent = menuLabel(item.name);
      const keys = document.createElement('td');
      keys.className = 'keys';
      const isRec = recording?.id === item.id;
      if (isFixed(item.id)) {
        const k = document.createElement('kbd');
        k.textContent = now.shortcut ? kbd(now.shortcut) : '';
        k.title = 'System shortcut';
        keys.append(k);
      } else {
        if (app.shortcuts.isCustom(item.id) && !isRec) {
          const reset = () => done(item.id, app.shortcuts.reset(item.id), () => done(item.id, app.shortcuts.reset(item.id, true), () => {}));
          const b = button('↺', 'shortcut-mini', reset);
          b.title = item.default ? `Reset to ${kbd(item.default)}` : 'Reset to none';
          b.setAttribute('aria-label', `Reset the shortcut for ${item.name}`);
          keys.append(b);
        }
        if (now.shortcut && !isRec) {
          const b = button('×', 'shortcut-mini', () => done(item.id, app.shortcuts.set(item.id, null), () => {}));
          b.title = 'Remove the shortcut';
          b.setAttribute('aria-label', `Remove the shortcut for ${item.name}`);
          keys.append(b);
        }
        const b = button(isRec ? 'Press keys…' : now.shortcut ? kbd(now.shortcut) : 'None', `shortcut-key${isRec ? ' recording' : ''}${now.shortcut ? '' : ' empty'}`, () => record(item));
        b.setAttribute('aria-label', `${item.name}: ${now.shortcut ? kbd(now.shortcut) : 'no shortcut'}. Change`);
        keys.append(b);
      }
      tr.append(name, keys);
      table.append(tr);
      const other = now.conflict && app.shortcuts.items().find((i) => i.id === now.conflict!.with);
      const message = note?.id === item.id ? note.text : other ? `${kbd(now.conflict!.shortcut)} is used by ${menuLabel(other.name)}.` : '';
      if (message) {
        const line = document.createElement('div');
        line.className = 'shortcut-note';
        line.setAttribute('role', 'status');
        line.append(message);
        if (note?.id === item.id && note.replace) line.append(' ', button('Use here instead', 'shortcut-replace', note.replace));
        name.append(line);
      }
    }
    root.append(head, sets);
    if (summary) {
      const box = document.createElement('div');
      box.className = 'shortcuts-summary';
      box.setAttribute('role', 'status');
      box.append(summary.text);
      if (summary.undo) box.append(' ', button('Undo', 'shortcuts-undo', summary.undo));
      if (summary.problems.length) {
        const ul = document.createElement('ul');
        for (const p of summary.problems) {
          const li = document.createElement('li');
          li.textContent = p;
          ul.append(li);
        }
        box.append(ul);
      }
      root.append(box);
    }
    root.append(table);
    if (focus) root.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(focus)}"] .shortcut-key`)?.focus({ preventScroll: true });
  };
  render();
  return root;
}
