import * as THREE from 'three';
import { App, Command } from '../app/app';
import { kbd } from '../app/commands';
import { isMac, isWindows, menuLabel, withShortcut } from '../app/os';
import { store } from '../app/platform';
import { Group } from '../core/document';
import { formatArea } from '../core/units';
import { icons } from '../tools/icons';
import { pickEntity } from '../tools/select';

export const MATERIALS: { name: string; color: string }[] = [
  { name: 'Pine', color: '#e3c58f' },
  { name: 'Oak', color: '#c8a26b' },
  { name: 'Maple', color: '#ecd9b0' },
  { name: 'Cherry', color: '#b5653f' },
  { name: 'Walnut', color: '#6b4a32' },
  { name: 'Plywood', color: '#d9bd8c' },
  { name: 'MDF', color: '#b89b77' },
  { name: 'Steel', color: '#8c949c' },
  { name: 'Aluminum', color: '#c9ced3' },
  { name: 'Black', color: '#2b2d31' },
  { name: 'White', color: '#f6f6f3' },
  { name: 'Red', color: '#c0392b' },
  { name: 'Blue', color: '#2e6db4' },
  { name: 'Green', color: '#4f8a4b' },
  { name: 'Countertop', color: '#9fa3a6' },
  { name: 'Default', color: '#f4f1ea' },
];

// 'App' is the Mac application menu (About, Settings...). Elsewhere those items live in File and Help.
const MENU_ORDER = ['App', 'File', 'Edit', 'View', 'Draw', 'Tools', 'Add-ons', 'Help'];
export const TOOL_MENUS: Record<string, string[]> = {
  Draw: ['line', 'arc', 'arc3', 'rect', 'circle', 'polygon', 'plane'],
  Tools: ['select', 'eraser', 'paint', 'pushpull', 'followme', 'offset', 'fillet', 'chamfer', 'move', 'rotate', 'scale', 'tape', 'dimension', 'section', 'orbit', 'pan', 'zoom'],
};
const TOOLBAR: string[][] = [
  ['select', 'eraser', 'paint'],
  ['line', 'arc', 'arc3', 'rect', 'circle', 'polygon', 'plane'],
  ['pushpull', 'followme', 'offset', 'fillet', 'chamfer', 'move', 'rotate', 'scale'],
  ['tape', 'dimension', 'section'],
  ['orbit', 'pan', 'zoom'],
];

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

const dropped = (e: DragEvent): number[] => (e.dataTransfer?.getData('application/x-workbench3d-group') ?? '').split(',').filter(Boolean).map(Number);

/** Move groups inside another (or to the top level) as one step, keeping them where they are in the model. */
export function moveGroups(app: App, ids: number[], parentId: number): void {
  const { doc } = app;
  const parent = doc.findGroup(parentId);
  const groups = ids.map((id) => doc.findGroup(id)).filter((g): g is Group => !!g && g.parent !== parent);
  if (!parent || !groups.length) return;
  const lock = doc.lockOn(parent, false) ?? groups.map((g) => doc.lockOn(g)).find(Boolean);
  if (lock) return app.sayLocked(lock);
  const bad = groups.find((g) => !doc.canReparent(g, parent));
  if (bad) return app.toast(`Can't move ${bad.name} there: not into itself, its own contents, or a copy of the same component.`, 'error');
  const moving = groups.map((g) => g.id);
  doc.transact(parent === doc.root ? 'Move Out of Group' : `Move into ${parent.name}`, () => {
    // each move can update other copies of a component, so look the parts up again
    for (const id of moving) if (!doc.reparent(doc.findGroup(id)!, doc.findGroup(parentId)!)) throw new Error('Those parts can’t all go there.');
  });
  app.enterGroup(parentId);
  app.setSelection({ groups: moving });
}

/** Builds the application chrome around the viewport: menus, toolbar, panels and status bar. */
export class UI {
  private toolbar: HTMLElement;
  private menubar: HTMLElement;
  private info: HTMLElement;
  private outliner: HTMLElement;
  private materials: HTMLElement;
  private hintEl: HTMLElement;
  private vcbLabel: HTMLElement;
  private vcbInput: HTMLInputElement;
  private title: HTMLElement;
  private openMenu: HTMLElement | null = null;
  private crumbs: HTMLElement;
  private modes: HTMLElement;
  private spoken: HTMLElement;
  private speakTimer = 0;
  private tagsEl!: HTMLElement;
  private scenesEl!: HTMLElement;
  private componentsEl!: HTMLElement;
  private sceneTabs!: HTMLElement;

