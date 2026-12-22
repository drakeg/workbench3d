# Room planning (WB-040) and attached dimensions (WB-018)

**Add-ons → Room Planner**
1. **Insert Room…** — inside length (X) and width (Y), wall height and thickness. You get a floor and four walls (South, East, North, West). Inside corner is the origin, floor top is Z = 0.
2. Select a wall, then **Add Door…** or **Add Window…** — position is measured from that wall's inside start corner; windows also take a sill height. Openings cut fully through the wall. Openings must stay 1 in from inside corners, from each other, and from the top of the wall; the dialog says why when one doesn't fit.
3. **Edit Door or Window…** changes or removes one. **Edit Room…** resizes the room; openings that no longer fit are removed and listed (Undo brings them back).

Place cabinets (Cabinet Builder) and RV or furniture blocks inside, using the Move tool with typed distances.

**Attached dimensions:** when you start or end a Dimension on an endpoint or an edge midpoint (or click an edge), it attaches to that geometry. Moving, resizing or editing it updates the dimension when the change is committed. If the geometry is deleted, the label turns amber with ⚠ and keeps its last value. Dimensions on loose points don't attach.

**Limits:** walls are rebuilt from the room settings, so hand edits to a wall (push/pull) are replaced by Edit Room or opening changes. No wall-thickness corners other than square, no trim, no door swings yet. Files with attached dimensions need this version or newer to open.
