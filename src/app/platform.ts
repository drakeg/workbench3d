/**
 * File access that works in the browser and in the desktop app (Tauri).
 * In the browser it uses the File System Access API where available (Chrome, Edge),
 * and falls back to download / file input elsewhere (Safari, Firefox).
 */

import { contentId } from '../core/materials';

export interface FileFilter {
  name: string;
  extensions: string[];
}

export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** An open file we can save back to without asking again. */
export interface FileTarget {
  name: string;
  path?: string; // desktop
  handle?: FileSystemFileHandleLike; // browser
  /** The file's content when it was opened or last saved here, to notice changes made by something else. */
  seen?: string;
}

interface FileSystemFileHandleLike {
  name: string;
  createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
  getFile(): Promise<File>;
}

type PickerWindow = Window & {
  showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandleLike>;
  showOpenFilePicker?: (o: unknown) => Promise<FileSystemFileHandleLike[]>;
};

function pickerTypes(filters: FileFilter[]) {
  return filters.map((f) => ({
    description: f.name,
    accept: { 'application/octet-stream': f.extensions.map((e) => `.${e}`) },
  }));
}

/** The file's text now, or null if it can't be read (deleted, moved, no permission): then there is nothing to protect. */
async function currentText(t: FileTarget): Promise<string | null> {
  try {
    if (t.path) return await (await import('@tauri-apps/plugin-fs')).readTextFile(t.path);
    if (t.handle) return await (await t.handle.getFile()).text();
  } catch {
    /* fall through */
  }
  return null;
}

/** Whether something else (another window, a sync service, the command line) wrote the file since we last saw it. */
export async function changedOnDisk(t: FileTarget): Promise<boolean> {
  if (t.seen === undefined) return false;
  const text = await currentText(t);
  return text !== null && contentId(text) !== t.seen;
}

/** `path` ending in one of the filters' extensions; the first is added when it has none of them. */
export function withExtension(path: string, filters: FileFilter[]): string {
  const extensions = filters.flatMap((f) => f.extensions);
  const name = (path.split(/[\\/]/).pop() ?? '').toLowerCase();
  return !extensions.length || extensions.some((e) => name.endsWith(`.${e.toLowerCase()}`)) ? path : `${path}.${extensions[0]}`;
}

/**
 * Ask where to save. Linux dialogs return the name as typed, and a model saved without .wb3d is
 * then hidden by the Open dialog, so the extension is added. The dialog only asked about replacing
 * the name as typed: if the full name is taken, it is shown again to ask about that one.
 */
export async function askSavePath(ask: (suggested: string) => Promise<string | null>, exists: (path: string) => Promise<boolean>, suggested: string, filters: FileFilter[]): Promise<string | null> {
  for (let name = suggested; ;) {
    const typed = await ask(name);
    if (!typed) return null;
    const full = withExtension(typed, filters);
    if (full === typed || !(await exists(full))) return full;
    name = full;
  }
}

export async function saveFile(
  suggestedName: string,
  data: string | ArrayBuffer,
  filters: FileFilter[],
  target?: FileTarget | null,
): Promise<FileTarget | null> {
  if (isDesktop) {
    const fs = await import('@tauri-apps/plugin-fs');
    let path = target?.path;
    if (!path) {
      const dialog = await import('@tauri-apps/plugin-dialog');
      let typed = '';
      const ask = async (defaultPath: string) => {
        const chosen = await dialog.save({ defaultPath, filters });
        typed = chosen ?? '';
        return chosen;
      };
      const exists = (p: string) => fs.readFile(p).then(() => true, () => false);
      path = (await askSavePath(ask, exists, suggestedName, filters)) ?? undefined;
      if (!path) return null;
      if (path !== typed) {
        // outside the home folder only the exact name picked may be written: keep that one then
        const write = (p: string) => (typeof data === 'string' ? fs.writeTextFile(p, data) : fs.writeFile(p, new Uint8Array(data)));
        await write(path).catch(() => { path = typed; });
      }
    }
    if (typeof data === 'string') await fs.writeTextFile(path, data);
    else await fs.writeFile(path, new Uint8Array(data));
    return { name: path.split(/[\\/]/).pop() ?? suggestedName, path, ...(typeof data === 'string' ? { seen: contentId(data) } : {}) };
  }
  const w = window as PickerWindow;
  if (target?.handle || w.showSaveFilePicker) {
    let handle = target?.handle;
    try {
      handle ??= await w.showSaveFilePicker!({ suggestedName, types: pickerTypes(filters) });
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return null;
      // no picker here (e.g. inside a sandboxed iframe): fall through to download
    }
    if (handle) {
      // A failed write is an error, not a reason to download a copy and call the file saved.
      // The browser only replaces the file on close, so the old contents survive a failure.
      const writable = await handle.createWritable();
      try {
        await writable.write(data);
        await writable.close();
      } catch (e) {
        await writable.abort?.().catch(() => {});
        throw e;
      }
      return { name: handle.name, handle, ...(typeof data === 'string' ? { seen: contentId(data) } : {}) };
    }
  }
  const blob = new Blob([data], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { name: suggestedName };
}

export async function openFile(filters: FileFilter[]): Promise<{ target: FileTarget; text: string } | null> {
  if (isDesktop) {
    const dialog = await import('@tauri-apps/plugin-dialog');
    const fs = await import('@tauri-apps/plugin-fs');
    const path = await dialog.open({ multiple: false, directory: false, filters });
    if (!path || Array.isArray(path)) return null;
    const text = await fs.readTextFile(path);
    return { target: { name: path.split(/[\\/]/).pop() ?? 'model', path }, text };
  }
  const w = window as PickerWindow;
  if (w.showOpenFilePicker) {
    try {
      const [handle] = await w.showOpenFilePicker({ types: pickerTypes(filters), multiple: false });
      const file = await handle.getFile();
      return { target: { name: handle.name, handle }, text: await file.text() };
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return null;
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(',');
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      resolve({ target: { name: file.name }, text: await file.text() });
    };
    input.click();
  });
}

/** Let the user pick a file and read it as bytes (for imports such as SketchUp .skp). */
export async function openBinaryFile(filters: FileFilter[]): Promise<{ name: string; bytes: ArrayBuffer } | null> {
  if (isDesktop) {
    const dialog = await import('@tauri-apps/plugin-dialog');
    const fs = await import('@tauri-apps/plugin-fs');
    const path = await dialog.open({ multiple: false, directory: false, filters });
    if (!path || Array.isArray(path)) return null;
    const data = await fs.readFile(path);
    return { name: path.split(/[\\/]/).pop() ?? 'model', bytes: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer };
  }
  const w = window as PickerWindow;
  if (w.showOpenFilePicker) {
    try {
      const [handle] = await w.showOpenFilePicker({ types: pickerTypes(filters), multiple: false });
      const file = await handle.getFile();
      return { name: file.name, bytes: await file.arrayBuffer() };
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return null;
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(',');
    input.onchange = async () => {
      const file = input.files?.[0];
      resolve(file ? { name: file.name, bytes: await file.arrayBuffer() } : null);
    };
    input.click();
  });
}

/** localStorage that never throws (it can be unavailable in some embeds and private modes). */
export const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  /** False when it could not be stored (quota, private mode). */
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};
