/**
 * Unsaved-work rules shared by the browser and the desktop shell: the Save / Don't Save /
 * Cancel decision, and the autosave that survives a crash or a closed tab.
 * No DOM or Tauri here, so every path can be tested in Node.
 */

export interface KeyValueStore {
  get(key: string): string | null;
  /** False when nothing was stored (quota, private mode). */
  set(key: string, value: string): boolean;
  remove(key: string): void;
}

export const AUTOSAVE_KEY = 'workbench3d.autosave';
/** An autosave this version could not open. Kept until the user has saved a copy. */
export const UNREADABLE_KEY = 'workbench3d.autosave.unreadable';

export type UnsavedAnswer = 'save' | 'discard' | 'cancel';

export interface UnsavedGuard {
  isDirty(): boolean;
  ask(): Promise<UnsavedAnswer>;
  /** Save the model; resolving without clearing the dirty state means it was cancelled. */
  save(): Promise<unknown>;
  onError(error: unknown): void;
}

/**
 * A function that says whether it is safe to replace or close the model. A failed or
 * cancelled save is never safe. Calls made while a question is open share its answer
 * (closing the window and quitting can both ask at once).
 */
export function createUnsavedGuard(g: UnsavedGuard): () => Promise<boolean> {
  let open: Promise<boolean> | null = null;
  const decide = async (): Promise<boolean> => {
    if (!g.isDirty()) return true;
    try {
      const answer = await g.ask();
      if (answer === 'discard') return true;
      if (answer !== 'save') return false;
      await g.save();
      return !g.isDirty();
    } catch (e) {
      g.onError(e);
      return false;
    }
  };
  return () => (open ??= decide().finally(() => (open = null)));
}

export function writeAutosave(store: KeyValueStore, name: string, doc: unknown): boolean {
  return store.set(AUTOSAVE_KEY, JSON.stringify({ name, doc }));
}

export type RecoveredWork =
  | { status: 'none' }
  | { status: 'restored'; name: string }
  | { status: 'unreadable'; reason: string };

/**
 * Load the autosave through `load`, which must throw without touching the open model when it
 * can't read it. An unreadable autosave is set aside, so later autosaves can't overwrite it.
 * Reading changes nothing else: doing it twice restores the same model.
 */
export function recoverAutosave(store: KeyValueStore, load: (text: string) => void): RecoveredWork {
  const raw = store.get(AUTOSAVE_KEY);
  if (!raw) return { status: 'none' };
  try {
    const saved = JSON.parse(raw) as { name?: unknown; doc?: { root?: { mesh?: { faces?: unknown[]; lines?: unknown[] }; children?: unknown[] } } } | null;
    const root = saved?.doc?.root;
    if (root && !root.mesh?.faces?.length && !root.mesh?.lines?.length && !root.children?.length) return { status: 'none' };
    load(JSON.stringify(saved?.doc ?? null));
    return { status: 'restored', name: typeof saved?.name === 'string' && saved.name ? saved.name : 'Untitled' };
  } catch (e) {
    setAside(store, raw);
    return { status: 'unreadable', reason: (e as Error).message };
  }
}

function setAside(store: KeyValueStore, raw: string): void {
  if (store.get(UNREADABLE_KEY) !== null) return; // never replace older work still waiting to be saved
  if (store.set(UNREADABLE_KEY, raw)) {
    store.remove(AUTOSAVE_KEY);
    return;
  }
  // not enough room for two copies: move it, and put it back if even that fails
  store.remove(AUTOSAVE_KEY);
  if (!store.set(UNREADABLE_KEY, raw)) store.set(AUTOSAVE_KEY, raw);
}

/** The work set aside earlier, as the text of a file the user can keep. */
export function unreadableWork(store: KeyValueStore): { name: string; text: string } | null {
  const raw = store.get(UNREADABLE_KEY);
  if (raw === null) return null;
  try {
    const saved = JSON.parse(raw) as { name?: unknown; doc?: unknown };
    if (saved?.doc) {
      const name = typeof saved.name === 'string' && saved.name ? saved.name.replace(/\.wb3d$/i, '') : 'Untitled';
      return { name: `${name} (recovered).wb3d`, text: JSON.stringify(saved.doc) };
    }
  } catch {
    /* damaged: hand back exactly what was stored */
  }
  return { name: 'recovered-workbench3d-data.txt', text: raw };
}
