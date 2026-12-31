import { OS } from './os';

/**
 * Customizable keyboard shortcuts. A shortcut is text like "Mod+Shift+Z" (Mod = ⌘ on a Mac, Ctrl
 * elsewhere). People's changes are kept per operating system, because the free keys differ, and
 * two actions never answer to the same keys: `resolveShortcuts` decides who gets them.
 */

/** null means "no shortcut". Ids look like "tool:line" or "command:file.save". */
export type ShortcutOverrides = Record<string, string | null>;

export interface ShortcutItem {
  id: string;
  name: string;
  default?: string;
}

export interface ResolvedShortcut {
  shortcut?: string;
  /** The shortcut this action wanted and the action that has it. */
  conflict?: { shortcut: string; with: string };
}

/** Cut, Copy, Paste and Select All belong to the system: they also work in text fields. */
const FIXED = new Set(['command:edit.cut', 'command:edit.copy', 'command:edit.paste', 'command:edit.selectAll']);
export const isFixed = (id: string) => FIXED.has(id);

/** Physical keys (KeyboardEvent.code) for everything that isn't a letter, digit or F-key. */
const CODES: Record<string, string> = {
  Slash: '/', Comma: ',', Period: '.', Minus: '-', Equal: '=', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`',
  Space: 'Space', Delete: 'Delete', Backspace: 'Delete', PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Insert: 'Insert',
  Enter: 'Enter', NumpadEnter: 'Enter', Tab: 'Tab', Escape: 'Escape', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ContextMenu: 'ContextMenu',
};
const NAMED = new Map([...Object.values(CODES), ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`)].map((k) => [k.toLowerCase(), k]));

/** One spelling per key combination, so two shortcuts are the same exactly when their text is. */
export function normalizeShortcut(text: string, os: OS): string | null {
  const parts = text.split('+');
  let key = parts.pop()!.trim();
  if (key === '' && text.endsWith('+')) {
    key = '=';
    parts.pop();
    parts.push('Shift');
  }
  const mods = new Set(parts.map((p) => p.trim().toLowerCase()).filter(Boolean));
  if (mods.has('ctrl') && os !== 'mac') {
    mods.delete('ctrl');
    mods.add('mod');
  }
  if ([...mods].some((m) => !['mod', 'ctrl', 'alt', 'shift'].includes(m))) return null;
  if (key === '?') {
    key = '/';
    mods.add('shift');
  }
  if (key.toLowerCase() === 'backspace') key = 'Delete';
  const k = /^[a-z0-9]$/i.test(key) ? key.toUpperCase() : NAMED.get(key.toLowerCase());
  if (!k) return null;
  return [mods.has('ctrl') && 'Ctrl', mods.has('mod') && 'Mod', mods.has('alt') && 'Alt', mods.has('shift') && 'Shift', k].filter(Boolean).join('+');
}

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** The key combination just pressed, or null while only modifiers are down. */
export function shortcutFromEvent(e: KeyLike, os: OS): string | null {
  if (['Control', 'Alt', 'AltGraph', 'Meta', 'Shift', 'CapsLock', 'Dead'].includes(e.key) && !/^Key[A-Z]$/.test(e.code)) return null;
  let key: string | undefined;
  // letters follow the keyboard layout; digits and punctuation go by position
  if (/^[a-z]$/i.test(e.key)) key = e.key.toUpperCase();
  else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^(Digit|Numpad)[0-9]$/.test(e.code)) key = e.code.slice(-1);
  else if (/^F\d+$/.test(e.key)) key = e.key;
  else key = CODES[e.code];
  if (!key) return null;
  const mods: string[] = [];
  if (os === 'mac') {
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.metaKey) mods.push('Mod');
  } else {
    if (e.metaKey) return null; // the Windows key belongs to the system
    if (e.ctrlKey) mods.push('Mod');
  }
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return normalizeShortcut([...mods, key].join('+'), os);
}

