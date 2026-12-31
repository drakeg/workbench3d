# Shaping, locks, planes and input

What Sprint 12 added to the web and desktop (Tauri) app. The native Mac app does not have these yet.

## Shaping edges and faces

These work on the shape you are editing, so open a group first (double-click it).

| Tool | How | Measured as |
|---|---|---|
| **Fillet** | Click an edge, or select edges or a face first. Move and click, or type a radius. `8s` sets the number of segments (1 to 48). | True radius; the corners of the flat strips lie on the arc |
| **Chamfer** | The same, with a size | Distance in from the edge along each face |
| **Tools → Taper Face…** | Select the face at the narrow end. Select edges with it to taper only those sides. | How far each side moves in; optionally how far back the taper starts |
| **Tools → Divide Edge…** | Select one edge | Equal parts |
| **Tools → Subdivide Face…** | Select faces with four sides and no holes | Grid, across × up |

One click takes in a whole straight edge, or a whole rim drawn as short sides (up to 31° a side). Typing another size straight after a fillet or chamfer replaces it. Each is one undo step.

A size that does not fit is refused with the reason, and the model is left alone. Also refused: corners where more than three faces meet, edges whose cuts would not line up (sides at different angles), three-way corners that mix inside and outside edges, and tapers that would need a bent side. A fillet is flat strips, not a true curve, so exports carry the strips.

## Locked tags

The padlock beside a tag locks it. Its parts, and everything inside them, stay visible and can be snapped to, but can't be selected, opened, moved, painted, erased or re-parented. A group that contains a locked part can be opened, but not moved or deleted. The [command line](CLI.md) refuses changes to locked parts too.

- Hiding and showing still work on locked parts.
- Copies of a component share their contents: editing an unlocked copy still changes a locked one. Use Make Unique first if that matters.
- The lock is saved in the file only while it is on. Versions without locked tags, the Mac app included, refuse such a file rather than ignore the lock; unlock and save to open it there.

## Isolate

**View → Isolate Selection** (Shift+I) shows only the selected groups. It is a way of looking: not saved, not an undo step, and exports are unaffected. Changing something outside the isolated parts, or going to a scene, shows everything again.

## Drawing plane

**Draw → Drawing Plane** sets a plane for Line, Rectangle, Circle, Polygon and the arcs that is neither the ground nor a face:

- click a face to continue its plane beyond its edges, or right-click a selected face → **Draw on Plane of Face**;
- or click two points, then a third, or type a tilt in degrees (a roof pitch, a sloped front).

Points you snap to are projected onto the plane. An arrow key or Shift lock still leaves it on purpose. **Clear Plane** at the top of the view ends it. The plane isn't saved with the model.

## Outliner

Ctrl/⌘-click selects several parts in the same group, and dragging one takes them all. **Edit → Move to Group…** does the same without a mouse. Parts stay where they are in the model, even going into turned groups.

## Mouse, trackpad and keyboard

- Line, Rectangle, Circle and Polygon can be drawn by dragging as well as by clicking.
- On a Mac, Control-click opens the right-click menu and Control-drag pans, as a right mouse button does. Option toggles Copy. Safari's pinch zooms.
- Screen readers hear the measurement once it stops changing.
- **Help → Keyboard Shortcuts** has presets for keeping one hand on the mouse, and Import/Export to a `.json` file. Keys that are reserved, unknown or claimed twice are listed, not silently dropped, and Undo puts the old keys back.

## 3D mouse: assessment

Not built. This is a desk assessment; no device was tested.

| Route | Reaches | Catch |
|---|---|---|
| WebHID in the page | Chromium browsers | Asks permission for each device; not in Safari or Firefox, nor in the web view the Mac desktop build uses |
| Vendor's driver and SDK | Desktop builds | Licence needs review before use in an MIT project; separate work per system |
| Reading the device from Rust in the Tauri app | Windows and Linux desktop | New native dependency, and it can compete with the vendor's driver |

`Navigation` already has the orbit, pan and zoom steps such a device would drive, so the input side is the whole job. Recommendation: wait until someone with a device asks and can test, then start with WebHID behind a setting.
