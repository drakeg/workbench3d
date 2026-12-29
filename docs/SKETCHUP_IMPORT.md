# What comes across from SketchUp

File → Import… reads `.skp` files on your computer. The SketchUp file is never changed.

| In the file | In Workbench3D |
|---|---|
| Groups, components, faces with holes, loose lines | Kept, with component copies still sharing their contents |
| Colours, and paint a part takes from its placement | Kept |
| Textures | Shown at the right size, position and turn. Moving, turning, splitting or push/pulling a face keeps them |
| See-through materials | Kept |
| Material names | Kept as part data (`sketchupMaterials`), for add-ons |
| Text with a point in the model | A note with a line to that point. It moves with the part it was on |
| Linear dimensions, including your own words | Kept. They follow the corners they were on when that is certain; otherwise they stay put |
| Tags, scenes, guides | Kept |

## Not exact, or left out

If any of these are in the file, the import lists them and offers **Undo Import**:

- pictures stretched by four pins (fitted at three corners), projected or tinted pictures
- pictures in formats browsers can't show, missing from the file, or past 48 MB in total: the flat colour is used
- paint on the back of faces, single hidden faces, softened and smoothed edges
- text fixed to the screen, radius and angle dimensions, hidden notes and dimensions
- section planes, placed images
- anything the reader could not read, with a count

Drawings, cut lists and exports (STL, OBJ, glTF, PDF, DXF) use the flat colour, not the picture.

## How sure is this

The tests make their own SketchUp files with the MIT-licensed [openskp](https://www.npmjs.com/package/openskp) writer, in both file families it can write (the 2017 container and the 2021-and-later one), and compare positions with that library's own reading. They have not been checked against files saved by SketchUp itself. If one looks wrong, please report it, with a small file you are free to share.

## File format

A `.wb3d` file gets `materials`, `images` and `notes` only when it has some, and faces then get `material` and `uv`. Files without them are the same as before. Older versions, and the Mac app for now, refuse a file that has them instead of dropping them.
