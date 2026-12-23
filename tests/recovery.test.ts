import { describe, expect, it, vi } from 'vitest';
import {
  AUTOSAVE_KEY, UNREADABLE_KEY, createUnsavedGuard, recoverAutosave, unreadableWork, writeAutosave, type KeyValueStore, type UnsavedAnswer,
} from '../src/app/recovery';
import { WorkbenchDocument } from '../src/core/document';

function memory(limit = Infinity): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      const used = [...data].reduce((n, [key, x]) => n + (key === k ? 0 : x.length), 0);
      if (used + v.length > limit) return false;
      data.set(k, v);
      return true;
    },
    remove: (k) => void data.delete(k),
  };
}

function model() {
  const doc = new WorkbenchDocument();
  doc.transact('Add', () => doc.root.add(doc.newGroup('Shelf')));
  return doc;
}

describe('WB-017 close and recovery', () => {
  const guard = (answer: UnsavedAnswer, save: () => Promise<void>, state = { dirty: true }) => {
    const onError = vi.fn();
    const ask = vi.fn(async () => answer);
    return { ok: createUnsavedGuard({ isDirty: () => state.dirty, ask, save, onError }), onError, ask };
  };

  it('continues only after a completed save or an explicit discard', async () => {
    const state = { dirty: true };
    expect(await guard('save', async () => void (state.dirty = false), state).ok()).toBe(true);
    expect(await guard('discard', async () => {}).ok()).toBe(true);
    expect(await guard('cancel', async () => {}).ok()).toBe(false);
    expect(await guard('save', async () => {}).ok()).toBe(false); // the save dialog was cancelled
    const failed = guard('save', async () => { throw new Error('disk full'); });
    expect(await failed.ok()).toBe(false);
    expect(failed.onError).toHaveBeenCalledOnce();
  });

  it('asks once when closing and quitting overlap, and again afterwards', async () => {
    const g = guard('cancel', async () => {});
    expect(await Promise.all([g.ok(), g.ok()])).toEqual([false, false]);
    expect(g.ask).toHaveBeenCalledTimes(1);
    await g.ok();
    expect(g.ask).toHaveBeenCalledTimes(2);
  });

  it('restores the same model however often it is read', () => {
    const store = memory();
    const doc = model();
    writeAutosave(store, 'Bench.wb3d', doc.toJSON());
    for (let i = 0; i < 2; i++) {
      const next = new WorkbenchDocument();
      expect(recoverAutosave(store, (t) => next.load(t))).toEqual({ status: 'restored', name: 'Bench.wb3d' });
      expect(next.toJSON()).toEqual(doc.toJSON());
    }
  });

  it('sets aside work from a newer version instead of letting the next autosave replace it', () => {
    const store = memory();
    const future = { ...model().toJSON(), joinery: [] };
    writeAutosave(store, 'Future.wb3d', future);
    const open = new WorkbenchDocument();
    const before = open.serialize();
    expect(recoverAutosave(store, (t) => open.load(t)).status).toBe('unreadable');
    expect(open.serialize()).toBe(before);
    writeAutosave(store, 'Other', model().toJSON());
    const work = unreadableWork(store)!;
    expect(work.name).toBe('Future (recovered).wb3d');
    expect(JSON.parse(work.text)).toEqual(future);
  });

  it('keeps damaged text exactly, even when storage has no room for two copies', () => {
    const raw = '{"name":"x","doc":{"root":';
    const store = memory(raw.length + 5);
    store.set(AUTOSAVE_KEY, raw);
    expect(recoverAutosave(store, () => {}).status).toBe('unreadable');
    expect(store.data.get(UNREADABLE_KEY)).toBe(raw);
    expect(unreadableWork(store)!.text).toBe(raw);
  });

  it('does not restore an empty model, and reports a full store', () => {
    const store = memory();
    writeAutosave(store, 'Untitled', new WorkbenchDocument().toJSON());
    expect(recoverAutosave(store, () => { throw new Error('not called'); })).toEqual({ status: 'none' });
    expect(writeAutosave(memory(3), 'a', {})).toBe(false);
  });

  it('counts undo and redo after a save as unsaved changes', () => {
    const doc = model();
    doc.dirty = false;
    const saved = doc.revision;
    doc.undo();
    expect(doc.dirty).toBe(true);
    expect(doc.revision).toBeGreaterThan(saved);
    doc.dirty = false;
    doc.redo();
    expect(doc.dirty).toBe(true);
  });
});
