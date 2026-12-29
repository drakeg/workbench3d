#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { ModelFolder, RefusedError } from './files';
import { serve } from './mcp';
import { ModelService } from './service';

const HELP = `Workbench3D command line ${__APP_VERSION__}

  workbench3d --root FOLDER [--allow-write] COMMAND

Commands
  list                          models in the folder
  read FILE                     parts, sizes and the revision needed to change it
  cutlist FILE                  cut list
  create FILE [OPS]             new model (never replaces a file)
  apply FILE OPS --revision R   make the changes in OPS, all or none
  mcp                           serve the folder to an AI assistant over stdin/stdout

OPS is a JSON file with a list of operations, or - for standard input.

Options
  --root FOLDER     the only folder that can be read or written (required)
  --allow-write     let create and apply save files; without it everything is read-only
  --revision R      the revision "read" printed; if the file has changed, nothing is written
  --dry-run         with apply: check the changes without saving
  --units metric    with create: show lengths in millimetres
`;

async function main(): Promise<void> {
  const { values: v, positionals: [command, file, ops, ...extra] } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' }, 'allow-write': { type: 'boolean' }, revision: { type: 'string' },
      'dry-run': { type: 'boolean' }, units: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (v.help || !command) return void process.stdout.write(HELP);
  if (!v.root) throw new RefusedError('invalid', 'Say which folder to use with --root FOLDER.');
  if (extra.length) throw new RefusedError('invalid', `Unexpected: ${extra.join(' ')}`);
  const service = new ModelService(await ModelFolder.open(v.root, !!v['allow-write']));
  const needFile = () => file ?? (() => { throw new RefusedError('invalid', `${command} needs a file.`); })();
  const readOps = async () => {
    if (!ops) throw new RefusedError('invalid', `${command} needs a list of operations.`);
    const json = ops === '-' ? await text(process.stdin) : await readFile(ops, 'utf8');
    try {
      return JSON.parse(json) as unknown;
    } catch (e) {
      throw new RefusedError('invalid', `The operations are not valid JSON: ${(e as Error).message}`);
    }
  };
  const print = (x: object) => void process.stdout.write(`${JSON.stringify(x, null, 2)}\n`);
  switch (command) {
    case 'list': return print(await service.list());
    case 'read': return print(await service.read(needFile()));
    case 'cutlist': return print(await service.cutList(needFile()));
    case 'create': return print(await service.create(needFile(), v.units, ops ? await readOps() : undefined));
    case 'apply': return print(await service.apply(needFile(), v.revision, await readOps(), v['dry-run']));
    case 'mcp': return serve(service, process.stdin, process.stdout);
    default: throw new RefusedError('invalid', `There is no command ${command}. Try --help.`);
  }
}

main().catch((e: Error) => {
  process.stderr.write(`${e instanceof RefusedError ? `${e.code}: ` : ''}${e.message}\n`);
  process.exitCode = 1;
});
