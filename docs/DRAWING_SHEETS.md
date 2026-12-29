# Drawing sheets and assembly steps

These are informative plans for a small shop. They are not certified fabrication drawings, and every page says so. Check sizes before cutting.

## Part IDs
Every part has an ID such as `P12`. It stays the same when you save, rename or reorder parts. Sheets, assembly steps, shop views, cutting profiles and the cut list CSV all print it. Rebuilding a cabinet makes new parts with new IDs. The title block also prints a **model revision**, a short code that changes when any visible part's shape or place changes.

## Sheets
![The Drawing Sheets window](img/sheets.png)

File → **Drawing Sheets…** starts with a page of top, front, right and isometric views. Sheets are saved in the model, and every change can be undone.

- **Paper:** Letter, Legal, Tabloid, ANSI C and D, ARCH A to D, A4 to A1, either way round.
- **Views** keep a fixed scale and are pinned to a point of the model, so they don't shift when it grows. Drag to move one; hold Shift to keep it in line.
- **Hidden lines** can be left out, dashed or thin.
- **Dimensions** are the overall size plus the model's own dimensions, where the view shows them true length.
- **Section views** need a section plane in the model. They are pinned to that plane, and red arrows mark the cut on the other views.

PDF exports every sheet. SVG and DXF export the one you are looking at, at paper size. Print at 100% and measure the bar in the title block.

### Cut faces
Set hatch, colour, fill, line weight and priority for each tag, or for everything else. Parts inside a tagged group follow its tag. Where cut parts overlap, the higher priority is drawn. A part that isn't a closed solid is outlined but not filled, and the window names it. DXF files leave out solid fills.

## Assembly steps
Select a cabinet or other group, or nothing for the whole model, and choose File → **Assembly Steps…**. The first order is a suggestion: from the ground up, with doors and other subassemblies last. Reorder it, rename steps, add notes and move parts between steps.

The PDF has a parts list and one page per step, with new parts pulled away from where they go and their joints listed. If a part is changed, moved or deleted later, its step is marked out of date on screen and in red on paper until you choose **Update Steps**. Moving the whole assembly doesn't count as a change.

## Limits
- The Mac app keeps sheets and steps in the file but can't show them yet.
- The distance parts are pulled apart is automatic.
- Cut faces are filled on sheets, not in the 3D view.
