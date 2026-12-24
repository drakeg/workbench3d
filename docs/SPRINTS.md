# Planned Workbench3D sprints

**Release candidates:** proposed every other Friday starting December 4, 2026; see [RELEASE_TRAIN.md](RELEASE_TRAIN.md). Candidate reviews do not guarantee published installers.

**Planning baseline:** November 18, 2026. These are *proposed* two-week iterations, not approved delivery promises; actual dates/capacity are confirmed at sprint planning. Track individual work in [BACKLOG.md](BACKLOG.md) and GitHub Issues/PRs. Never mark a sprint complete before verifying merged work.

| Sprint | Proposed window | Goal | Planned backlog IDs | Status |
|---|---|---|---|---|
| 01 — Reliability | Nov 19–Dec 2, 2026 | Harden measurements and file safety | WB-001, WB-008, WB-013, WB-014, WB-015 | Completed — PR #37 merged; Docker CI passed |
| 02 — Import/export | Dec 3–16, 2026 | Make external 3D models easier to exchange | WB-002, WB-003 | Delivered early — PRs #35 and #36 merged |
| 03 — Shop output | Dec 17–30, 2026 | Produce useful drawings and material budgets | WB-004, WB-005, WB-016 | Started early — WB-016 merged; WB-005 merged; WB-004 wireframe merged; detailed drawings pending |
| 04 — RV planning | Dec 31, 2026–Jan 13, 2027 | Speed RV interior layouts and editable parts | WB-006 | Delivered early — [PR #96](https://github.com/drakeg/workbench3d/pull/96) merged; Mac parity pending |
| 05 — Geometry tools | Jan 14–27, 2027 | Add path-based shaping for fabrication | WB-007, WB-010 | Delivered early — [PR #99](https://github.com/drakeg/workbench3d/pull/99) and [PR #100](https://github.com/drakeg/workbench3d/pull/100) merged; Mac parity pending |
| 06 — Workflow and interoperability | Jan 28–Feb 10, 2027 | Expand CNC export and efficient editing | WB-011, WB-009 | Delivered early — [PR #101](https://github.com/drakeg/workbench3d/pull/101) merged; Mac parity pending |
| 07 — Peer-driven safety and correctness | Next ready hardening track (dates TBD) | Prevent data loss, wrong measurements, stale scenes and broken cutting plans | WB-017, WB-018, WB-019, WB-020, WB-022, WB-023 | Web complete — [PR #102](https://github.com/drakeg/workbench3d/pull/102) merged; Mac parity and packaged desktop close/quit check pending |
| 08 — Parts and regression coverage | After 07, overlapping work permitted | Reliable instance quantities and reproducible workflows | WB-021, WB-024, WB-033 | Web items in review — [PR #103](https://github.com/drakeg/workbench3d/pull/103); Mac coverage pending |
| 09 — Material efficiency | After 08 | Reuse offcuts and produce realistic cabinet purchase estimates | WB-026, WB-027, WB-028 | Proposed |
| 10 — Fabrication documents | After 09 | Build instructions, layout sheets, section styles and manufacturing exports | WB-029, WB-030, WB-031, WB-032, WB-038 | Proposed |
| 11 — Automation and interchange | After 10 | Safe agent interfaces and richer imported file fidelity | WB-025, WB-035 | Proposed |
| 12 — Advanced editor and geometry | After 11 | Ergonomics, editing flexibility and optional advanced modeling | WB-034, WB-036, WB-037 | Proposed |

## Sprint 01 — Reliability
**Objective:** prevent avoidable invalid dimensions and protect existing model files.
- WB-001 (2 pts): strict measurement parsing. **Accept:** malformed metric/imperial strings and fractions with zero denominators return null; negative mixed dimensions resolve correctly; focused automated tests. **Current:** Done — [PR #29](https://github.com/drakeg/workbench3d/pull/29) merged; CI passed.
- WB-008 (3 pts): document serialization round-trip and bad file feedback. **Accept:** fixtures load/save without unwanted data loss, parse failures show actionable UI error, regression tests pass. **Current:** Done — [PR #32](https://github.com/drakeg/workbench3d/pull/32) merged.
- WB-013 (2 pts): README badges and CI validation. **Accept:** only verified stack/workflow/deployment badges, dynamic GitHub metadata, documented maintenance rules and CI validation. **Current:** Done — [PR #34](https://github.com/drakeg/workbench3d/pull/34) merged; validator green.
- WB-014 (3 pts): LAN Docker Compose browser test. **Accept:** configurable host port, static app responds from a container, CI verifies health and index response. **Current:** Done — [PR #37](https://github.com/drakeg/workbench3d/pull/37) merged.
- WB-015 (2 pts): security policy, standards and SMB validation plan. **Accept:** no unverified claims; actionable reporting, pilot and release policies. **Current:** Done — [PR #37](https://github.com/drakeg/workbench3d/pull/37) merged.
**Exit:** tests/CI verified; regression cases documented; completed PR URLs recorded below.

## Sprint 02 — Import/export
- WB-002 (3 pts): STL import with unit strategy, unsupported-file feedback and representative fixtures. **Current:** Done — [PR #35](https://github.com/drakeg/workbench3d/pull/35) merged.
- WB-003 (3 pts): glTF/GLB export preserves group hierarchy/transforms/colors; exported sample opens in a standards-compliant viewer. **Current:** Done — [PR #36](https://github.com/drakeg/workbench3d/pull/36) merged; loader tests and CI passed.
**Exit:** independently verifiable import/export test assets and documented limitations.

## Sprint 03 — Shop output
- WB-016 (3 pts): generate a six-panel sample cabinet for the cut-list/shop workflow. **Current:** Done — [PR #38](https://github.com/drakeg/workbench3d/pull/38) merged; browser smoke verifies six parts, cut-list rows, and sheet layout. Customer validation remains pending.
- WB-004 (5 pts): printable orthographic shop drawings with dimensions and predictable scaling. **Current:** Done in web app — [PR #41](https://github.com/drakeg/workbench3d/pull/41) (dimensioned wireframe views, fixed scale) plus the Sprint 03 batch PR (title block with project/date/units/scale/sheet n of m, one fabrication sheet per unique part with qty and material, labels in document units; unit + browser smoke coverage). Hidden-line removal and per-part joinery callouts remain future work.
- WB-005 (3 pts): material price input, quantity and cost estimation with explicit units, regression tests. **Current:** Done — [PR #40](https://github.com/drakeg/workbench3d/pull/40) (whole sheet/board pricing) and [PR #93](https://github.com/drakeg/workbench3d/pull/93) ($/board-ft and $/linear-ft units); native Mac parity pending.
- Defect (smoke, macOS): "redo group" failed and cascaded into the 2x4, square-tube and 3-part cut-list checks because the smoke pressed Cmd+Y, which is not bound on macOS (redo is Cmd+Shift+Z). **Current:** Done — [PR #94](https://github.com/drakeg/workbench3d/pull/94).
**Exit:** sample cabinet can yield clear drawings and a reproducible material estimate. **Met in web app** (Sprint 03 batch PR); Mac parity tracked separately.

## Sprint 04 — RV planning
- WB-006 (5 pts): configurable interior footprint and appliance blocks via reusable, editable shapes. **Current:** Done in web app — [PR #96](https://github.com/drakeg/workbench3d/pull/96): RV Planner add-on with three starter plans, 13 block kinds as component instances, resize (all copies or one), save/reopen and undo unit tests, browser smoke; workflow in [RV_PLANNING.md](RV_PLANNING.md). Native Mac parity pending.
- Defect (smoke, flaky): "editing one instance updates the other" intermittently failed `[10,10]` because the preceding Move left the camera too close and the top-face click landed off-screen. **Current:** Done (PR #96) — smoke reframes the view, selects Push/Pull directly and waits for rendered frames; 5/5 local runs green.
**Exit:** sample RV layout loads/saves/reopens, dimensions remain editable, and the workflow is documented.

## Sprint 05 — Geometry tools
- WB-040 (5 pts, pulled forward) + WB-018 (8 pts): Room Planner add-on (Insert Room, Edit Room, Add Door, Add Window, Edit Door or Window) and associative dimensions — Dimension tool ends snapped to an endpoint or midpoint attach to that geometry and follow moves/edits; deleted geometry flags the dimension (amber, ⚠) and keeps its last position. **Current:** Done — [PR #99](https://github.com/drakeg/workbench3d/pull/99) merged; 11 unit tests, 6 browser smoke checks. Native Mac parity pending. PR #100 adds live dimension updates while dragging (Escape restores them).
- WB-039 (3 pts, pulled forward): price book for the cut-list estimate — each saved price keeps its store, https link and date; prices older than 60 days are flagged; CSV import/export of the price book; Home Depot / Lowe's search links. **Current:** Done — [PR #98](https://github.com/drakeg/workbench3d/pull/98) merged; unit tests and browser smoke cover date, links, export and import. No retailer data is fetched (no official pricing APIs; scraping avoided).
- WB-007 (5 pts): minimal Follow Me sweep over a defined path, with geometry and undo tests. **Current:** Done — [PR #100](https://github.com/drakeg/workbench3d/pull/100) merged: click a profile then a path, or preselect a path (edges, or a face to go around). Mitred corners, holes (tube), closed frames, turned shapes; the result is a closed solid in its own group. Branched, twisted or too-tight paths are refused with a reason. 13 unit tests, 3 browser smoke checks. Not included: cutting a solid's edge (needs solid subtract). Native Mac parity pending.
- WB-010 (3 pts): 3-point arc tool with typed dimensions and keyboard handling. **Current:** Done — [PR #100](https://github.com/drakeg/workbench3d/pull/100) merged: typed distance to the second and end points, typed radius (`12r`), segments (`12s`), arrow-key axis lock, Escape; the 2-point Arc also accepts a typed chord length. 7 unit tests, 1 browser smoke check. Native Mac parity pending.
- Defects (WB-018 follow-up, found in review): a dimension on another copy of a component went stale after the original was edited, and dimensions on parts nested in a component were flagged as detached because syncing gave those parts new ids. **Current:** Done — [PR #100](https://github.com/drakeg/workbench3d/pull/100) merged; browser smoke check fails without the fix.
**Exit:** demonstrated use cases produce stable geometry, correct saving and undo.

## Sprint 06 — Workflow and interoperability
- WB-011 (5 pts): export scalable DXF/SVG profiles with verified units. **Current:** In Review — [PR #101](https://github.com/drakeg/workbench3d/pull/101): true-size DXF (AutoCAD 2000) and SVG in inches or millimetres, from selected faces, selected parts or the whole model; through-cuts, pockets with depth and drawn lines on separate layers; circles and arcs recovered; unsafe features go to MARK with a warning. Sizes are checked by a separate reader in unit tests, by the browser's own SVG measurement in the smoke test, and once by hand with ezdxf (0 audit errors). Not yet opened in AutoCAD or real CAM software. See [CUTTING_PROFILES.md](CUTTING_PROFILES.md). Native Mac parity pending.
- WB-009 (3 pts): customize shortcuts, prevent collisions, persist correctly across platforms. **Current:** In Review — [PR #101](https://github.com/drakeg/workbench3d/pull/101): edit in Help → Keyboard Shortcuts or Settings → Shortcuts; taken keys are refused with an offer to move them, keys the app or system needs are protected, changes are saved per operating system and synced between windows; add-ons that arrive with taken keys go without. The Tauri Mac menu follows changes but was not run on a Mac. Presets and import remain in WB-034. Native Mac app parity pending.
- Defect (found in WB-009): on AZERTY and similar layouts a shortcut could fire for the letter at the QWERTY position (Ctrl+W also undid). **Current:** In Review — [PR #101](https://github.com/drakeg/workbench3d/pull/101): the letter typed decides.
**Exit:** interoperability fixtures validate sizes and shortcut settings survive restart.

## Sprint 07 — Peer-driven safety and correctness (next ready reliability track)
**Goal:** preserve existing user files and improve the reliability of the first saleable cabinet workflow. Start from the next ready P1 story after any broken CI/urgent defect; do not delay normal development for customer surveys.
- **WB-017:** future-version .wb3d and unknown-field fixtures refuse destructive saves, autosave recovery is idempotent, and save/close dialogs offer Save, Don't Save or Cancel. **Current:** In Review (first increment): web and Mac guards, web Save/Don't Save/Cancel, autosave cleanup, regression tests; broader desktop close/recovery validation remains. Acceptance: no silent loss on open/save and no continuation after a failed/cancelled save. **Web completion merged:** [PR #102](https://github.com/drakeg/workbench3d/pull/102) — one Save/Don't Save/Cancel rule for browser and desktop close/quit, failed writes stop instead of downloading a copy, undo after save counts as unsaved, discarded work stays discarded, unreadable autosaves are set aside. Remaining: run close/quit in the packaged Windows/Linux app.
- **WB-018:** dimension endpoints reference identifiable geometry and follow Move/Scale; missing anchors are flagged rather than displaying silently stale measurements. Acceptance: editor undo, save/reopen and cross-platform fixtures.
- **WB-019:** normalized inch/mm/fraction conversions; matching cut list, PDF and CSV quantities to stated precision. CSV generator extraction and fraction/metric export fixtures proposed in the current PR; native parity remains to verify. Acceptance: golden 1/8 in, 3/16 in, end-to-end export fixtures. **Current:** In Review — [PR #49](https://github.com/drakeg/workbench3d/pull/49): nonfinite and incomplete coordinate rejection plus correct web/native Mac decimal half-step rounding, tests for exact fractional conversions. Full cut-list/PDF/CSV output parity remains pending. **Web completion merged:** [PR #102](https://github.com/drakeg/workbench3d/pull/102) — one shared row formatter for screen, PDF and CSV, a precision note on each, sizes never truncated in the PDF, hidden parts left out of the cut list. Remaining: native Mac parity.
- **WB-020:** nested section/tag visibility and scale selection state are consistent on hide, delete, undo, scene switching and print. Acceptance: model/printed views and section origins preserve actual state. **Current:** In Review (first increment, web): parts hidden directly, by an ancestor or by a tag are no longer picked up by window/crossing selection or Select All and drop out of the selection on hide, undo or scene switch; deleting a section or tag no longer leaves stale scene references. Web increment merged in PR #81. Native Mac parity merged in PR #87: Select All and window/crossing selection skip tag-hidden parts, hidden parts leave the selection, and scenes save and restore the active section cut. Scale-tool selection in review: the Scale grips follow selection changes made while the tool is active (web and Mac). Remaining after merge: section origin check in printed views. **Web completion merged:** [PR #102](https://github.com/drakeg/workbench3d/pull/102) — Shop Views are cut at the active section with its position printed, keeping the uncut origin and scale. Remaining: native Mac parity.
- **WB-022:** cutting-layout synthetic adversarial fixtures, grain/rotation/kerf/trim and unplaced explanations. **Increment:** enforce finite positive stock/part measurements, sane integer quantities and non-negative kerf/trim before placement; adversarial rectangles, grain, kerf, placement accounting and utilization fixtures merged in PR #55; actionable explanations for trim, grain, width and length merged in PR #56; L-shaped parts remain. Acceptance: positive/negative fit tests and cost/yield reconciliation. **L-shaped parts merged:** [PR #102](https://github.com/drakeg/workbench3d/pull/102) — square-notched flat parts are detected, listed with their notch and nested, with smaller parts placed in the notch. Interlocking two Ls is not attempted. Remaining: native Mac parity.
- **WB-023:** typed nesting parameters are stable across asynchronous updates and immediate Undo/Redo. Focused fractional input/caret preservation merged in PR #60; stock/kerf recompute regression merged in PR #63; undo/redo state regression merged in PR #64; settings persistence across dialog reopen in review. Acceptance: pointer+keyboard browser smoke and targeted state tests. **Completion merged:** [PR #102](https://github.com/drakeg/workbench3d/pull/102) — settings keep values finer than the display precision, damaged saved values fall back one at a time, and a trim margin the stock can't take is explained instead of breaking the dialog.
**Exit:** six P1 stories merged separately with native/browser tests where applicable; no false production-readiness claims.

## Sprint 08 — Components, importer and performance
- **WB-021:** component-aware cabinet/agent-created parts; grouped quantities, drag-to-reparent and undo tests. Cabinet parts and Outliner drag merged in PRs #74 and #76. **In review:** [PR #103](https://github.com/drakeg/workbench3d/pull/103) — parts made by add-ons can share a component by name and size (`component` in the add-on API), used by Insert Lumber quantities and the example cabinet.
- **WB-024:** first-party SKP synthetic fixtures, full tool keyboard/pointer smoke and visual/model snapshots. **In review:** [PR #103](https://github.com/drakeg/workbench3d/pull/103) — five synthetic SketchUp models in both file families (2017 and earlier, 2021 and later), cut-off files, and a browser run of 18 modelling tools plus orbit, pan and zoom with exact Undo/Redo and stored model and picture snapshots. The fixtures are written and read by the same library (openskp), so they don't replace trying files saved by SketchUp itself. Remaining: native Mac tool coverage.
- **WB-033:** benchmark 50/300/1000 parts, verify budget trend and record platform constraints. **In review:** [PR #103](https://github.com/drakeg/workbench3d/pull/103) — seven timed steps with a CI budget and growth limit; baselines and limits in [PERFORMANCE.md](PERFORMANCE.md). Remaining: packaged desktop and Mac measurements.
**Exit:** component instances and cut list agree; import and edit regressions fail CI; benchmarks publish baselines.

## Sprint 09 — Stock reuse and cabinet joinery
- **WB-026:** persisted offcuts, offcut-first nesting, savings report, edge banding and strip allowances.
- **WB-027:** editable back-panel thickness and door frame recipes that produce valid cut-list parts.
- **WB-028:** dimensional dados/mortise-and-tenon, reference edges, depth/fit and hardware/drilling data.
**Exit:** configurable sample cabinet generates honest quantities, savings and manufacturability notes.

## Sprint 10 — Plans and fabrication output
- **WB-029:** numbered, printable subassembly instructions tied to stable part IDs and model revisions.
- **WB-030:** model-persisted pages, controlled paper size/scale, vector PDF/SVG/DXF with hidden lines.
- **WB-031:** consistent section line style, hatch, cut priorities and printed color.
- **WB-032:** CNC-friendly dimension/centerline/drilling metadata and exact-units exports.
- **WB-038:** correctly originated section views, validated cut caps and no spurious internal lines.
**Exit:** a user can reproduce the cabinet on paper with traceable part identifiers; distinguish informative plans from certified fabrication drawings.

## Sprint 11 — Controlled automation and file fidelity
- **WB-025:** opt-in CLI/MCP with path-root restrictions, transactional edits, live-document conflict checks, and instance-aware operations.
- **WB-035:** SketchUp text/dimension/texture/material fidelity with synthetic multi-era fixtures and clear unsupported-record warnings.
**Exit:** no unauthorized file writes, overwrites or unverified importer claims.

## Sprint 12 — Editing ergonomics and advanced tools
- **WB-034:** shortcut collision handling and presets, Mac gestures/control-click, drag interactions and 3D mouse feasibility.
- **WB-036:** measured advanced geometry (fillet/chamfer/taper/subdivide) with topology and undo fixtures.
- **WB-037:** locked layers, isolated selection, off-axis drawing planes, Outliner reparenting with transform preservation.
**Exit:** newly delivered capabilities pass repeatable real user interaction tests.

**External reference policy:** [PEER_ISSUE_RESEARCH.md](PEER_ISSUE_RESEARCH.md) documents issues from Sawhorse, SketchCraft, IngeTrazo, WoodSketch, OpenCutList and FreeCAD. BenchUp is compared using its published user-facing functionality only; its GitHub issue tracker was unavailable. These are independently authored requirements. Do not copy peer code, assets, designs or files. A source issue being closed does not make a Workbench3D story complete. Scope can be re-ordered to address urgent user issues without freezing sprint progress.

## Sprint reporting (update at every close)
| Sprint | Delivered PRs | Tests/CI | Carryovers / blockers | Retro / next action |
|---|---|---|---|---|
| 01 | [PR #29](https://github.com/drakeg/workbench3d/pull/29), [PR #32](https://github.com/drakeg/workbench3d/pull/32), [PR #34](https://github.com/drakeg/workbench3d/pull/34) merged | Badge and Docker CI passed | No blockers | Verify container and prepare customer demo |
| 02 | PRs #35 and #36 merged | CI passed | None | Continue fabrication features |
| 03 | [PR #38](https://github.com/drakeg/workbench3d/pull/38), [PR #40](https://github.com/drakeg/workbench3d/pull/40), [PR #41](https://github.com/drakeg/workbench3d/pull/41) merged | CI verified for each PR | Detailed fabrication views unfinished | Validate pilot cabinet drawing workflow |
| 04 | [PR #96](https://github.com/drakeg/workbench3d/pull/96) merged; [PR #98](https://github.com/drakeg/workbench3d/pull/98) price book merged | vitest 169/169, smoke 75/75 ×5, platform smoke green locally | Mac parity for RV Planner | Validate with a real coach layout |
| 05 | [PR #99](https://github.com/drakeg/workbench3d/pull/99) and [PR #100](https://github.com/drakeg/workbench3d/pull/100) merged | vitest 208/208, smoke 89/89, platform smoke 26/26 locally | Mac parity for rooms, Follow Me and 3-point arc | Next: WB-011 DXF/SVG export |
| 06 | [PR #101](https://github.com/drakeg/workbench3d/pull/101) merged | vitest 233/233, smoke 97/97, platform smoke 26/26 locally | Mac parity for profiles and shortcuts; try a DXF in real CAM software | Next: Sprint 07 carryovers (WB-017, WB-019, WB-020, WB-022, WB-023) |
| 07 | [PR #102](https://github.com/drakeg/workbench3d/pull/102) merged; earlier increments merged | vitest 255/255, smoke 106/106, platform smoke 26/26 locally | Mac parity for WB-018, WB-019, WB-020, WB-022; packaged desktop close/quit check | Next: Sprint 08 (WB-024 import and tool fixtures, WB-033 benchmarks) |
| 08 | [PR #103](https://github.com/drakeg/workbench3d/pull/103) (in review) | vitest 287/287, smoke 106/106, platform smoke 26/26, tool smoke 132/132, benchmarks in budget locally | Mac tool coverage; desktop and Mac benchmarks | Next: Sprint 09 (WB-026, WB-027, WB-028) |

Use actual merged PR links and CI results here rather than guessed outcomes. Move unfinished work forward intentionally; urgent P0/P1 work may displace planned features.

## Native Mac tool follow-through
- WB-MAC-03: Polygon and Scale merged in [PR #42](https://github.com/drakeg/workbench3d/pull/42). Native Dimension placement and persistent measurement labels merged in [PR #44](https://github.com/drakeg/workbench3d/pull/44). Section-plane placement/clipping/toggle merged in [PR #45](https://github.com/drakeg/workbench3d/pull/45) with green Mac and web CI; native SketchUp import remains pending. Acceptance: visual labels, undo, and `.wb3d` round-trip verified in macOS CI.

## Native Mac Section milestone
- WB-MAC-03 Section increment: place a cut on a face, set exact depth, clip visible geometry, toggle the cut, save/reopen and undo without changing the model mesh. **Done:** [PR #45](https://github.com/drakeg/workbench3d/pull/45) merged; native self-tests and application CI passed. No version bump triggered.