  constructor(private app: App, root: HTMLElement, stage: HTMLElement) {
    this.menubar = h('nav', { class: 'menubar', 'aria-label': 'Main menu' });
    this.title = h('div', { class: 'doc-title' });
    const logo = h('div', { class: 'logo', html: `${icons.board}<span>Workbench<b>3D</b></span>` });
    // the top bar doubles as the window's title bar in the desktop app (drag to move the window)
    const topbar = h('header', { class: 'topbar', 'data-tauri-drag-region': '' }, [logo, this.menubar, this.title]);
    logo.setAttribute('data-tauri-drag-region', '');
    this.title.setAttribute('data-tauri-drag-region', '');

    this.toolbar = h('aside', { class: 'toolbar', 'aria-label': 'Tools' });
    this.crumbs = h('div', { class: 'crumbs' });
    this.modes = h('div', { class: 'modes', role: 'status' });
    this.spoken = h('div', { class: 'visually-hidden', 'aria-live': 'polite', 'data-spoken': '' });
    stage.append(this.crumbs, this.modes, this.spoken, h('div', { class: 'toasts' }));

    this.info = h('div', { class: 'section-body' });
    this.materials = h('div', { class: 'section-body swatches' });
    this.outliner = h('div', { class: 'section-body outliner' });
    const section = (title: string, body: HTMLElement, open = true) => {
      const d = h('details', open ? { open: '' } : {}, [h('summary', {}, [title]), body]);
      return d;
    };
    this.tagsEl = h('div', { class: 'section-body tags' });
    this.scenesEl = h('div', { class: 'section-body scenes' });
    this.componentsEl = h('div', { class: 'section-body components' });
    const panel = h('aside', { class: 'panel' }, [
      section('Entity Info', this.info),
      section('Materials', this.materials),
      section('Components', this.componentsEl, false),
      section('Tags', this.tagsEl, false),
      section('Scenes', this.scenesEl, false),
      section('Outliner', this.outliner),
    ]);
    this.sceneTabs = h('div', { class: 'scene-tabs' });
    stage.append(this.sceneTabs);

    this.hintEl = h('div', { class: 'hint' });
    this.vcbLabel = h('label', { for: 'vcb' });
    this.vcbInput = h('input', { id: 'vcb', class: 'vcb', autocomplete: 'off', spellcheck: 'false' });
    const status = h('footer', { class: 'statusbar' }, [this.hintEl, h('div', { class: 'vcb-wrap' }, [this.vcbLabel, this.vcbInput])]);

    root.append(topbar, this.toolbar, stage, panel, status);

    this.vcbInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const text = this.vcbInput.value;
        this.vcbInput.value = '';
        this.vcbInput.blur();
        if (text.trim() && !(app.tool?.vcb?.(text, app) ?? false)) app.toast(`"${text}" isn't a value this tool can use`, 'error');
      } else if (e.key === 'Escape') this.vcbInput.blur();
    });
    this.vcbInput.addEventListener('focus', () => (this.vcbInput.value = app.vcbText));

    document.addEventListener('pointerdown', (e) => {
      if (this.openMenu && !this.menubar.contains(e.target as Node)) this.closeMenu();
      if (this.ctxMenu && !this.ctxMenu.contains(e.target as Node)) this.closeContextMenu();
    });
    app.contextMenu = (x, y) => this.showContextMenu(x, y);
    app.on('rename', () => {
      const f = this.info.querySelector<HTMLInputElement>('.rename-field');
      if (!f) return;
      (f.closest('details') as HTMLDetailsElement | null)?.setAttribute('open', '');
      f.focus();
      f.select();
    });
    // Return/Escape inside the rename field commit or cancel, like Finder/Explorer
    this.info.addEventListener('keydown', (e) => {
      const t = e.target as HTMLInputElement;
      if (!t.classList?.contains('rename-field')) return;
      if (e.key === 'Enter') t.blur();
      if (e.key === 'Escape') {
        this.renderInfo();
      }
    });

    app.on('tool', () => {
      this.renderToolbar();
      this.renderMenus();
    });
    app.on('commands', () => this.renderMenus());
    app.on('selection', () => {
      this.renderInfo();
      this.renderOutliner();
      this.renderMaterials();
    });
    app.on('change', () => {
      this.renderInfo();
      this.renderOutliner();
      this.renderTitle();
      this.renderTags();
      this.renderScenes();
      this.renderComponents();
    });
    app.on('context', () => {
      this.renderOutliner();
      this.renderCrumbs();
      this.renderInfo();
    });
    app.on('hint', () => (this.hintEl.textContent = app.hint));
    app.on('vcb', () => this.renderVCB());
    app.on('mode', () => this.renderModes());

    this.renderToolbar();
    this.renderMenus();
    this.renderInfo();
    this.renderMaterials();
    this.renderOutliner();
    this.renderTitle();
    this.renderCrumbs();
    this.renderVCB();
    this.renderTags();
    this.renderScenes();
    this.renderComponents();
  }

  // ---------- tags ----------

  renderTags(): void {
    const app = this.app;
    const el = this.tagsEl;
    el.innerHTML = '';
    const counts = new Map<string, number>();
    for (const g of app.doc.root.walk()) if (g.tag) counts.set(g.tag, (counts.get(g.tag) ?? 0) + 1);
    for (const t of app.doc.tags) {
      const eye = h('button', { class: 'eye', type: 'button', title: t.visible ? 'Hide tag' : 'Show tag', html: t.visible ? '●' : '◌' });
      eye.onclick = () => app.doc.transact(t.visible ? 'Hide Tag' : 'Show Tag', () => (app.doc.tags.find((x) => x.name === t.name)!.visible = !t.visible));
      const lock = h('button', { class: `mini lock${t.locked ? ' on' : ''}`, type: 'button', title: t.locked ? 'Unlock tag' : 'Lock tag (its parts can’t be changed)', 'aria-label': `${t.locked ? 'Unlock' : 'Lock'} ${t.name}`, 'aria-pressed': String(!!t.locked), html: t.locked ? icons.locked : icons.unlocked });
      lock.onclick = () => app.doc.transact(t.locked ? 'Unlock Tag' : 'Lock Tag', () => app.doc.setTagLocked(t.name, !t.locked));
      const del = h('button', { class: 'mini', type: 'button', title: t.locked ? 'Unlock the tag to delete it' : 'Delete tag (parts become untagged)' }, ['×']);
      del.disabled = !!t.locked;
      del.onclick = () =>
        app.doc.transact('Delete Tag', () => {
          app.doc.deleteTag(t.name);
        });
      el.append(h('div', { class: `ol-item${t.visible ? '' : ' hidden'}` }, [eye, h('span', { class: 'name' }, [t.name]), h('small', { class: 'muted' }, [String(counts.get(t.name) ?? 0)]), lock, del]));
    }
    const add = h('button', { type: 'button', class: 'add' }, ['+ Add tag']);
    add.onclick = async () => {
      const name = await this.askName('New tag', 'Tag name', `Tag ${app.doc.tags.length + 1}`);
      if (!name || app.doc.tags.some((t) => t.name === name)) return;
      const groups = app.selectedGroups().map((g) => g.id);
      app.doc.transact('Add Tag', () => {
        app.doc.tags.push({ name, visible: true });
        // tag whatever is selected
        for (const id of groups) app.doc.findGroup(id)!.tag = name;
      });
    };
    if (!app.doc.tags.length) el.append(h('p', { class: 'muted' }, ['Tags show and hide groups of parts, like "Framing", "Cabinets" or "Electrical".']));
    el.append(h('div', { class: 'actions' }, [add]));
  }

  private async askName(title: string, label: string, value: string): Promise<string | null> {
    const { form } = await import('./dialogs');
    const v = await form(title, [{ name: 'n', label, type: 'text', value }], this.app.doc.units);
    const n = v ? String(v.n).trim() : '';
    return n || null;
  }

  // ---------- scenes ----------

  renderScenes(): void {
    const app = this.app;
    this.scenesEl.innerHTML = '';
    this.sceneTabs.innerHTML = '';
    app.doc.scenes.forEach((sc, i) => {
      const go = h('span', { class: 'name' }, [sc.name]);
      const item = h('div', { class: `ol-item${i === app.activeScene ? ' selected' : ''}` }, [go]);
      item.onclick = () => {
        app.goToScene(i);
        this.renderScenes();
      };
      const ren = h('button', { class: 'mini', type: 'button', title: 'Rename' }, ['✎']);
      ren.onclick = async (e) => {
        e.stopPropagation();
        const n = await this.askName('Rename scene', 'Name', sc.name);
        if (n) app.doc.transact('Rename Scene', () => (app.doc.scenes[i].name = n));
      };
      const del = h('button', { class: 'mini', type: 'button', title: 'Delete scene' }, ['×']);
      del.onclick = (e) => {
        e.stopPropagation();
        app.doc.transact('Delete Scene', () => app.doc.scenes.splice(i, 1));
        if (app.activeScene >= app.doc.scenes.length) app.activeScene = app.doc.scenes.length - 1;
      };
      item.append(ren, del);
      this.scenesEl.append(item);
      const tab = h('button', { type: 'button', class: i === app.activeScene ? 'active' : '' }, [sc.name]);
      tab.onclick = () => {
        app.goToScene(i);
        this.renderScenes();
      };
      this.sceneTabs.append(tab);
    });
    this.sceneTabs.style.display = app.doc.scenes.length ? 'flex' : 'none';
    const add = h('button', { type: 'button', class: 'add' }, ['+ Add scene']);
    add.onclick = () => app.runCommand('scene.add');
    const upd = h('button', { type: 'button' }, ['Update']);
    upd.onclick = () => app.runCommand('scene.update');
    if (!app.doc.scenes.length) this.scenesEl.append(h('p', { class: 'muted' }, ['Scenes save a camera view plus which tags are visible, like "Floor plan" or "Kitchen wall".']));
    this.scenesEl.append(h('div', { class: 'actions' }, [add, ...(app.activeScene >= 0 ? [upd] : [])]));
  }

  // ---------- components ----------

  renderComponents(): void {
    const app = this.app;
    const el = this.componentsEl;
    el.innerHTML = '';
    for (const c of app.doc.components) {
      const n = app.doc.instances(c.id).length;
      const place = h('button', { class: 'mini', type: 'button', title: 'Place another copy' }, ['+']);
      place.onclick = (e) => {
        e.stopPropagation();
        const src = app.doc.instances(c.id)[0];
        if (!src) return;
        const b = app.modelBounds();
        const copy = app.doc.transact('Place Component', () => {
          const d = app.doc.duplicateGroup(src);
          // put it beside the model, at ground level
          const wb = d.worldBounds();
          d.matrix.premultiply(new THREE.Matrix4().makeTranslation(b.max.x + 6 - wb.min.x, 0, -wb.min.z));
          d.parent?.remove(d);
          app.context.add(d);
          return d;
        });
        app.setSelection({ groups: [copy.id] });
        app.setTool('move');
      };
      const item = h('div', { class: 'ol-item' }, [h('span', { class: 'comp-icon', html: '◆' }), h('span', { class: 'name', title: c.description ?? '' }, [c.name]), h('small', { class: 'muted' }, [`×${n}`]), place]);
      item.onclick = () => {
        // select every instance in the current context
        const ids = app.context.children.filter((g) => g.componentId === c.id).map((g) => g.id);
        app.setSelection({ groups: ids });
      };
      el.append(item);
    }
    if (!app.doc.components.length) el.append(h('p', { class: 'muted' }, ['Components are reusable parts: edit one and every copy updates. Select something and press G.']));
  }

  // ---------- menus ----------

  private closeMenu(): void {
    this.openMenu?.classList.remove('open');
    this.openMenu = null;
  }

  renderMenus(): void {
    this.menubar.innerHTML = '';
    const byMenu = new Map<string, Command[]>();
    for (const c of this.app.commands.values()) {
      const m = c.menu ?? 'Tools';
      if (!byMenu.has(m)) byMenu.set(m, []);
      byMenu.get(m)!.push(c);
    }
    const toolMenus = new Map<string, string[]>(Object.entries(TOOL_MENUS));
    // add-on tools go in the Tools menu
    const known = new Set(Object.values(TOOL_MENUS).flat());
    for (const t of this.app.tools.values()) if (!known.has(t.id)) toolMenus.get('Tools')!.push(t.id);

    for (const name of MENU_ORDER) {
      if (name === 'App' && !isMac) continue;
      const items: HTMLElement[] = [];
      for (const id of toolMenus.get(name) ?? []) {
        const t = this.app.tools.get(id);
        if (!t) continue;
        const b = h('button', { class: 'menu-item', type: 'button', role: 'menuitem' }, [h('span', {}, [menuLabel(t.name)]), h('kbd', {}, [t.shortcut ? kbd(t.shortcut) : ''])]);
        b.onclick = () => {
          this.closeMenu();
          this.app.setTool(t.id);
        };
        items.push(b);
      }
      // Apple: About first, then Settings…
      const cmds = [...(byMenu.get(name) ?? [])].sort((a, b) => (name === 'App' ? Number(b.id === 'help.about') - Number(a.id === 'help.about') : 0));
      for (const c of cmds) {
        if ((c.separatorBefore || (name === 'App' && c.id === 'app.settings')) && items.length) items.push(h('hr'));
        const label = h('span', {}, [menuLabel(c.label)]);
        const b = h('button', { class: `menu-item${c.submenu ? ' has-sub' : ''}`, type: 'button', role: 'menuitem' }, [label, h('kbd', {}, [c.submenu ? '▸' : c.shortcut ? kbd(c.shortcut) : ''])]);
        b.onclick = () => {
          if (c.submenu) return;
          this.closeMenu();
          this.app.runCommand(c.id);
        };
        b.dataset.cmd = c.id;
        if (c.submenu) {
          const sub = h('div', { class: 'menu-list submenu', role: 'menu' });
          const wrapSub = h('div', { class: 'sub-wrap' }, [b, sub]);
          b.onpointerenter = () => {
            sub.innerHTML = '';
            for (const it of c.submenu!()) {
              if (it.separatorBefore) sub.append(h('hr'));
              const sb = h('button', { class: 'menu-item', type: 'button', role: 'menuitem' }, [h('span', {}, [menuLabel(it.label)])]);
              sb.disabled = it.enabled === false;
              sb.onclick = () => {
                this.closeMenu();
                it.run();
              };
              sub.append(sb);
            }
          };
          items.push(wrapSub);
          continue;
        }
        items.push(b);
      }
      if (!items.length) continue;
      const list = h('div', { class: 'menu-list', role: 'menu' }, items);
      const btn = h('button', { class: `menu-btn${name === 'App' ? ' app-menu' : ''}`, type: 'button', 'aria-haspopup': 'true' }, [name === 'App' ? 'Workbench3D' : menuLabel(name)]);
      const wrap = h('div', { class: 'menu' }, [btn, list]);
      const open = () => {
        // refresh labels and enabled state when opening
        list.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((el) => {
          const c = this.app.commands.get(el.dataset.cmd!);
          el.disabled = !!(c?.enabled && !c.enabled());
          if (c?.dynamicLabel) el.querySelector('span')!.textContent = menuLabel(c.dynamicLabel());
        });
        this.closeMenu();
        wrap.classList.add('open');
        this.openMenu = wrap;
      };
      btn.onclick = () => (this.openMenu === wrap ? this.closeMenu() : open());
      btn.onpointerenter = () => {
        if (this.openMenu && this.openMenu !== wrap) open();
      };
      this.menubar.append(wrap);
    }
  }

  // ---------- right-click menu ----------

  private ctxMenu: HTMLElement | null = null;

  private closeContextMenu(): void {
    this.ctxMenu?.remove();
    this.ctxMenu = null;
  }

  showContextMenu(clientX: number, clientY: number): void {
    const app = this.app;
    this.closeContextMenu();
    const r = app.vp.dom.getBoundingClientRect();
    const p = pickEntity(app, { x: clientX - r.left, y: clientY - r.top }, true);
    // right-clicking something outside the selection selects it, like most apps
    if (p) {
      const sel = app.selection;
      const inSel = p.kind === 'face' ? sel.faces.has(p.id as number) : p.kind === 'edge' ? sel.edges.has(p.id as string) : sel.groups.has(p.id as number);
      if (!inSel) app.setSelection(p.kind === 'face' ? { faces: [p.id as number] } : p.kind === 'edge' ? { edges: [p.id as string] } : { groups: [p.id as number] });
    }
    const items: HTMLElement[] = [];
    let lastMenu = '';
    for (const c of app.commands.values()) {
      if (!c.context || (c.enabled && !c.enabled())) continue;
      if (lastMenu && c.menu !== lastMenu) items.push(h('hr'));
      lastMenu = c.menu ?? '';
      // Mac context menus never show shortcuts (they belong in the menu bar); Windows menus teach them
      const label = menuLabel(c.dynamicLabel?.() ?? c.label);
      const b = h('button', { class: 'menu-item', type: 'button', role: 'menuitem' }, [h('span', {}, [label]), h('kbd', {}, [!isMac && c.shortcut ? kbd(c.shortcut) : ''])]);
      b.onclick = () => {
        this.closeContextMenu();
        app.runCommand(c.id);
      };
      items.push(b);
    }
    if (!items.length) return;
    const menu = h('div', { class: 'menu-list context-menu', role: 'menu' }, items);
    document.body.append(menu);
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    menu.style.left = `${Math.min(clientX, window.innerWidth - mw - 6)}px`;
    menu.style.top = `${Math.min(clientY, window.innerHeight - mh - 6)}px`;
    this.ctxMenu = menu;
  }

  // ---------- toolbar ----------

  renderToolbar(): void {
    this.toolbar.innerHTML = '';
    const groups = TOOLBAR.map((g) => [...g]);
    const known = new Set(groups.flat());
    const extra = [...this.app.tools.values()].filter((t) => !known.has(t.id) && t.icon).map((t) => t.id);
    if (extra.length) groups.push(extra);
    for (const g of groups) {
      const div = h('div', { class: 'tool-group' });
      for (const id of g) {
        const t = this.app.tools.get(id);
        if (!t) continue;
        const b = h('button', {
          class: `tool-btn${this.app.tool?.id === id ? ' active' : ''}`,
          type: 'button',
          title: withShortcut(menuLabel(t.name), t.shortcut),
          'aria-label': menuLabel(t.name),
          html: t.icon ?? `<span>${t.name[0]}</span>`,
        });
        b.onclick = () => this.app.setTool(id);
        div.append(b);
      }
      this.toolbar.append(div);
    }
    const ext = h('button', { class: 'tool-btn', type: 'button', title: withShortcut(menuLabel('Zoom Extents'), this.app.commands.get('view.extents')?.shortcut), 'aria-label': menuLabel('Zoom Extents'), html: icons.extents });
    ext.onclick = () => this.app.runCommand('view.extents');
    this.toolbar.append(h('div', { class: 'tool-group' }, [ext]));
    // Windows apps keep Settings one click away (the gear at the bottom); a Mac uses ⌘, and the app menu
    if (isWindows) {
      const gear = h('button', { class: 'tool-btn settings-btn', type: 'button', title: 'Settings', 'aria-label': 'Settings', html: icons.settings });
      gear.onclick = () => this.app.runCommand('app.settings');
      this.toolbar.append(h('div', { class: 'tool-group bottom' }, [gear]));
    }
  }

  // ---------- status ----------

  renderVCB(): void {
    this.vcbLabel.textContent = this.app.vcbLabel;
    if (document.activeElement !== this.vcbInput) {
      this.vcbInput.value = this.app.vcbText || '';
      this.vcbInput.placeholder = this.app.vcbValue;
    }
    this.vcbInput.classList.toggle('typing', !!this.app.vcbText);
    // read a measurement out once it settles, not on every pointer move
    clearTimeout(this.speakTimer);
    this.speakTimer = window.setTimeout(() => {
      const value = this.app.vcbText || this.app.vcbValue;
      const text = value ? `${this.app.vcbLabel}: ${value}` : '';
      if (this.spoken.textContent !== text) this.spoken.textContent = text;
    }, 700);
  }

  /** Ways of looking and drawing that would puzzle someone who forgot them, each with its way out. */
  private renderModes(): void {
    const { app } = this;
    this.modes.innerHTML = '';
    const chip = (text: string, action: string, run: () => void) => {
      const b = h('button', { type: 'button' }, [menuLabel(action)]);
      b.onclick = run;
      this.modes.append(h('div', { class: 'mode-chip' }, [text, b]));
    };
    if (app.isolated) chip('Only the isolated parts are shown', 'Show Everything', () => app.isolate(null));
    if (app.drawPlane) chip('Drawing on a set plane', 'Clear Plane', () => app.setDrawPlane(null));
  }

  renderTitle(): void {
    this.title.textContent = `${this.app.fileName}${this.app.doc.dirty ? ' •' : ''}`;
    document.title = `${this.app.fileName} – Workbench3D`;
  }

  renderCrumbs(): void {
    this.crumbs.innerHTML = '';
    const path: Group[] = [];
    for (let g: Group | null = this.app.context; g; g = g.parent) path.unshift(g);
    if (path.length < 2) {
      this.crumbs.style.display = 'none';
      return;
    }
    this.crumbs.style.display = 'flex';
    path.forEach((g, i) => {
      const b = h('button', { type: 'button' }, [g.name]);
      b.onclick = () => this.app.enterGroup(g.id);
      if (i) this.crumbs.append(h('span', {}, ['›']));
      this.crumbs.append(b);
    });
    const done = h('button', { type: 'button', class: 'done' }, ['Close group (Esc)']);
    done.onclick = () => this.app.exitGroup();
    this.crumbs.append(done);
  }

  // ---------- entity info ----------

  renderInfo(): void {
    const app = this.app;
    const u = app.doc.units;
    const sel = app.selection;
    const ctx = app.context;
    this.info.innerHTML = '';
    const row = (k: string, v: string | Node) => this.info.append(h('div', { class: 'kv' }, [h('span', {}, [k]), typeof v === 'string' ? h('b', {}, [v]) : v]));

    const groups = app.selectedGroups();
    if (app.selectionEmpty()) {
      let faces = 0;
      let gcount = 0;
      for (const g of app.doc.root.walk()) {
        faces += g.mesh.faces.size;
        if (g !== app.doc.root) gcount++;
      }
      this.info.append(h('p', { class: 'muted' }, ['Nothing selected.']));
      row('Faces', String(faces));
      row('Groups', String(gcount));
      row('Units', u.system === 'imperial' ? `Inches (1/${u.fraction}")` : 'Millimetres');
      return;
    }

    if (groups.length === 1 && !sel.faces.size && !sel.edges.size) {
      const g = groups[0];
      const name = h('input', { value: g.name, 'aria-label': 'Group name', class: 'rename-field' });
      name.onchange = () => {
        const v = name.value.trim() || 'Group';
        app.doc.transact('Rename', () => (app.doc.findGroup(g.id)!.name = v));
      };
      this.info.append(h('div', { class: 'kv stack' }, [h('span', {}, ['Group name']), name]));
      const size = g.localBounds().getSize(new THREE.Vector3());
      // sort as thickness × width × length for cut lists
      const dims = [size.x, size.y, size.z];
      row('R × G × B', dims.map((d) => app.fmt(d)).join(' × '));
      const sorted = [...dims].sort((a, b) => a - b);
      row('T × W × L', sorted.map((d) => app.fmt(d)).join(' × '));
      let area = 0;
      for (const d of g.walk()) for (const f of d.mesh.faces.values()) area += d.mesh.area(f);
      row('Surface area', formatArea(area, u));
      // plain values only; structured data (a cabinet's recipe) gets its own control below
      for (const [k, v] of Object.entries(g.attributes)) if (v === null || typeof v !== 'object') row(k, String(v));
      if (g.attributes.cabinet && typeof g.attributes.cabinet === 'object') {
        const edit = h('button', { type: 'button' }, ['Edit cabinet…']);
        edit.onclick = () => app.runCommand('cabinet.edit');
        this.info.append(h('div', { class: 'actions' }, [edit]));
      }
      const def = app.doc.component(g.componentId);
      if (def) row('Component', `${def.name} (${app.doc.instances(def.id).length} in model)`);
      const tagSel = h('select', { 'aria-label': 'Tag' });
      tagSel.append(h('option', { value: '' }, ['Untagged']));
      for (const t of app.doc.tags) tagSel.append(h('option', { value: t.name }, [t.name]));
      tagSel.append(h('option', { value: '__new' }, ['New tag…']));
      tagSel.value = g.tag;
      tagSel.onchange = async () => {
        let v = tagSel.value;
        if (v === '__new') {
          const n = await this.askName('New tag', 'Tag name', `Tag ${app.doc.tags.length + 1}`);
          if (!n) return this.renderInfo();
          v = n;
        }
        app.doc.transact('Tag', () => {
          if (v && !app.doc.tags.some((t) => t.name === v)) app.doc.tags.push({ name: v, visible: true });
          app.doc.findGroup(g.id)!.tag = v;
        });
      };
      this.info.append(h('div', { class: 'kv stack' }, [h('span', {}, ['Tag']), tagSel]));
      const actions = h('div', { class: 'actions' });
      const edit = h('button', { type: 'button' }, ['Edit group']);
      edit.onclick = () => app.enterGroup(g.id);
      const explode = h('button', { type: 'button' }, ['Explode']);
      explode.onclick = () => app.runCommand('edit.explode');
      const hide = h('button', { type: 'button' }, ['Hide']);
      hide.onclick = () => app.runCommand('edit.hide');
      actions.append(edit, explode, hide);
      if (def && app.doc.instances(def.id).length > 1) {
        const uniq = h('button', { type: 'button' }, ['Make unique']);
        uniq.onclick = () => app.runCommand('edit.makeUnique');
        actions.append(uniq);
      } else if (!def) {
        const comp = h('button', { type: 'button' }, ['Make component']);
        comp.onclick = () => app.runCommand('edit.component');
        actions.append(comp);
      }
      this.info.append(actions);
      return;
    }

    if (app.selectedItems.size && !groups.length && !sel.faces.size && !sel.edges.size) {
      const ids = app.selectedItems;
      const n = (arr: { id: number }[]) => arr.filter((x) => ids.has(x.id)).length;
      const g2 = n(app.doc.guides);
      const d2 = n(app.doc.dimensions);
      const s2 = n(app.doc.sections);
      const n2 = n(app.doc.notes);
      const bits = [g2 && `${g2} guide${g2 > 1 ? 's' : ''}`, d2 && `${d2} dimension${d2 > 1 ? 's' : ''}`, s2 && `${s2} section plane${s2 > 1 ? 's' : ''}`, n2 && `${n2} note${n2 > 1 ? 's' : ''}`].filter(Boolean);
      this.info.append(h('p', {}, [bits.join(', ')]));
      const del = h('button', { type: 'button' }, ['Delete']);
      del.onclick = () => app.runCommand('edit.delete');
      const actions = h('div', { class: 'actions' }, [del]);
      const label = ids.size === 1 ? [...app.doc.notes, ...app.doc.dimensions.filter((x) => x.text)].find((x) => ids.has(x.id)) : undefined;
      if (label) {
        const edit = h('button', { type: 'button' }, ['Edit text…']);
        edit.onclick = () => app.runCommand('edit.labelText');
        actions.append(edit);
      }
      if (s2) {
        const act = h('button', { type: 'button' }, ['Toggle cut']);
        act.onclick = () => app.runCommand('view.sectionCut');
        actions.append(act);
      }
      this.info.append(actions);
      return;
    }
    const parts: string[] = [];
    if (groups.length) parts.push(`${groups.length} group${groups.length > 1 ? 's' : ''}`);
    if (sel.faces.size) parts.push(`${sel.faces.size} face${sel.faces.size > 1 ? 's' : ''}`);
    if (sel.edges.size) parts.push(`${sel.edges.size} edge${sel.edges.size > 1 ? 's' : ''}`);
    this.info.append(h('p', {}, [parts.join(', ')]));
    const m = ctx.worldMatrix();
    if (sel.faces.size) {
      let area = 0;
      for (const id of sel.faces) {
        const f = ctx.mesh.faces.get(id);
        if (f) area += ctx.mesh.area(f);
      }
      row('Area', formatArea(area, u));
    }
    if (sel.edges.size) {
      let len = 0;
      for (const k of sel.edges) {
        const [a, b] = k.split(':').map(Number);
        if (ctx.mesh.verts.has(a) && ctx.mesh.verts.has(b)) len += ctx.mesh.v(a).clone().applyMatrix4(m).distanceTo(ctx.mesh.v(b).clone().applyMatrix4(m));
      }
      row(sel.edges.size === 1 ? 'Length' : 'Total length', app.fmt(len));
    }
    if (sel.faces.size || sel.edges.size) {
      const actions = h('div', { class: 'actions' });
      const grp = h('button', { type: 'button' }, ['Make group']);
      grp.onclick = () => app.runCommand('edit.group');
      actions.append(grp);
      this.info.append(actions);
    }
  }

  // ---------- materials ----------

  renderMaterials(): void {
    this.materials.innerHTML = '';
    for (const m of MATERIALS) {
      const b = h('button', { class: `swatch${this.app.paintColor === m.color ? ' active' : ''}`, type: 'button', title: m.name, style: `--sw:${m.color}` });
      b.onclick = () => {
        this.app.paintColor = m.color;
        if (this.app.tool?.id !== 'paint') this.app.setTool('paint');
        this.renderMaterials();
      };
      this.materials.append(b);
    }
    const custom = h('input', { type: 'color', value: this.app.paintColor, title: 'Custom colour', 'aria-label': 'Custom colour' });
    custom.oninput = () => {
      this.app.paintColor = custom.value;
      if (this.app.tool?.id !== 'paint') this.app.setTool('paint');
    };
    this.materials.append(custom);
  }

  // ---------- outliner ----------

  renderOutliner(): void {
    this.outliner.innerHTML = '';
    const app = this.app;
    const build = (g: Group, depth: number) => {
      for (const c of g.children) {
        const selected = app.selection.groups.has(c.id);
        const editing = app.context === c;
        const eye = h('button', { class: 'eye', type: 'button', title: c.hidden ? 'Show' : 'Hide', html: c.hidden ? '◌' : '●' });
        eye.onclick = (e) => {
          e.stopPropagation();
          app.doc.transact(c.hidden ? 'Show' : 'Hide', () => (app.doc.findGroup(c.id)!.hidden = !c.hidden));
        };
        const locked = app.doc.lockOn(c);
        const label = h('span', { class: 'name' }, [c.componentId != null ? '◆ ' : '', c.name]);
        const item = h('div', { class: `ol-item${selected ? ' selected' : ''}${editing ? ' editing' : ''}${c.hidden ? ' hidden' : ''}`, style: `padding-left:${8 + depth * 14}px` }, [eye, label]);
        if (locked) item.append(h('span', { class: 'lock on', title: `${locked} is locked`, html: icons.locked }));
        item.onclick = (e) => {
          if (locked) return app.sayLocked(locked);
          // Ctrl/⌘-click adds or removes, among parts in the same group
          if ((isMac ? e.metaKey : e.ctrlKey) && app.context === c.parent) {
            const groups = new Set(app.selection.groups);
            if (!groups.delete(c.id)) groups.add(c.id);
            return app.setSelection({ ...app.selection, groups, items: app.selectedItems });
          }
          if (c.parent && app.context !== c.parent) app.enterGroup(c.parent.id);
          app.setSelection({ groups: [c.id] });
        };
        item.ondblclick = () => app.enterGroup(c.id);
        // Drag a group onto another to move it inside (it stays where it is in the model);
        // drop it on the empty part of the list to move it back to the top level.
        item.draggable = true;
        item.dataset.groupId = String(c.id);
        item.ondragstart = (e) => {
          // dragging one of several selected parts takes them all
          const ids = app.selection.groups.has(c.id) ? [...app.selection.groups] : [c.id];
          e.dataTransfer?.setData('application/x-workbench3d-group', ids.join(','));
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        };
        item.ondragover = (e) => {
          if (!e.dataTransfer?.types.includes('application/x-workbench3d-group')) return;
          e.preventDefault();
          e.stopPropagation();
          item.classList.add('drop-target');
        };
        item.ondragleave = () => item.classList.remove('drop-target');
        item.ondrop = (e) => {
          e.preventDefault();
          e.stopPropagation();
          item.classList.remove('drop-target');
          moveGroups(app, dropped(e), c.id);
        };
        this.outliner.append(item);
        build(c, depth + 1);
      }
    };
    build(app.doc.root, 0);
    if (!app.doc.root.children.length) this.outliner.append(h('p', { class: 'muted' }, ['Groups you make appear here.']));
    this.outliner.ondragover = (e) => {
      if (e.dataTransfer?.types.includes('application/x-workbench3d-group')) e.preventDefault();
    };
    this.outliner.ondrop = (e) => {
      e.preventDefault();
      moveGroups(app, dropped(e), app.doc.root.id);
    };
  }

  /** First-run quick start card. */
  welcome(stage: HTMLElement): void {
    if (store.get('workbench3d.welcomed')) return;
    const card = h('div', {
      class: 'welcome',
      html: `
      <h2>Welcome to Workbench3D</h2>
      <ol>
        <li>Press <kbd>R</kbd> and click twice on the ground to draw a rectangle. Type <kbd>24, 48</kbd> then Enter for exact sizes.</li>
        <li>Press <kbd>P</kbd>, click the rectangle, move up and click to push/pull it into a solid.</li>
        <li>Select it all (<kbd>${kbd('Mod+A')}</kbd>) and make a group (<kbd>${kbd('Mod+G')}</kbd>) so it stays a separate part.</li>
        <li>Orbit with middle-drag or ${isMac ? '⌥' : 'Alt'}-drag, pan with right-drag, scroll to zoom.</li>
      </ol>
      <p>Try <b>Add-ons → Insert Lumber</b> or <b>Insert Steel</b> for ready-made parts, and <b>Cut List</b> when you're done.</p>
      <p><b>Making cabinets?</b> The Cabinet Builder makes a base, wall or tall cabinet from its sizes, ready for the Cut List and a printed cutting plan.</p>`,
    });
    const done = () => {
      store.set('workbench3d.welcomed', '1');
      card.remove();
    };
    const cabinet = h('button', { type: 'button' }, ['Build a Cabinet…']);
    cabinet.onclick = () => {
      done();
      this.app.runCommand('cabinet.build');
    };
    const ok = h('button', { class: 'primary', type: 'button' }, ['Got it']);
    ok.onclick = done;
    card.append(h('div', { class: 'welcome-actions' }, [cabinet, ok]));
    stage.append(card);
  }
}
