import { describe, expect, it } from 'vitest';
import { askSavePath, withExtension } from '../src/app/platform';

const MODEL = [{ name: 'Workbench3D model', extensions: ['wb3d'] }];

describe('saving where the dialog returns the name as typed (Linux)', () => {
  it('adds the extension only when it is missing', () => {
    expect(withExtension('/home/g/bench', MODEL)).toBe('/home/g/bench.wb3d');
    expect(withExtension('/home/g/bench.WB3D', MODEL)).toBe('/home/g/bench.WB3D');
    expect(withExtension('/home/g/bench v1.2', MODEL)).toBe('/home/g/bench v1.2.wb3d');
    expect(withExtension('/home/my.wb3d/bench', MODEL)).toBe('/home/my.wb3d/bench.wb3d');
    expect(withExtension('C:\\shop\\bench', [])).toBe('C:\\shop\\bench');
  });

  const run = async (answers: (string | null)[], taken: string[]) => {
    const asked: string[] = [];
    const path = await askSavePath(async (s) => { asked.push(s); return answers[asked.length - 1]; }, async (p) => taken.includes(p), 'Untitled.wb3d', MODEL);
    return { path, asked };
  };

  it('asks again before replacing a file the dialog did not ask about', async () => {
    expect(await run(['/a/bench'], [])).toEqual({ path: '/a/bench.wb3d', asked: ['Untitled.wb3d'] });
    expect(await run(['/a/bench', '/a/bench.wb3d'], ['/a/bench.wb3d'])).toEqual({ path: '/a/bench.wb3d', asked: ['Untitled.wb3d', '/a/bench.wb3d'] });
    expect((await run(['/a/bench', null], ['/a/bench.wb3d'])).path).toBeNull();
  });
});
