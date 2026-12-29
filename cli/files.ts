/**
 * File access for the command line and MCP server (WB-025). Everything goes through one folder:
 *  - only .wb3d files inside it, never through a symbolic link;
 *  - nothing is written unless writing was turned on when the program started;
 *  - a file is replaced only if it is still the exact version the caller read, and a new file
 *    never replaces an existing one;
 *  - writes go to a temporary file first, so a failure leaves the old file whole.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

export type Refusal = 'outside-root' | 'not-a-model' | 'read-only' | 'conflict' | 'exists' | 'missing' | 'busy' | 'too-big' | 'invalid';

/** A request that was refused; nothing was changed. */
export class RefusedError extends Error {
  constructor(readonly code: Refusal, message: string) {
    super(message);
  }
}

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_LISTED = 500;

export const revisionOf = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

export class ModelFolder {
  private constructor(readonly root: string, readonly canWrite: boolean) {}

  static async open(path: string, canWrite = false): Promise<ModelFolder> {
    const root = await realpath(resolve(path)).catch(() => {
      throw new RefusedError('missing', `The folder ${path} doesn't exist.`);
    });
    if (!(await lstat(root)).isDirectory()) throw new RefusedError('invalid', `${path} is not a folder.`);
    if (root === parse(root).root) throw new RefusedError('outside-root', 'Choose a folder for your models, not the whole disk.');
    return new ModelFolder(root, canWrite);
  }

  /** The real path of a model in the folder. Refuses anything that leads, or could lead, outside. */
  private async locate(name: string): Promise<string> {
    if (typeof name !== 'string' || !name.trim() || name.includes('\0')) throw new RefusedError('invalid', 'Give a file name.');
    const full = resolve(this.root, name);
    const rel = relative(this.root, full);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new RefusedError('outside-root', `${name} is outside the folder this was started with.`);
    if (rel.includes(':')) throw new RefusedError('invalid', 'File names can’t contain a colon.');
    if (!/[^\\/]\.wb3d$/i.test(rel)) throw new RefusedError('not-a-model', `${name} is not a .wb3d model.`);
    let at = this.root;
    const steps = rel.split(sep);
    for (const [i, step] of steps.entries()) {
      at = join(at, step);
      const st = await lstat(at).catch((e) => {
        if (code(e) === 'ENOENT') return null;
        throw e;
      });
      const last = i === steps.length - 1;
      if (!st) {
        if (last) break;
        throw new RefusedError('missing', `The folder for ${name} doesn't exist.`);
      }
      if (st.isSymbolicLink()) throw new RefusedError('outside-root', `${name} goes through a symbolic link, which is not followed.`);
      if (last ? !st.isFile() : !st.isDirectory()) throw new RefusedError('invalid', `${name} is not a file.`);
    }
    const parent = await realpath(dirname(full));
    if (parent !== this.root && !parent.startsWith(this.root + sep)) throw new RefusedError('outside-root', `${name} is outside the folder this was started with.`);
    return join(parent, basename(full));
  }

  async list(): Promise<{ files: { file: string; bytes: number; modified: string }[]; more: boolean }> {
    const files: { file: string; bytes: number; modified: string }[] = [];
    const walk = async (dir: string, depth: number): Promise<boolean> => {
      for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        const at = join(dir, e.name);
        if (e.isDirectory() && depth < 8) {
          if (await walk(at, depth + 1)) return true;
        } else if (e.isFile() && /\.wb3d$/i.test(e.name)) {
          if (files.length >= MAX_LISTED) return true;
          const st = await lstat(at);
          files.push({ file: relative(this.root, at).split(sep).join('/'), bytes: st.size, modified: st.mtime.toISOString() });
        }
      }
      return false;
    };
    const more = await walk(this.root, 0);
    return { files, more };
  }

  async read(name: string): Promise<{ text: string; revision: string }> {
    return this.readAt(await this.locate(name), name);
  }

  private async readAt(path: string, name: string): Promise<{ text: string; revision: string; mode: number }> {
    // no following of a link that was swapped in after the check, where the system supports it
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((e) => {
      if (code(e) === 'ENOENT') throw new RefusedError('missing', `There is no ${name}.`);
      if (code(e) === 'ELOOP') throw new RefusedError('outside-root', `${name} is a symbolic link, which is not followed.`);
      throw e;
    });
    try {
      const st = await file.stat();
      if (st.size > MAX_BYTES) throw new RefusedError('too-big', `${name} is larger than 128 MB.`);
      const bytes = await file.readFile();
      return { text: bytes.toString('utf8'), revision: revisionOf(bytes), mode: st.mode & 0o777 };
    } finally {
      await file.close();
    }
  }

  /**
   * Save a model. `expected` is the revision it was read at, or null for a new file. Returns the
   * new revision.
   */
  async write(name: string, text: string, expected: string | null): Promise<string> {
    if (!this.canWrite) throw new RefusedError('read-only', 'Writing is off. Start with --allow-write to let models be changed.');
    const path = await this.locate(name);
    const lock = join(dirname(path), `.${basename(path)}.lock`);
    const held = await open(lock, 'wx').catch((e) => {
      if (code(e) === 'EEXIST') throw new RefusedError('busy', `${name} is being saved by another command. Try again; if nothing else is running, delete ${basename(lock)}.`);
      throw e;
    });
    const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      const mode = expected === null ? 0o644 : (await this.unchanged(path, name, expected)).mode;
      const file = await open(temp, 'wx', mode);
      try {
        await file.writeFile(text, 'utf8');
        await file.sync();
      } finally {
        await file.close();
      }
      if (expected === null) {
        await this.placeNew(temp, path, name);
      } else {
        // the app doesn't know about the lock, so look again right before replacing
        await this.unchanged(path, name, expected);
        await rename(temp, path);
      }
      return revisionOf(text);
    } finally {
      await rm(temp, { force: true });
      await held.close();
      await rm(lock, { force: true });
    }
  }

  private async unchanged(path: string, name: string, expected: string) {
    const now = await this.readAt(path, name);
    if (now.revision !== expected) {
      throw new RefusedError('conflict', `${name} changed since it was read (now revision ${now.revision}). Nothing was written. Read it again and redo the change.`);
    }
    return now;
  }

  private async placeNew(temp: string, path: string, name: string): Promise<void> {
    try {
      try {
        await link(temp, path); // fails if the name is taken
      } catch (e) {
        if (code(e) === 'EEXIST') throw e;
        await copyFile(temp, path, constants.COPYFILE_EXCL); // no hard links on this disk
      }
    } catch (e) {
      if (code(e) === 'EEXIST') throw new RefusedError('exists', `${name} already exists. A new model never replaces a file.`);
      throw e;
    }
  }
}
