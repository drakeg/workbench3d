# Cutting profiles (DXF and SVG)

**File → Export Cutting Profiles (DXF, SVG)…** writes flat, true-size outlines for a CNC router or laser cutter.

## What gets exported
- **Nothing selected:** every visible part, each by its largest flat side.
- **Groups selected:** only those parts.
- **Faces selected:** exactly those faces. Faces in one plane keep their positions.

Parts are spaced 1 in apart in rows. This is not a nesting layout; use the Cut List for sheet yield. Copies of a component are exported once per copy.

## Layers

| Layer | Meaning |
| --- | --- |
| `CUT_OUTER` | The outline |
| `CUT_INNER` | Openings that go right through |
| `POCKET_0_25IN`, `POCKET_6_35MM`… | Flat-bottomed recesses, with the depth in the name. A closed shape inside a pocket on the same layer is an island |
| `MARK` | Lines drawn on the surface, plus raised, sloped or stepped features that are **not** safe to cut through (the app says so after the export) |
| `DRILL_D5MM_Z10MM`… | Optional: holes as true circles, with diameter and depth in the name |
| `CENTER` | Optional: centre marks, and a line through each row of holes |
| `NOTES` | Optional part IDs, names and sizes |

## Size and units
- DXF is AutoCAD 2000 format with the unit in `$INSUNITS`. SVG has a physical width and height and a matching `viewBox`. 1 unit is 1 mm or 1 inch.
- Runs of short segments on a circle become real circles and arcs. Circles with fewer than 16 sides stay polygons. Choose *Short straight lines* if your software can't read arcs.
- **Measure one known edge in your CAM or laser software before cutting.** Some programs ignore the unit in a DXF and ask for it.

## Limits
- One side per part. Pockets on the other side, and rabbets or dados that run off an edge, are not shown: select that face and export it.
- No tool offsets or tabs.

## Drilling
Tick **Add drilling and centre lines** to export the holes recorded on each part: hinge plates and cups, shelf pins and dowels. The export then shows the side with the most holes. When that is the rabbeted or dadoed inside of a cabinet side, the outline comes from the plain side opposite, so it is the full size of the part, and rabbets and dados are pockets that run to the edge.

- Holes in edges, or on the other side, are not on the profile. They are in the CSV, measured from named edges.
- Drilling recorded by version 0.7 or older has no positions. Rebuild the cabinet or redo the joint.
- A part resized after its drilling was worked out is exported without holes, and the app says so.

Choose **CSV** for a table of part IDs, sizes and hole positions (X from the left, Y from the bottom of the profile) in the unit you pick. The app warns when an outline is smaller than its part.
