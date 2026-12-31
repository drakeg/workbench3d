# Command line and MCP server

An optional program that reads and changes `.wb3d` models in one folder, for scripts and AI assistants. Nothing runs unless you start it, and it makes no network connections.

```bash
npm ci && npm run build:cli
node dist-cli/workbench3d.mjs --root ~/Models list
node dist-cli/workbench3d.mjs --root ~/Models read cabinet.wb3d
node dist-cli/workbench3d.mjs --root ~/Models cutlist cabinet.wb3d
node dist-cli/workbench3d.mjs --root ~/Models --allow-write apply cabinet.wb3d changes.json --revision <from read>
```

It needs Node 22 or later. `--help` lists every command.

## What keeps files safe

- **One folder.** Only `.wb3d` files inside `--root`. Paths that lead outside and symbolic links are refused.
- **Read-only by default.** `create` and `apply` need `--allow-write`. An assistant isn't even shown the tools that write without it.
- **No lost work.** A change must name the `revision` it was based on. If the app, a sync service or another command has saved since, it stops with `conflict`. New models never replace a file.
- **All or none.** One bad operation cancels the whole list. Saves go to a temporary file first.
- **The app checks too.** If you have the model open and something else changes the file, Save asks before replacing it. The app does not reload the file by itself.

There is no undo after a save from the command line, so keep copies or use version control for models that matter. This guards against mistakes; it is not a sandbox against other programs running as you.

## Use it with an assistant

For an MCP client that reads a JSON configuration:

```json
{
  "mcpServers": {
    "workbench3d": {
      "command": "node",
      "args": ["/path/to/workbench3d/dist-cli/workbench3d.mjs", "--root", "/path/to/Models", "mcp"]
    }
  }
}
```

Add `"--allow-write"` before `"mcp"` to let it change models. Tools: `list_models`, `read_model`, `cut_list`, `check_operations`, and with writing on `create_model` and `apply_operations`.

## Operations

A list of up to 500, made in order. Numbers are inches; text such as `"3/4\""` or `"19mm"` works too. z is up.

```json
[
  { "op": "add_box", "name": "Shelf", "size": [30, 10, "3/4\""], "at": [0, 0, 12], "component": "Shelf", "material": "Birch plywood", "as": "shelf" },
  { "op": "copy", "id": "$shelf", "by": [0, 0, 12], "count": 3 },
  { "op": "resize", "id": "$shelf", "size": [36, 10, 0.75] }
]
```

| Operation | Does |
|---|---|
| `add_box`, `add_group` | Add a part or an empty group. `as` names it for later operations (`$name`) |
| `move`, `rotate`, `copy` | In the model's directions, also inside turned groups |
| `resize` | New size for a plain box part |
| `paint`, `set` | Colour; name, tag, hidden, cut-list material and stock |
| `make_component`, `put_in`, `delete` | Share contents between copies; move into another group; remove |

Copies of a component share their contents. `resize`, `paint`, and `set` with material or stock change every copy, and the result says how many others changed. Add `"only": true` to change just one, which makes it its own component.

## Locked tags

A part whose tag is locked in the app, or that contains one, can't be changed from here; the whole list of changes is refused. Unlock the tag in the app first.
