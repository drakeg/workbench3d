/**
 * A Model Context Protocol server over standard input and output: one JSON-RPC message per line.
 * It is only running when someone starts it, on one folder, and offers tools that change files
 * only when writing was turned on.
 */
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { RefusedError } from './files';
import { MAX_OPERATIONS, operationSchema } from './operations';
import type { ModelService } from './service';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
type Args = Record<string, unknown>;
interface Tool {
  name: string;
  description: string;
  inputSchema: object;
  annotations: object;
  writes?: boolean;
  run(a: Args, s: ModelService): Promise<object>;
}

const file = { type: 'string', description: 'Path of a .wb3d model inside the folder' };
const operations = { type: 'array', minItems: 1, maxItems: MAX_OPERATIONS, items: operationSchema, description: 'Changes made in order; if one fails, none are made. Lengths are inches, or text like 3/4" or 19mm. z is up.' };
const revision = { type: 'string', description: 'The revision read_model gave. If the file has changed since, nothing is written.' };
const schema = (properties: object, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const READS = { readOnlyHint: true, openWorldHint: false };

export const TOOLS: Tool[] = [
  { name: 'list_models', description: 'List the Workbench3D models in the folder.', inputSchema: schema({}, []), annotations: READS, run: (_, s) => s.list() },
  { name: 'read_model', description: 'Read a model: its parts with ids, sizes and positions, tags, and the revision needed to change it.', inputSchema: schema({ file }, ['file']), annotations: READS, run: (a, s) => s.read(a.file as string) },
  { name: 'cut_list', description: 'The cut list of a model: sizes, quantities and materials.', inputSchema: schema({ file }, ['file']), annotations: READS, run: (a, s) => s.cutList(a.file as string) },
  { name: 'check_operations', description: 'Try changes on a model without saving them.', inputSchema: schema({ file, revision, operations }, ['file', 'revision', 'operations']), annotations: READS, run: (a, s) => s.apply(a.file as string, a.revision, a.operations, true) },
  {
    name: 'create_model', description: 'Make a new model file. Never replaces an existing file.', writes: true,
    inputSchema: schema({ file, units: { enum: ['imperial', 'metric'], description: 'How lengths are shown; imperial if left out' }, operations }, ['file']),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: (a, s) => s.create(a.file as string, a.units, a.operations),
  },
  {
    name: 'apply_operations', description: 'Change a model and save it, all changes or none.', writes: true,
    inputSchema: schema({ file, revision, operations }, ['file', 'revision', 'operations']),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    run: (a, s) => s.apply(a.file as string, a.revision, a.operations),
  },
];

const failure = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/** Answer one message; null when it needs no answer. */
export async function answer(message: unknown, service: ModelService): Promise<object | null> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return failure(null, -32600, 'Invalid request');
  const { id, method, params } = message as { id?: unknown; method?: unknown; params?: Args };
  if (typeof method !== 'string') return id === undefined || 'result' in message || 'error' in message ? null : failure(id, -32600, 'Invalid request');
  if (id === undefined) return null; // a notification
  const ok = (result: object) => ({ jsonrpc: '2.0', id, result });
  const tools = TOOLS.filter((t) => !t.writes || service.folder.canWrite);
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return ok({
        protocolVersion: VERSIONS.includes(asked as string) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'workbench3d', version: __APP_VERSION__ },
        instructions: `Workbench3D models in one folder${service.folder.canWrite ? '' : ', read-only'}. Read a model before changing it and pass its revision; after a conflict, read it again.`,
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: tools.map(({ run: _, writes: __, ...t }) => t) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return failure(id, -32602, `There is no tool ${JSON.stringify(params?.name)}`);
      try {
        const result = await tool.run((params?.arguments as Args) ?? {}, service);
        return ok({ content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
      } catch (e) {
        const text = e instanceof RefusedError ? `${e.code}: ${e.message}` : `failed: ${(e as Error).message}`;
        return ok({ content: [{ type: 'text', text }], isError: true });
      }
    }
    default:
      return failure(id, -32601, `Unknown method ${method}`);
  }
}

/** Serve until the input closes. Messages are answered one at a time, in order. */
export async function serve(service: ModelService, input: Readable, output: Writable): Promise<void> {
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(failure(null, -32700, 'Not JSON'))}\n`);
      continue;
    }
    const reply = await answer(message, service);
    if (reply) output.write(`${JSON.stringify(reply)}\n`);
  }
}
