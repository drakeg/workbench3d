// Runs the built command line and MCP server the way a person or an assistant would (WB-025).
// Usage: npm run build:cli && node scripts/smoke-cli.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist-cli/workbench3d.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'wb3d-cli-'));
const run = (args, input = '') => spawnSync(process.execPath, [cli, '--root', root, ...args], { input, encoding: 'utf8' });
const check = (label, ok, info) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} cli: ${label}`, ok ? '' : JSON.stringify(info));
  if (!ok) process.exitCode = 1;
};
const ops = JSON.stringify([{ op: 'add_box', name: 'Shelf', size: ['30"', '254mm', 0.75], component: 'Shelf', as: 's' }, { op: 'copy', id: '$s', by: [0, 0, 12] }]);
try {
  const off = run(['create', 'a.wb3d']);
  check('read-only unless told otherwise', off.status === 1 && off.stderr.startsWith('read-only:') && !readdirSync(root).length, off);
  const made = run(['--allow-write', 'create', 'a.wb3d', '-'], ops);
  check('creates a model', made.status === 0, made);
  const { revision } = JSON.parse(made.stdout);
  const cut = run(['cutlist', 'a.wb3d']);
  check('prints its cut list', JSON.parse(cut.stdout).rows[0].qty === 2, cut);
  const move = JSON.stringify([{ op: 'delete', id: 1 }]);
  check('changes it once', run(['--allow-write', 'apply', 'a.wb3d', '-', '--revision', revision], move).status === 0);
  const stale = run(['--allow-write', 'apply', 'a.wb3d', '-', '--revision', revision], move);
  check('not from an old revision', stale.status === 1 && stale.stderr.startsWith('conflict:'), stale);
  const mcp = run(['mcp'], ['initialize', 'tools/list'].map((method, id) => JSON.stringify({ jsonrpc: '2.0', id, method, params: {} })).join('\n'));
  const lines = mcp.stdout.trim().split('\n').map((l) => JSON.parse(l));
  check('serves MCP on standard input and output', lines.length === 2 && lines[1].result.tools.length === 4 && !mcp.stderr, mcp);
} finally {
  rmSync(root, { recursive: true, force: true });
}
