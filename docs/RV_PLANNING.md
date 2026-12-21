# RV interior planning (WB-006)

The built-in **RV Planner** add-on (Add-ons menu) lays out RV interiors with reusable, editable blocks.

1. **Insert RV Floor Plan…** — pick a starter plan (Class B van 19 ft, travel trailer 24 ft, fifth wheel 32 ft main floor). Leave length/width at 0 to use the template footprint, or type your coach's interior size; blocks are kept inside the footprint.
2. **Insert RV Block…** — add a refrigerator, range, sink base, counter run, dinette bench/table, sofa, queen bed, bunk, shower, toilet clearance, wardrobe or water heater at any size.
3. **Resize RV Block…** — select a block (or the floor footprint) and type new width (X), depth (Y) and height (Z). Blocks of the same kind and size are copies of one component, so resizing one resizes them all; tick *Only this copy* to split it off first.

Sizes are read from the block's geometry, so push/pull edits are reflected the next time you resize. Every insert and resize is one undo step, and plans save/reopen in `.wb3d` without a format change (blocks are tagged with the `rvBlock` attribute).

**Limits:** default sizes are nominal planning values, not manufacturer specifications — measure your actual appliances. Slide-outs, wheel wells and walls are not modeled yet.
