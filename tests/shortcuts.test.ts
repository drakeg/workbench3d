import { describe, expect, it } from 'vitest';
import { normalizeShortcut, parseOverrides, reservedReason, resolveShortcuts, serializeOverrides, shortcutFromEvent, Shortcuts, SHORTCUTS_KEY } from '../src/app/shortcuts';

const memory = (start: Record<string, string> = {}) => {
  const data = { ...start };
  return { data, get: (k: string) => data[k] ?? null, set: (k: string, v: string) => void (data[k] = v) };
};
const source = () => ({
  commands: new Map([
    ['file.save', { label: 'Save', shortcut: 'Mod+S' as string | undefined }],
    ['edit.copy', { label: 'Copy', shortcut: 'Mod+C' as string | undefined }],
    ['file.import', { label: 'Import…', shortcut: undefined as string | undefined }],
  ]),
  tools: new Map([
    ['line', { name: 'Line', shortcut: 'L' as string | undefined }],
    ['pushpull', { name: 'Push/Pull', shortcut: 'P' as string | undefined }],
  ]),
});
const start = (os: 'mac' | 'windows' = 'windows', store = memory(), src = source()) => {
  const s = new Shortcuts(src, os, store, () => {});
  s.apply();
  return { s, src, store };
};
const ev = (key: string, code: string, m: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...m });

describe('shortcut spelling', () => {
  it('has one spelling per combination', () => {
    expect(normalizeShortcut('shift+mod+z', 'mac')).toBe('Mod+Shift+Z');
    expect(normalizeShortcut('Ctrl+S', 'windows')).toBe('Mod+S');
    expect(normalizeShortcut('Ctrl+S', 'mac')).toBe('Ctrl+S');
    expect(normalizeShortcut('Shift+?', 'mac')).toBe('Shift+/');
    expect(normalizeShortcut('Backspace', 'mac')).toBe('Delete');
    expect(normalizeShortcut('Hyper+K', 'mac')).toBeNull();
    expect(normalizeShortcut('Banana', 'mac')).toBeNull();
  });
  it('reads key presses, following the layout for letters', () => {
    expect(shortcutFromEvent(ev('a', 'KeyQ'), 'windows')).toBe('A'); // AZERTY
    expect(shortcutFromEvent(ev('å', 'KeyA', { altKey: true }), 'mac')).toBe('Alt+A');
    expect(shortcutFromEvent(ev('!', 'Digit1', { ctrlKey: true, shiftKey: true }), 'windows')).toBe('Mod+Shift+1');
    expect(shortcutFromEvent(ev('Shift', 'ShiftLeft', { shiftKey: true }), 'mac')).toBeNull();
    expect(shortcutFromEvent(ev('k', 'KeyK', { metaKey: true }), 'windows')).toBeNull();
  });
  it('protects keys the app and the system need', () => {
    for (const k of ['Escape', 'Enter', 'ArrowUp', '3', 'X', '/', 'Shift+8', 'Mod+W', 'Shift+F10']) expect(reservedReason(k, 'windows'), k).toBeTruthy();
    for (const k of ['K', 'Shift+3', 'Mod+3', 'F6', 'Alt+K', 'Shift+X']) expect(reservedReason(k, 'windows'), k).toBeNull();
    expect(reservedReason('Mod+H', 'mac')).toBeTruthy();
    expect(reservedReason('Mod+H', 'windows')).toBeNull();
  });
});

describe('collisions', () => {
  it('never leaves two actions on the same keys', () => {
    const r = resolveShortcuts([{ id: 'command:a', name: 'A', default: 'Mod+K' }, { id: 'tool:b', name: 'B', default: 'mod+k' }, { id: 'tool:c', name: 'C', default: 'C' }], { 'tool:c': 'Mod+K' }, 'mac');
    expect(r.get('tool:c')).toEqual({ shortcut: 'Mod+K' });
    expect(r.get('command:a')).toEqual({ conflict: { shortcut: 'Mod+K', with: 'tool:c' } });
    expect(r.get('tool:b')!.shortcut).toBeUndefined();
  });
  it('refuses taken keys, names the owner, and moves them only when told to', () => {
    const { s, src } = start();
    const r = s.set('tool:line', 'P');
    expect(r).toMatchObject({ ok: false, usedBy: { id: 'tool:pushpull', name: 'Push/Pull' } });
    expect(src.tools.get('line')!.shortcut).toBe('L');
    expect(s.set('tool:line', 'P', true)).toEqual({ ok: true });
    expect(src.tools.get('line')!.shortcut).toBe('P');
    expect(src.tools.get('pushpull')!.shortcut).toBeUndefined();
    // resetting the loser meets the same check
    expect(s.reset('tool:pushpull')).toMatchObject({ ok: false, usedBy: { id: 'tool:line' } });
    s.resetAll();
    expect([src.tools.get('line')!.shortcut, src.tools.get('pushpull')!.shortcut]).toEqual(['L', 'P']);
  });
  it('keeps system shortcuts where they are', () => {
    const { s } = start();
    expect(s.set('command:edit.copy', 'K').ok).toBe(false);
    expect(s.set('tool:line', 'Mod+C', true).ok).toBe(false);
  });
  it('gives way to the user when an add-on arrives with the same keys', () => {
    const { s, src } = start();
    s.set('tool:line', 'K');
    src.tools.set('post', { name: 'Place Post', shortcut: 'K' });
    s.apply();
    expect(src.tools.get('post')!.shortcut).toBeUndefined();
    expect(s.get('tool:post').conflict).toEqual({ shortcut: 'K', with: 'tool:line' });
    s.resetAll();
    expect(src.tools.get('post')!.shortcut).toBe('K');
  });
});

describe('saving shortcuts', () => {
  it('survives a restart, separately per system', () => {
    const store = memory();
    start('mac', store).s.set('command:file.import', 'Mod+I');
    start('windows', store).s.set('tool:line', null);
    const mac = start('mac', store).src;
    const win = start('windows', store).src;
    expect([mac.commands.get('file.import')!.shortcut, mac.tools.get('line')!.shortcut]).toEqual(['Mod+I', 'L']);
    expect([win.commands.get('file.import')!.shortcut, win.tools.get('line')!.shortcut]).toEqual([undefined, undefined]);
  });
  it('stores only differences and keeps choices for add-ons that are not loaded', () => {
    const store = memory({ [SHORTCUTS_KEY]: serializeOverrides(null, 'mac', { 'tool:gone': 'J' }) });
    const { s } = start('mac', store);
    s.set('tool:line', 'K');
    s.set('tool:line', 'L');
    expect(parseOverrides(store.data[SHORTCUTS_KEY], 'mac')).toEqual({ 'tool:gone': 'J' });
  });
  it('ignores damaged or unsafe data', () => {
    expect(parseOverrides('{nope', 'mac')).toEqual({});
    expect(parseOverrides('null', 'mac')).toEqual({});
    expect(parseOverrides(JSON.stringify({ mac: { 'tool:line': 7, 'tool:a': 'Escape', 'tool:b': 'Mod+B', 'command:edit.copy': 'K', junk: 'J' } }), 'mac')).toEqual({ 'tool:b': 'Mod+B' });
  });
});
