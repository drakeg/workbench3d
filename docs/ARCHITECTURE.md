# Architecture

Workbench3D is a TypeScript web app built with [Vite](https://vite.dev) and [three.js](https://threejs.org). The desktop app is the same web app inside a [Tauri](https://tauri.app) window; the only desktop-specific code is file dialogs in `src/app/platform.ts`.

```
src/
  core/            Geometry and data. No DOM; runs in Node (unit tested).
    units.ts       Parse/format lengths: 1 1/2", 2' 6", 19mm…  Internal unit = inches.
    geom.ts        Plane math, polygon normals, triangulation helpers.
    mesh.ts        The editable geometry of one group: vertices, planar faces with holes,
                   loose lines. addPolygon / addLine / pushPull / splitEdge / erase…
    followMe.ts    Follow Me: ordering a path of edges and sweeping a face along it into a closed solid.
    document.ts    Group tree (each group = mesh + transform), undo/redo, serialization.
    materials.ts   Pictures and see-through paint that faces refer to.
    export.ts      STL and OBJ export.
  app/
    app.ts         Ties everything together: tools, commands, selection, editing context,
                   keyboard handling, the measurements box (VCB), live previews.
    viewport.ts    Renderer, cameras (Z-up), scene rebuilt from the document, picking.
    navigation.ts  Orbit / pan / zoom (mouse and trackpad).
    inference.ts   Snapping: endpoint, midpoint, on-edge, on-face, axis locks.
    commands.ts    Built-in menu commands (file, edit, view…).
    platform.ts    Browser vs desktop file access; safe localStorage.
    os.ts          Which OS we're on and its conventions: shortcut glyphs (⇧⌘Z vs Ctrl+Shift+Z),
                   Title Case vs sentence case labels. ?platform=mac|windows previews either.
    nativeMenu.ts  The macOS menu bar (Apple's order) built from the same commands as the in-app menus.
    desktop.ts     Desktop-only behaviour: save prompts on close/quit, files from Finder/Explorer,
                   the Mac Settings window, drag-and-drop to open.
    settings.ts    App preferences (not saved in models), synced across windows.
    shortcuts.ts   Custom shortcuts: collision rules, per-OS storage. It keeps `shortcut` on each tool and
                   command current, so read that property rather than hard-coding keys.
    clipboard.ts   Cut/Copy/Paste of geometry and groups.
  tools/           One class per tool, all implementing the Tool interface in tool.ts.
  plugins/api.ts   The add-on API and the add-on manager.
  ui/              Menus, toolbar, side panels, status bar, dialogs/forms.
cli/               Command line and MCP server for Node (docs/CLI.md): files.ts guards the folder, operations.ts
                   changes models, service.ts and mcp.ts expose them. Uses only core/.
addons/            Built-in add-ons (Lumber, Steel, Cabinet Builder, Joinery, Cut List); they only use the public API.
src-tauri/         Desktop shell (Rust): window state, files opened from Finder/Explorer, quit handling.
icons-src/         Icon sources: macOS (rounded square on Apple's grid), Windows (no plate), web/Linux.
tests/             Vitest unit tests for core/.
scripts/smoke.mjs  End-to-end test that drives the real UI in headless Chrome.
```

## Key ideas

**Sticky geometry, separate groups.** Inside a group, faces share vertices and edges: move an edge and every face using it stretches. Groups isolate parts from each other and carry a transform, so a board can be moved and rotated without touching anything else. The editing *context* is the group currently open; tools only change the context's mesh.

**Faces are planar polygons with holes.** Each face has an outer loop (counter-clockwise around its normal) and hole loops (clockwise). This is what makes pockets work: drawing a rectangle inside a face turns it into a hole in that face plus a new inner face, and push/pulling the inner face builds walls.

**Push/pull rules** (`Mesh.pushPull`):
1. If every neighbour of the face is perpendicular to it (the top of a box), just move the face.
2. Otherwise build side walls. If a side would lie in the plane of an existing neighbour (the front of a board when cutting a rabbet), reshape that neighbour instead of stacking a second face on it.
3. A face that's part of a solid is replaced (pocket or boss); a lone face keeps its original as the opposite cap.

Faces drawn on the ground point down, so pulling one up gives outward-facing walls.

**Undo is snapshots.** `doc.transact(label, fn)` serializes the document before `fn` runs. It's simple and robust. Live previews (`app.live()`) restore the starting snapshot on every mouse move and re-apply the operation from scratch, so tools never accumulate drift. Because restore creates new objects, tools hold **ids**, never `Group`/`Face` references, across moves.

**Rendering is rebuilt from the document** on each change (`Viewport.rebuild`). That's fine for the model sizes we target today; incremental updates are on the roadmap.

**Joinery is data plus geometry.** `core/joinery.ts` keeps each cut and hole in `attributes.machining`, measured from named edges, with the part's size at that moment so a later resize is flagged. `core/rectSolid.ts` cuts the shapes: it splits a part into boxes and rebuilds one closed mesh, so it works on square-faced parts only.

**Plans are data in the root group.** `core/plans.ts` keeps sheets, section styles and assembly steps in the root group's `attributes.plans`, with a version of its own. Attributes are free-form, so older versions and the Mac app keep the plans without understanding them; a newer plans version is refused, never rewritten. `core/hiddenLine.ts` works out sections and hidden lines, `core/sheetDrawing.ts` and `core/assembly.ts` turn them into one list of lines, fills and text in paper inches, and `core/sheetExport.ts` writes that list as PDF, SVG or DXF. The preview is the SVG, so it can't differ from the print. A part ID is `P` and the group's id.

## Per-platform design

The desktop app follows the Mac and Windows design rules from the BAMA and BAWA skill packs
(github.com/daveebbelaar/bama, github.com/daveebbelaar/bawa), applied to our web UI:

- Mac: native menu bar, About and Settings… (⌘,) in the app menu, Title Case labels, no shortcuts in
  context menus, Settings as its own tabbed window that applies changes at once, Duplicate instead
  of Save As, windows open with nothing focused, no app-only appearance setting.
- Windows: Segoe UI Variable 14px, 4/8px corners, sentence case, Settings as a page of cards in the
  File menu and the toolbar gear (with an App theme choice), shortcuts shown in context menus,
  F1/F2/Shift+F10, Ctrl+Y redo.
- Both: light and dark palettes (chrome and viewport), Undo/Redo that name the action, labels that
  follow state ("Show Grid"/"Hide Grid"), ask to save only when there are unsaved changes.

Preview either in a browser with `?platform=mac` or `?platform=windows` (and `&theme=dark`).
`scripts/smoke-platform.mjs` checks these conventions in CI.

## Coordinate system

Z is up. Red = X, green = Y, blue = Z. One unit = one inch. Files store raw inches; display units are a document setting.

## File format (`.wb3d`)

JSON:

```jsonc
{
  "format": "workbench3d",
  "version": 1,
  "units": { "system": "imperial", "fraction": 16, "mmDecimals": 0 },
  "nextGroupId": 4,
  "root": {
    "id": 0, "name": "Model", "matrix": [/* 16 numbers, column-major */],
    "mesh": { "nextId": 1, "verts": [[id, x, y, z]], "faces": [{ "id", "outer": [ids], "holes": [[ids]], "color"? }], "lines": [[a, b]] },
    "children": [ /* groups, same shape, optional "hidden" and "attributes" */ ]
  }
}
```

Optional fields, written only when used so other files stay readable by older versions: `materials` (`{ id, name, color, opacity?, texture?: { image, width, height } }`), `images` (`{ id, data }`, base64 bitmap data only), `notes`, and on a face `material` and `uv` (picture position in inches, see `TextureMap` in `mesh.ts`). `fileCompatibility.ts` lists every known field; a version that doesn't know one refuses the file instead of losing data. Picture data is left out of undo steps.

If you change the meaning of a field or remove one, bump `version` and add a migration in `WorkbenchDocument.restore`.
