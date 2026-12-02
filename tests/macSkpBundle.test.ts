// The Mac app reads SketchUp files by running a bundle of openskp in JavaScriptCore, which has no
// TextDecoder, Buffer or crypto. This runs that bundle in a bare JavaScript context the same way
// and checks it reads the sample file the same as openskp itself.
import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { parseSkp } from 'openskp';

const bundle = readFileSync('mac/Sources/Workbench3D/Resources/skp-parser.js', 'utf8');

function runBare(bytes: Uint8Array) {
  const ctx = vm.createContext({});
  vm.runInContext(bundle, ctx);
  const toU8 = vm.runInContext('(a) => new Uint8Array(a)', ctx) as (a: number[]) => Uint8Array;
  const parse = (ctx as { wb3dParseSkp: (b: Uint8Array) => string }).wb3dParseSkp;
  return JSON.parse(parse(toU8(Array.from(bytes))));
}

describe('Mac SketchUp reader bundle', () => {
  it('needs no browser or Node APIs and reads the sample like openskp does', () => {
    const bytes = new Uint8Array(readFileSync('tests/fixtures/sample.skp'));
    const json = runBare(bytes);
    const m = parseSkp(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(json.definitions).toHaveLength(m.definitions.size);
    expect(json.root.faces).toHaveLength(m.root.faces.length);
    expect(json.root.faces[0].loops).toHaveLength(m.root.faces[0].loops.length); // the face with a hole
    expect(json.materials).toHaveLength(m.materials.length);
    expect(json.layers.map((l: { name: string }) => l.name)).toEqual(m.layers.map((l) => l.name));
    const legB = json.root.instances.find((i: { name: string }) => i.name === 'Leg B');
    expect(legB.matrix).toEqual(Array.from(m.root.instances.find((i) => i.name === 'Leg B')!.matrix));
    expect(legB.layer).toBe('Cabinets');
  });

  it('matches the JSON fixture the Swift import tests use', () => {
    const json = runBare(new Uint8Array(readFileSync('tests/fixtures/sample.skp')));
    const fixture = JSON.parse(readFileSync('mac/Tests/Workbench3DKitTests/Fixtures/sample-skp.json', 'utf8'));
    expect(json).toEqual(fixture);
  });

  it('turns a damaged file into an error, not a crash', () => {
    expect(() => runBare(new Uint8Array([1, 2, 3, 4]))).toThrow();
  });
});