/** Why a combination can't be assigned, or null if it can. Expects a normalized shortcut. */
export function reservedReason(shortcut: string, os: OS): string | null {
  const parts = shortcut.split('+');
  const key = parts.pop()!;
  const mods = new Set(parts);
  const command = mods.has('Mod') || mods.has('Ctrl') || mods.has('Alt');
  if (key === 'Escape') return 'Escape always cancels';
  if (!command && (key === 'Enter' || key === 'Tab')) return `${key} is used to confirm and to move between fields`;
  if (!command && key.startsWith('Arrow')) return 'The arrow keys lock an axis while drawing';
  // the measurements box takes these: digits, x (copies), and shifted keys that type " < and *
  if (!command && !mods.has('Shift') && /^[0-9X.,\-/']$/.test(key)) return 'That key types into the measurements box';
  if (!command && mods.has('Shift') && /^[8,']$/.test(key)) return 'That key types into the measurements box';
  if (key === 'ContextMenu' || shortcut === 'Shift+F10') return 'That opens the right-click menu';
  const system = os === 'mac' ? ['Mod+Q', 'Mod+W', 'Mod+T', 'Mod+H', 'Mod+Alt+H', 'Mod+M', 'Mod+Space', 'Mod+Tab', 'Ctrl+Mod+F'] : ['Mod+W', 'Mod+T', 'Mod+Shift+T', 'Mod+Shift+W', 'Alt+F4', 'Alt+Tab', 'Alt+Space', 'Mod+Alt+Delete'];
  if (system.includes(shortcut)) return 'The system or browser uses those keys';
  return null;
}

/**
 * Give each action its shortcut. Fixed system keys come first, then the user's own choices, then
 * the defaults in order. Whoever comes later finds the keys taken and goes without.
 */
export function resolveShortcuts(items: ShortcutItem[], overrides: ShortcutOverrides, os: OS): Map<string, ResolvedShortcut> {
  const out = new Map<string, ResolvedShortcut>();
  const taken = new Map<string, string>();
  const chosen = (i: ShortcutItem) => !isFixed(i.id) && Object.prototype.hasOwnProperty.call(overrides, i.id);
  const claim = (i: ShortcutItem, text: string | null | undefined) => {
    if (!text) return void out.set(i.id, {});
    // an add-on may use a key name we don't know; compare it as written
    const n = normalizeShortcut(text, os) ?? text;
    const other = taken.get(n);
    if (other) return void out.set(i.id, { conflict: { shortcut: text, with: other } });
    taken.set(n, i.id);
    out.set(i.id, { shortcut: text });
  };
  for (const i of items) if (isFixed(i.id)) claim(i, i.default);
  for (const i of items) if (chosen(i)) claim(i, overrides[i.id]);
  for (const i of items) if (!isFixed(i.id) && !chosen(i)) claim(i, i.default);
  return out;
}

const VERSION = 1;

type Stored = { version: number; [os: string]: unknown };

/** Read one system's changes. Anything malformed or unusable is ignored, never thrown. */
export function parseOverrides(raw: string | null, os: OS): ShortcutOverrides {
  const out: ShortcutOverrides = {};
  try {
    const mine = (JSON.parse(raw ?? '{}') as Stored)?.[os];
    if (!mine || typeof mine !== 'object') return out;
    for (const [id, v] of Object.entries(mine)) {
      if (!/^(tool|command):./.test(id) || isFixed(id)) continue;
      if (v === null) out[id] = null;
      else if (typeof v === 'string') {
        const n = normalizeShortcut(v, os);
        if (n && !reservedReason(n, os)) out[id] = n;
      }
    }
  } catch {
    /* damaged: use the defaults */
  }
  return out;
}

/** Write one system's changes, keeping what other systems saved. */
export function serializeOverrides(raw: string | null, os: OS, overrides: ShortcutOverrides): string {
  let all: Stored = { version: VERSION };
  try {
    const old = JSON.parse(raw ?? '{}');
    if (old && typeof old === 'object' && !Array.isArray(old)) all = { ...old, version: VERSION };
  } catch {
    /* start again */
  }
  all[os] = overrides;
  return JSON.stringify(all);
}

/** Ready-made sets of keys, as changes to the built-in ones. */
export const PRESETS: { id: string; name: string; about: string; keys: ShortcutOverrides }[] = [
  { id: 'standard', name: 'Standard', about: 'The built-in keys.', keys: {} },
  {
    id: 'left',
    name: 'Left side (mouse in right hand)',
    about: 'Moves Line, Push/Pull, Move, Orbit and Pan to the left side of the keyboard.',
    keys: { 'tool:line': 'D', 'tool:pushpull': 'V', 'tool:move': 'W', 'tool:orbit': 'Shift+Q', 'tool:pan': 'Shift+W' },
  },
  {
    id: 'right',
    name: 'Right side (mouse in left hand)',
    about: 'Moves the tools on the left side of the keyboard to the right side.',
    keys: {
      'tool:eraser': 'K', 'tool:rect': 'U', 'tool:circle': 'I', 'tool:arc': 'J', 'tool:offset': 'N', 'tool:scale': 'Y',
      'tool:rotate': 'Shift+O', 'tool:tape': 'Shift+M', 'tool:paint': 'Shift+P', 'tool:zoom': 'Shift+H', 'command:edit.component': 'Shift+K',
    },
  },
];

const FILE_FORMAT = 'workbench3d-shortcuts';

/** What reading a shortcut file or preset came to: the changes that can be used, and what can't, in words. */
export interface ShortcutPlan {
  overrides: ShortcutOverrides;
  problems: string[];
}

/** Check a set of changes against the actions there are. Unusable ones are dropped and explained; none are applied. */
export function planOverrides(raw: Record<string, unknown>, items: ShortcutItem[], os: OS): ShortcutPlan {
  const out: ShortcutPlan = { overrides: {}, problems: [] };
  const byId = new Map(items.map((i) => [i.id, i]));
  const name = (id: string) => byId.get(id)?.name ?? id;
  for (const [id, v] of Object.entries(raw)) {
    if (!byId.has(id)) out.problems.push(`${id}: no such action here (an add-on may be missing).`);
    else if (isFixed(id)) out.problems.push(`${name(id)}: a system shortcut, which stays as it is.`);
    else if (v === null) out.overrides[id] = null;
    else {
      const n = typeof v === 'string' ? normalizeShortcut(v, os) : null;
      const reason = n ? reservedReason(n, os) : 'those keys can’t be used';
      if (!n || reason) out.problems.push(`${name(id)} (${String(v).slice(0, 40)}): ${reason}.`);
      else out.overrides[id] = n;
    }
  }
  const resolved = resolveShortcuts(items, out.overrides, os);
  for (const [id, r] of resolved) if (r.conflict) {
    out.problems.push(`${name(id)} has no shortcut: ${r.conflict.shortcut} goes to ${name(r.conflict.with)}.`);
    // the loser of a clash inside the file goes without, rather than waiting to take the keys later
    if (out.overrides[id]) out.overrides[id] = null;
  }
  return out;
}

/** Read an exported shortcut file. Throws, in words, if it isn't one. */
export function readShortcutFile(text: string): Record<string, unknown> {
  let j: { format?: unknown; version?: unknown; shortcuts?: unknown };
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('That isn’t a shortcut file.');
  }
  if (j?.format !== FILE_FORMAT || !j.shortcuts || typeof j.shortcuts !== 'object' || Array.isArray(j.shortcuts)) throw new Error('That isn’t a shortcut file.');
  if (j.version !== 1) throw new Error('That shortcut file is from a newer version of Workbench3D.');
  return j.shortcuts as Record<string, unknown>;
}

export function writeShortcutFile(overrides: ShortcutOverrides): string {
  return JSON.stringify({ format: FILE_FORMAT, version: 1, shortcuts: overrides }, null, 2) + '\n';
}

interface Owner {
  shortcut?: string;
}

interface Store {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export const SHORTCUTS_KEY = 'workbench3d.shortcuts';

/**
 * Keeps `shortcut` on every tool and command in step with the user's choices, so menus, tooltips
 * and key handling all read the one property.
 */
export class Shortcuts {
  private defaults = new WeakMap<Owner, { shortcut?: string }>();
  private overrides: ShortcutOverrides;
  private resolved = new Map<string, ResolvedShortcut>();
  /** True while the editor is waiting for a key press; menus ignore theirs meanwhile. */
  recording = false;

  constructor(
    private source: { tools: Map<string, { name: string } & Owner>; commands: Map<string, { label: string } & Owner> },
    private os: OS,
    private store: Store,
    private changed: () => void,
  ) {
    this.overrides = parseOverrides(store.get(SHORTCUTS_KEY), os);
  }

  /** Every action, commands first: that is the order keys are looked up in. */
  items(): (ShortcutItem & { owner: Owner })[] {
    const out: (ShortcutItem & { owner: Owner })[] = [];
    const add = (id: string, name: string, owner: Owner) => {
      let d = this.defaults.get(owner);
      if (!d) this.defaults.set(owner, (d = { shortcut: owner.shortcut || undefined }));
      out.push({ id, name, default: d.shortcut, owner });
    };
    for (const [id, c] of this.source.commands) if (!('submenu' in c && c.submenu)) add(`command:${id}`, c.label.replace('…', ''), c);
    for (const [id, t] of this.source.tools) add(`tool:${id}`, t.name, t);
    return out;
  }

  /** Work out who has which keys. Called whenever a tool or command is added. */
  apply(): void {
    const items = this.items();
    this.resolved = resolveShortcuts(items, this.overrides, this.os);
    for (const i of items) {
      const s = this.resolved.get(i.id)!.shortcut;
      if ((i.owner.shortcut || undefined) !== s) i.owner.shortcut = s;
    }
  }

  get(id: string): ResolvedShortcut {
    return this.resolved.get(id) ?? {};
  }

  isCustom(id: string): boolean {
    return id in this.overrides;
  }

  get customized(): boolean {
    return Object.keys(this.overrides).length > 0;
  }

  /** The action that has these keys now. */
  ownerOf(shortcut: string): ShortcutItem | undefined {
    const n = normalizeShortcut(shortcut, this.os);
    return this.items().find((i) => {
      const s = this.get(i.id).shortcut;
      return !!s && normalizeShortcut(s, this.os) === n;
    });
  }

  /**
   * Assign keys to an action, or null for none. If another action has them, nothing changes and
   * that action is returned, unless `replace` is set, which takes them away from it.
   */
  set(id: string, shortcut: string | null, replace = false): { ok: true } | { ok: false; reason: string; usedBy?: ShortcutItem } {
    if (isFixed(id)) return { ok: false, reason: 'This is a system shortcut' };
    let n: string | null = null;
    if (shortcut) {
      n = normalizeShortcut(shortcut, this.os);
      if (!n) return { ok: false, reason: 'Those keys can’t be used' };
      const reserved = reservedReason(n, this.os);
      if (reserved) return { ok: false, reason: reserved };
      const other = this.ownerOf(n);
      if (other && other.id !== id) {
        if (isFixed(other.id)) return { ok: false, reason: `${other.name} is a system shortcut` };
        if (!replace) return { ok: false, reason: `Already used by ${other.name}`, usedBy: other };
        this.assign(other.id, null);
      }
    }
    this.assign(id, n);
    this.commit();
    return { ok: true };
  }

  /** Back to the built-in keys. If someone chose them for another action, that is reported like `set`. */
  reset(id: string, replace = false): ReturnType<Shortcuts['set']> {
    const d = this.items().find((i) => i.id === id)?.default;
    const other = d ? this.ownerOf(d) : undefined;
    if (other && other.id !== id) {
      if (!replace) return { ok: false, reason: `Already used by ${other.name}`, usedBy: other };
      this.assign(other.id, null);
    }
    delete this.overrides[id];
    this.commit();
    return { ok: true };
  }

  /** The changes in force, for exporting or putting back. */
  current(): ShortcutOverrides {
    return { ...this.overrides };
  }

  /** Check a file's or preset's keys without using them. */
  plan(raw: Record<string, unknown>): ShortcutPlan {
    return planOverrides(raw, this.items(), this.os);
  }

  /** Swap every change for these (from `plan` or `current`). */
  replaceAll(overrides: ShortcutOverrides): void {
    this.overrides = {};
    for (const [id, n] of Object.entries(overrides)) this.assign(id, n);
    this.commit();
  }

  /** The preset in force, or undefined when the keys are the user's own. */
  preset(): string | undefined {
    const now = JSON.stringify(Object.entries(this.overrides).sort());
    return PRESETS.find((p) => JSON.stringify(Object.entries(p.keys).sort()) === now)?.id;
  }

  resetAll(): void {
    this.overrides = {};
    this.commit();
  }

  /** Another window changed them. */
  reload(): void {
    this.overrides = parseOverrides(this.store.get(SHORTCUTS_KEY), this.os);
    this.apply();
    this.changed();
  }

  /** Only differences from the defaults are kept. */
  private assign(id: string, n: string | null): void {
    const d = this.items().find((i) => i.id === id)?.default;
    const dn = d ? normalizeShortcut(d, this.os) : null;
    if (n === dn) delete this.overrides[id];
    else this.overrides[id] = n;
  }

  private commit(): void {
    this.store.set(SHORTCUTS_KEY, serializeOverrides(this.store.get(SHORTCUTS_KEY), this.os, this.overrides));
    this.apply();
    this.changed();
  }
}
