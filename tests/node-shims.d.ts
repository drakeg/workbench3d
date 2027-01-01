// The few Node APIs tests use, so the project needs no @types/node (it targets browsers).
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function writeFileSync(path: string, data: string): void;
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, encoding: 'utf8'): string;
}
declare module 'node:vm' {
  export function createContext(sandbox?: object): object;
  export function runInContext(code: string, context: object): unknown;
}
declare module 'node:zlib' {
  export function deflateSync(data: Uint8Array): Uint8Array;
}

declare const process: { env: Record<string, string | undefined> };
