import { dimensionText } from '../core/document';
import * as THREE from 'three';
import { Group, WorkbenchDocument } from '../core/document';
import { closestParamOnLine } from '../core/geom';
import { formatLength } from '../core/units';
import { Tool, ToolEvent } from '../tools/tool';
import { Navigation, pressedButton } from './navigation';
import { Inference, InferOptions, infer } from './inference';
import { Viewport, isHidden, setHiddenTags, setIsolatedOut } from './viewport';
import { store } from './platform';
import { SHORTCUTS_KEY, Shortcuts } from './shortcuts';

export interface Command {
  id: string;
  label: string;
  /** Menu to show the command in, e.g. "Edit" or "Add-ons". */
  menu?: string;
  /** Like "Mod+G" (Mod = Cmd on Mac, Ctrl elsewhere), "Shift+Z", "Delete". */
  shortcut?: string;
  run: () => void | Promise<void>;
  enabled?: () => boolean;
  /** Visual separator before this item in its menu. */
  separatorBefore?: boolean;
  /** Also show in the right-click menu when enabled. */
  context?: boolean;
  /** A label that follows the state, e.g. "Undo Push/Pull" or "Hide Grid". */
  dynamicLabel?: () => string;
  /** Items of a submenu (e.g. Open Recent). The command itself is then just the parent. */
  submenu?: () => { label: string; run: () => void; enabled?: boolean; separatorBefore?: boolean }[];
}

export interface Selection {
  faces: Set<number>;
  edges: Set<string>;
  groups: Set<number>;
}

type AppEvent = 'selection' | 'tool' | 'context' | 'change' | 'vcb' | 'hint' | 'commands' | 'rename' | 'settings' | 'mode';

/** A plane to draw on that isn't the ground or a face (world space). u, v and n are square to each other. */
export interface DrawPlane {
  origin: THREE.Vector3;
  u: THREE.Vector3;
  v: THREE.Vector3;
  n: THREE.Vector3;
}
/** Tools that draw on the drawing plane when one is set. */
const PLANE_TOOLS = new Set(['line', 'arc', 'arc3', 'rect', 'circle', 'polygon']);

export { isMac } from './os';
import { isMac, os } from './os';

/**
 * Ties the document, viewport, tools and commands together.
 * Add-ons get at this through the API in src/plugins/api.ts rather than directly.
 */
export class App {
  readonly doc = new WorkbenchDocument();
  readonly vp: Viewport;
  readonly nav: Navigation;
  readonly tools = new Map<string, Tool>();
  readonly commands = new Map<string, Command>();
  tool: Tool | null = null;
  private previousToolId = 'select';
  contextId = 0;
  selection: Selection = { faces: new Set(), edges: new Set(), groups: new Set() };
  hoverFace: { groupId: number; faceId: number } | null = null;
  hoverGroup: number | null = null;
  xray = false;
  vcbText = '';
  vcbLabel = 'Measurements';
  vcbValue = '';
  hint = '';
  fileName = 'Untitled';
  private listeners = new Map<AppEvent, Set<() => void>>();
  private navActive = false;
  private navDown: { x: number; y: number; button: number } | null = null;
  private marker: HTMLDivElement;
  private markerLabel: HTMLDivElement;
  private lastPointer = { x: 0, y: 0 };
  /** Paint colour used by the paint tool. */
  paintColor = '#c8a26b';

  constructor(readonly container: HTMLElement) {
    this.vp = new Viewport(container);
    this.nav = new Navigation(this.vp, (x, y) => this.vp.raycastFaces(this.vp.ray(x, y))?.point ?? null);
    this.nav.onChange = () => this.repositionMarker();

    this.marker = document.createElement('div');
    this.marker.className = 'snap-marker';
    this.markerLabel = document.createElement('div');
    this.markerLabel.className = 'snap-label';
    container.append(this.marker, this.markerLabel);

    this.doc.onChange(() => {
      this.checkIsolation();
      this.syncComponents();
      // syncing can move geometry in other copies after the change was committed
      this.doc.refreshDimensions();
      this.pruneSelection();
      this.refresh();
      this.emit('change');
    });
    this.bindInput();
  }

  // ---------- events ----------

  on(ev: AppEvent, fn: () => void): () => void {
    if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
    this.listeners.get(ev)!.add(fn);
    return () => this.listeners.get(ev)!.delete(fn);
  }

  emit(ev: AppEvent): void {
    for (const fn of this.listeners.get(ev) ?? []) fn();
  }

  // ---------- context & selection ----------

  get context(): Group {
    return this.doc.findGroup(this.contextId) ?? this.doc.root;
  }

  enterGroup(id: number): void {
    const g = this.doc.findGroup(id);
    const lock = g && this.doc.lockOn(g, false);
    if (lock) return this.sayLocked(lock);
    this.contextId = id;
    this.clearSelection();
    this.refresh();
    this.emit('context');
  }

  exitGroup(): void {
    const parent = this.context.parent;
    if (!parent) return;
    const was = this.context.id;
    this.contextId = parent.id;
    this.clearSelection(false);
    this.selection.groups.add(was);
    this.refresh();
    this.emit('context');
    this.emit('selection');
  }

  clearSelection(emit = true): void {
    this.selection = { faces: new Set(), edges: new Set(), groups: new Set() };
    this.selectedItems = new Set();
    if (emit) {
      this.refresh();
      this.emit('selection');
    }
  }

  selectionEmpty(): boolean {
    const s = this.selection;
    return !s.faces.size && !s.edges.size && !s.groups.size && !this.selectedItems.size;
  }

  selectedGroups(): Group[] {
    return [...this.selection.groups].map((id) => this.doc.findGroup(id)).filter((g): g is Group => !!g);
  }

  /** Tell the user why something can't be changed. */
  sayLocked(tag: string): void {
    this.toast(`${tag} is locked. Unlock it in the Tags panel to change its parts.`);
  }

  /** Visible: not hidden, on a visible tag, and not left out by Isolate. */
  isShown(g: Group): boolean {
    return this.doc.isGroupShown(g) && !this.isolation?.hidden.has(g.id);
  }

  // ---------- isolate ----------

  /** What Isolate put out of sight: whole parts, and the loose geometry (`shells`) of the groups around the isolated ones. */
  private isolation: { hidden: Set<number>; shells: Map<number, number> } | null = null;

  get isolated(): boolean {
    return !!this.isolation;
  }

  /** Show only these parts until called with null. A way of looking: not saved, and not an undo step. */
  isolate(ids: Iterable<number> | null): void {
    const keep = new Set<number>();
    const shells = new Map<number, number>();
    for (const id of ids ?? []) {
      const g = this.doc.findGroup(id);
      if (!g || g === this.doc.root) continue;
      for (const d of g.walk()) keep.add(d.id);
      for (let p = g.parent; p; p = p.parent) shells.set(p.id, p.mesh.nextId);
    }
    if (!keep.size && !this.isolation) return;
    for (const id of keep) shells.delete(id);
    const hidden = new Set([...this.doc.root.walk()].map((g) => g.id).filter((id) => !keep.has(id) && !shells.has(id)));
    this.isolation = keep.size ? { hidden, shells } : null;
    setIsolatedOut(new Set(this.isolation ? [...hidden, ...shells.keys()] : []));
    this.pruneSelection();
    this.refresh();
    this.emit('mode');
    this.emit('selection');
  }

  /** Drawing into geometry that isolation hides would be invisible work, so show everything again. */
  private checkIsolation(): void {
    if (!this.isolation) return;
    for (const [id, was] of this.isolation.shells) {
      if (this.doc.findGroup(id)?.mesh.nextId === was) continue;
      this.isolate(null);
      this.toast('Showing everything again, because you changed something outside the isolated parts.');
      return;
    }
  }

  // ---------- drawing plane ----------

  drawPlane: DrawPlane | null = null;

  /** Draw on this plane (null: back to the ground and faces). Not saved with the model. */
  setDrawPlane(p: { origin: THREE.Vector3; n: THREE.Vector3; u: THREE.Vector3 } | null): void {
    if (p) {
      const n = p.n.clone().normalize();
      const u = p.u.clone().addScaledVector(n, -p.u.dot(n)).normalize();
      this.drawPlane = { origin: p.origin.clone(), n, u, v: n.clone().cross(u) };
    } else this.drawPlane = null;
    this.vp.showPlane(this.drawPlane, this.sectionSize());
    this.emit('mode');
  }

  /** Forget ways of looking and drawing that belong to the model being closed. */
  resetModes(): void {
    this.isolate(null);
    this.setDrawPlane(null);
  }

  setSelection(sel: { faces?: Iterable<number>; edges?: Iterable<string>; groups?: Iterable<number>; items?: Iterable<number> }): void {
    this.selection = {
      faces: new Set(sel.faces ?? []),
      edges: new Set(sel.edges ?? []),
      // parts on a locked tag can't be selected, so nothing that works on the selection can change them
      groups: new Set([...(sel.groups ?? [])].filter((id) => {
        const g = this.doc.findGroup(id);
        return g && !this.doc.lockOn(g);
      })),
    };
    const locked = new Set([...this.doc.dimensions, ...this.doc.notes].filter((x) => this.doc.isTagLocked(x.tag)).map((x) => x.id));
    this.selectedItems = new Set([...(sel.items ?? [])].filter((id) => !locked.has(id)));
    this.refresh();
    this.emit('selection');
  }

  private pruneSelection(): void {
    const was = this.contextId;
    if (!this.doc.findGroup(this.contextId)) this.contextId = 0;
    // a group that was just locked can't stay open for editing
    while (this.context.parent && this.doc.lockOn(this.context, false)) this.contextId = this.context.parent.id;
    const ctx = this.context;
    if (was !== this.contextId) {
      this.selection = { faces: new Set(), edges: new Set(), groups: new Set() };
      this.emit('context');
    }
    const edges = ctx.mesh.allEdges();
    for (const id of [...this.selection.faces]) if (!ctx.mesh.faces.has(id)) this.selection.faces.delete(id);
    for (const k of [...this.selection.edges]) if (!edges.has(k)) this.selection.edges.delete(k);
    // a group hidden directly, by its tag or by a scene switch can't stay selected, or edits would hit invisible parts
    for (const id of [...this.selection.groups]) {
      const g = ctx.children.find((c) => c.id === id);
      if (!g || !this.isShown(g) || this.doc.lockOn(g)) this.selection.groups.delete(id);
    }
    const items = new Set([...this.doc.guides, ...this.doc.dimensions, ...this.doc.sections, ...this.doc.notes].map((x) => x.id));
    for (const x of [...this.doc.dimensions, ...this.doc.notes]) if (this.doc.isTagLocked(x.tag)) items.delete(x.id);
    for (const id of [...this.selectedItems]) if (!items.has(id)) this.selectedItems.delete(id);
  }

  /** While editing inside a component instance, mirror the edit into every other instance. */
  syncComponents(): void {
    for (let g: Group | null = this.doc.findGroup(this.contextId) ?? null; g; g = g.parent) if (g.componentId != null) this.doc.syncComponent(g);
  }

  /** Which selectable thing in the current context a group's geometry belongs to. */
  entityFor(g: Group): { kind: 'raw' } | { kind: 'group'; group: Group } | null {
    const ctx = this.context;
    if (g === ctx) return { kind: 'raw' };
    for (let p: Group | null = g; p; p = p.parent) if (p.parent === ctx) return { kind: 'group', group: p };
    return null;
  }

  /** A guide, dimension or section plane near the cursor (these live at model level). */
  pickItem(x: number, y: number, px = 6): number | null {
    const mouse = new THREE.Vector2(x, y);
    let best: { d: number; id: number } | null = null;
    const consider = (id: number, a: THREE.Vector3, b: THREE.Vector3) => {
      const sa = this.vp.project(a);
      const sb = this.vp.project(b);
      if (sa.behind && sb.behind) return;
      const A = new THREE.Vector2(sa.x, sa.y);
      const AB = new THREE.Vector2(sb.x, sb.y).sub(A);
      const t = Math.max(0, Math.min(1, mouse.clone().sub(A).dot(AB) / Math.max(AB.lengthSq(), 1e-9)));
      const d = A.add(AB.multiplyScalar(t)).distanceTo(mouse);
      if (d < px && (!best || d < best.d)) best = { d, id };
    };
    for (const g of this.guideList()) {
      if (g.dir) {
        // clip the infinite guide to a long segment around the camera target
        const t = this.vp.target.clone().sub(g.point).dot(g.dir);
        const c = g.point.clone().add(g.dir.clone().multiplyScalar(t));
        const span = this.vp.persp.position.distanceTo(this.vp.target) * 4;
        consider(g.id, c.clone().addScaledVector(g.dir, -span), c.clone().addScaledVector(g.dir, span));
      } else consider(g.id, g.point, g.point);
    }
    for (const n of this.doc.notes) {
      if (!this.doc.isTagVisible(n.tag ?? '')) continue;
      const p = new THREE.Vector3(...n.point);
      consider(n.id, p, p.clone().add(new THREE.Vector3(...(n.offset ?? [0, 0, 0]))));
    }
    for (const d of this.doc.dimensions) {
      if (!this.doc.isTagVisible(d.tag ?? '')) continue;
      const a = new THREE.Vector3(...d.a).add(new THREE.Vector3(...d.offset));
      const b = new THREE.Vector3(...d.b).add(new THREE.Vector3(...d.offset));
      consider(d.id, a, b);
    }
    // dimension labels are HTML; hit-test them directly
    const r = this.vp.dom.getBoundingClientRect();
    for (const el of this.container.querySelectorAll<HTMLElement>('.dim-label')) {
      const b = el.getBoundingClientRect();
      const cx = x + r.left;
      const cy = y + r.top;
      if (cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom) return Number(el.dataset.id);
    }
    if (this.showSectionPlanes) {
      for (const s of this.doc.sections) {
        const p = new THREE.Vector3(...s.point);
        const n = new THREE.Vector3(...s.normal);
        const ref = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
        const size = this.sectionSize();
        const u = new THREE.Vector3().crossVectors(ref, n).normalize().multiplyScalar(size);
        const v = new THREE.Vector3().crossVectors(n, u).normalize().multiplyScalar(size);
        const c = [u.clone().negate().sub(v), u.clone().sub(v), u.clone().add(v), u.clone().negate().add(v)].map((o) => p.clone().add(o));
        for (let i = 0; i < 4; i++) consider(s.id, c[i], c[(i + 1) % 4]);
      }
    }
    return (best as { d: number; id: number } | null)?.id ?? null;
  }

  /** Nearest edge of the active context within a few pixels of the cursor. */
  pickEdge(x: number, y: number, px = 6): string | null {
    const ctx = this.context;
    if (isHidden(ctx)) return null;
    const m = ctx.worldMatrix();
    let best: { d: number; key: string } | null = null;
    const ray = this.vp.ray(x, y);
    const faceHit = this.vp.raycastFaces(ray);
    const maxDepth = faceHit ? faceHit.distance + this.vp.worldPerPixel(faceHit.point) * 4 : Infinity;
    for (const [key, [a, b]] of ctx.mesh.allEdges()) {
      const wa = ctx.mesh.v(a).clone().applyMatrix4(m);
      const wb = ctx.mesh.v(b).clone().applyMatrix4(m);
      const sa = this.vp.project(wa);
      const sb = this.vp.project(wb);
      if (sa.behind || sb.behind) continue;
      const A = new THREE.Vector2(sa.x, sa.y);
      const AB = new THREE.Vector2(sb.x, sb.y).sub(A);
      const t = Math.max(0, Math.min(1, new THREE.Vector2(x, y).sub(A).dot(AB) / Math.max(AB.lengthSq(), 1e-9)));
      const d = A.clone().add(AB.clone().multiplyScalar(t)).distanceTo(new THREE.Vector2(x, y));
      if (d >= px || (best && d >= best.d)) continue;
      // the point on the edge under the cursor; halfway along it on screen is not halfway in space
      const dir = wb.clone().sub(wa);
      const near = wa.clone().addScaledVector(dir, Math.max(0, Math.min(1, closestParamOnLine(wa, dir, ray.origin, ray.direction))));
      if (near.distanceTo(ray.origin) <= maxDepth) best = { d, key };
    }
    return best?.key ?? null;
  }

  // ---------- coordinates ----------

  toLocal(p: THREE.Vector3): THREE.Vector3 {
    return p.clone().applyMatrix4(this.context.worldMatrix().invert());
  }

  dirToLocal(d: THREE.Vector3): THREE.Vector3 {
    const m = new THREE.Matrix3().setFromMatrix4(this.context.worldMatrix().invert());
    return d.clone().applyMatrix3(m);
  }

  toWorld(p: THREE.Vector3, g: Group = this.context): THREE.Vector3 {
    return p.clone().applyMatrix4(g.worldMatrix());
  }

  // ---------- inference & feedback ----------

  /** Shift-lock: the direction locked while Shift is held. */
  shiftLock: THREE.Vector3 | null = null;
  lastInference: Inference | null = null;
  lastInferenceFrom: THREE.Vector3 | null = null;
  /** Selected guides, dimensions and section planes (by id). */
  selectedItems = new Set<number>();

  infer(e: { x: number; y: number }, opts: InferOptions = {}): Inference {
    const o: InferOptions = { ...opts, guides: this.guideList() };
    if (this.shiftLock && o.from && !o.lockAxis && !o.lockDir) o.lockDir = this.shiftLock;
    const dp = this.drawPlane;
    if (dp && this.tool && PLANE_TOOLS.has(this.tool.id)) {
      // an axis or Shift lock deliberately leaves the plane; everything else stays on it
      if (!o.plane && !(o.from && (o.lockAxis || o.lockDir))) o.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(dp.n, o.from ?? dp.origin);
      if (o.plane && Math.abs(o.plane.normal.dot(dp.n)) > 0.9999) o.planeAxes = [dp.u, dp.v];
    }
    const r = infer(e.x, e.y, this.doc.root, this.vp, o);
    this.lastInference = r;
    this.lastInferenceFrom = o.from ?? null;
    return r;
  }

  guideList(): { point: THREE.Vector3; dir?: THREE.Vector3; id: number }[] {
    return this.doc.guides.map((g) => ({ id: g.id, point: new THREE.Vector3(...g.point), dir: g.dir ? new THREE.Vector3(...g.dir) : undefined }));
  }

  private markerPoint: THREE.Vector3 | null = null;

  showInference(inf: Inference | null): void {
    this.vp.setInferenceGuide(inf?.guide ?? null);
    this.markerPoint = inf && inf.kind !== 'free' ? inf.point.clone() : null;
    if (!inf || !this.markerPoint) {
      this.marker.style.display = 'none';
      this.markerLabel.style.display = 'none';
      return;
    }
    this.marker.dataset.kind = inf.kind;
    this.marker.style.setProperty('--c', inf.color);
    this.markerLabel.textContent = inf.label;
    this.markerLabel.style.display = inf.label ? 'block' : 'none';
    this.repositionMarker();
  }

  private repositionMarker(): void {
    if (!this.markerPoint) return;
    const s = this.vp.project(this.markerPoint);
    if (s.behind) {
      this.marker.style.display = 'none';
      return;
    }
    this.marker.style.display = 'block';
    this.marker.style.transform = `translate(${s.x}px, ${s.y}px)`;
    this.markerLabel.style.transform = `translate(${this.lastPointer.x + 16}px, ${this.lastPointer.y + 18}px)`;
  }

  setHint(text: string): void {
    this.hint = text;
    this.emit('hint');
  }

  /** Show a value in the measurements box (e.g. the current length while drawing). */
  setVCB(value: string, label?: string): void {
    this.vcbValue = value;
    if (label) this.vcbLabel = label;
    this.emit('vcb');
  }

  fmt(inches: number): string {
    return formatLength(inches, this.doc.units);
  }

  // ---------- rendering ----------

  refresh(): void {
    setHiddenTags(new Set(this.doc.tags.filter((t) => !t.visible).map((t) => t.name)));
    this.vp.rebuild({
      root: this.doc.root,
      context: this.context,
      selectedFaces: this.selection.faces,
      selectedEdges: this.selection.edges,
      selectedGroups: this.selection.groups,
      hoverFace: this.hoverFace,
      hoverGroup: this.hoverGroup,
      xray: this.xray,
      guides: this.guideList(),
      dimensions: this.doc.dimensions.filter((d) => this.doc.isTagVisible(d.tag ?? '')).map((d) => {
        const a = new THREE.Vector3(...d.a);
        const b = new THREE.Vector3(...d.b);
        return { id: d.id, a, b, offset: new THREE.Vector3(...d.offset), text: (d.detached ? '⚠ ' : '') + dimensionText(d, this.fmt(a.distanceTo(b))), detached: !!d.detached };
      }),
      notes: this.doc.notes.filter((n) => this.doc.isTagVisible(n.tag ?? '')).map((n) => ({ id: n.id, text: (n.detached ? '⚠ ' : '') + n.text, point: new THREE.Vector3(...n.point), offset: new THREE.Vector3(...(n.offset ?? [0, 0, 0])), detached: !!n.detached })),
      materials: this.doc.materials,
      images: this.doc.images,
      section: (() => {
        const s = this.doc.sections.find((x) => x.active);
        return s ? { point: new THREE.Vector3(...s.point), normal: new THREE.Vector3(...s.normal) } : null;
      })(),
      sectionOutlines: this.showSectionPlanes
        ? this.doc.sections.map((x) => ({ id: x.id, active: x.active, point: new THREE.Vector3(...x.point), normal: new THREE.Vector3(...x.normal) }))
        : [],
      selectedItems: this.selectedItems,
      sectionSize: this.sectionSize(),
    });
  }

  showSectionPlanes = true;

  sectionSize(): number {
    const b = this.modelBounds();
    if (b.isEmpty()) return 30;
    return Math.max(12, b.getSize(new THREE.Vector3()).length() * 0.6);
  }

  /**
   * A change previewed live while the mouse moves. Each `apply` starts from the state at
   * `live()` time, so tools can recompute from scratch on every pointer move.
   */
  live(label: string) {
    const tx = this.doc.begin(label);
    let applied = false;
    return {
      apply: (fn: () => void) => {
        this.doc.restore(tx.snapshot);
        fn();
        this.syncComponents();
        this.doc.refreshDimensions(); // attached dimensions follow the drag, not just the release
        applied = true;
        this.pruneSelection();
        this.refresh();
      },
      commit: () => {
        if (applied) tx.commit();
      },
      cancel: () => {
        tx.cancel();
      },
    };
  }

  // ---------- tools ----------

  registerTool(tool: Tool): void {
    this.tools.set(tool.id, tool);
    this.shortcuts.apply();
    this.emit('tool');
  }

  setTool(id: string): void {
    const next = this.tools.get(id);
    if (!next) return;
    if (this.tool?.id !== id && this.tool && !this.tool.navigation) this.previousToolId = this.tool.id;
    this.tool?.deactivate?.(this);
    this.vp.clearOverlay();
    this.showInference(null);
    this.hoverFace = null;
    this.hoverGroup = null;
    this.vcbText = '';
    this.vcbLabel = next.vcbLabel ?? 'Measurements';
    this.vcbValue = '';
    this.tool = next;
    this.vp.dom.style.cursor = next.cursor ?? 'crosshair';
    this.setHint(next.hint ?? '');
    next.activate?.(this);
    this.refresh();
    this.emit('tool');
    this.emit('vcb');
  }

  /** Return to the last drawing/editing tool (used after orbit/pan). */
  previousTool(): void {
    this.setTool(this.previousToolId);
  }

  // ---------- commands ----------

  /** The user's keyboard shortcuts. Read `shortcut` on a tool or command for the keys in force. */
  readonly shortcuts: Shortcuts = new Shortcuts(this, os, store, () => this.emit('tool'));

  registerCommand(cmd: Command): void {
    this.commands.set(cmd.id, cmd);
    this.shortcuts.apply();
    this.emit('commands');
  }

  private lastRun = { id: '', t: 0 };

  runCommand(id: string): void {
    // the native menu and the page can both see the same key press; run it once
    const now = performance.now();
    if (this.lastRun.id === id && now - this.lastRun.t < 150) return;
    this.lastRun = { id, t: now };
    const c = this.commands.get(id);
    if (!c || (c.enabled && !c.enabled())) return;
    Promise.resolve(c.run()).catch((err) => this.toast(String(err?.message ?? err), 'error'));
  }

  toast(message: string, kind: 'info' | 'error' = 'info', action?: { label: string; run: () => void }): void {
    const host = document.querySelector('.toasts') ?? document.body;
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    if (action) {
      const b = document.createElement('button');
      b.textContent = action.label;
      b.onclick = () => {
        action.run();
        el.remove();
      };
      el.append(b);
    }
    host.append(el);
    setTimeout(() => el.remove(), action ? 9000 : 3500);
  }

  // ---------- input ----------

  private toolEvent(e: PointerEvent | MouseEvent): ToolEvent {
    const r = this.vp.dom.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    return { x, y, ray: this.vp.ray(x, y), button: e.button, shift: e.shiftKey, copy: isMac ? e.altKey : e.ctrlKey || e.altKey, native: e };
  }

  private bindInput(): void {
    const dom = this.vp.dom;
    dom.addEventListener('pointerdown', (e) => {
      dom.setPointerCapture(e.pointerId);
      (document.activeElement as HTMLElement | null)?.blur?.();
      const te = this.toolEvent(e);
      const mode = this.nav.wantsPointer(e, this.tool?.navigation ?? null);
      if (mode) {
        this.navActive = true;
        this.navDown = { x: e.clientX, y: e.clientY, button: pressedButton(e) };
        this.nav.start(mode, te.x, te.y);
        return;
      }
      if (e.button === 0) this.tool?.pointerDown?.(te, this);
    });
    dom.addEventListener('pointermove', (e) => {
      const te = this.toolEvent(e);
      this.lastPointer = { x: te.x, y: te.y };
      if (this.navActive) {
        this.nav.move(te.x, te.y);
        return;
      }
      this.tool?.pointerMove?.(te, this);
      this.repositionMarker();
    });
    dom.addEventListener('pointerup', (e) => {
      if (this.navActive) {
        this.navActive = false;
        this.nav.end();
        // a right-click without dragging opens the context menu
        const d = this.navDown;
        if (d && d.button === 2 && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) this.contextMenu?.(e.clientX, e.clientY);
        this.navDown = null;
        return;
      }
      if (e.button === 0) this.tool?.pointerUp?.(this.toolEvent(e), this);
    });
    dom.addEventListener('dblclick', (e) => {
      if (e.altKey || pressedButton(e) !== 0) return;
      this.tool?.doubleClick?.(this.toolEvent(e), this);
    });
    dom.addEventListener('pointerleave', () => this.showInference(null));

    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift' && this.shiftLock) {
        this.shiftLock = null;
        this.setHint(this.tool?.hint ?? '');
      }
      this.tool?.keyUp?.(e, this);
    });
    window.addEventListener('blur', () => (this.shiftLock = null));
    window.addEventListener('storage', (e) => {
      if (e.key === SHORTCUTS_KEY) this.shortcuts.reload();
    });
  }

  /** Match a keyboard event against a shortcut string like "Mod+Shift+Z". */
  static matches(e: KeyboardEvent, shortcut: string): boolean {
    const parts = shortcut.split('+');
    let key = parts.pop()!.toLowerCase();
    if (key === '' && shortcut.endsWith('+')) key = '+';
    const mods = new Set(parts.map((p) => p.toLowerCase()));
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mods.has('mod') !== mod) return false;
    if (mods.has('shift') !== e.shiftKey) return false;
    if (mods.has('alt') !== e.altKey) return false;
    if (isMac) {
      if (mods.has('ctrl') !== e.ctrlKey) return false;
      if (!mods.has('mod') && e.metaKey) return false;
    } else if (!mods.has('mod') && e.ctrlKey) return false;
    const k = e.key.toLowerCase();
    if (key === 'delete') return k === 'delete' || k === 'backspace';
    if (k === key) return true;
    // On AZERTY and the like the letter typed decides, not where the key sits
    if (/^[a-z]$/.test(k)) return false;
    const codes: Record<string, string> = {
      '/': 'slash', ',': 'comma', '.': 'period', '?': 'slash', '-': 'minus', '=': 'equal', ';': 'semicolon', "'": 'quote',
      '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', '`': 'backquote', space: 'space',
    };
    const code = e.code.toLowerCase();
    return code === codes[key] || code === `key${key}` || code === `digit${key}` || code === `numpad${key}`;
  }

  /** Run the command or pick the tool that has these keys. */
  private runShortcut(e: KeyboardEvent): boolean {
    for (const c of this.commands.values()) {
      if (c.shortcut && App.matches(e, c.shortcut)) {
        e.preventDefault();
        this.runCommand(c.id);
        return true;
      }
    }
    for (const t of this.tools.values()) {
      if (t.shortcut && App.matches(e, t.shortcut)) {
        e.preventDefault();
        this.setTool(t.id);
        return true;
      }
    }
    return false;
  }

  private onKeyDown(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('.modal-backdrop')) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;

    // A bare modifier press (e.g. tapping Ctrl/Option to toggle copy) goes to the tool.
    if (['Control', 'Alt', 'Meta', 'Shift'].includes(e.key)) {
      if (e.repeat) return;
      // on a Mac, Control is half of a Control-click, not a way to toggle Copy (that is Option)
      if (isMac && e.key === 'Control') return;
      if (e.key === 'Shift') this.startShiftLock();
      this.tool?.keyDown?.(e, this);
      return;
    }

    // Commands with modifiers first (undo, save, group...)
    if (mod) {
      this.runShortcut(e);
      return;
    }

    // Shift+F10 or the Menu key opens the context menu at the pointer (Windows convention)
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const r = this.vp.dom.getBoundingClientRect();
      this.contextMenu?.(r.left + this.lastPointer.x, r.top + this.lastPointer.y);
      return;
    }

    if (this.tool?.keyDown?.(e, this)) {
      e.preventDefault();
      return;
    }

    // Ctrl (on a Mac) and Alt combinations never type a measurement
    if ((e.ctrlKey || e.altKey) && this.runShortcut(e)) return;

    // Measurements box typing
    if (e.key === 'Enter') {
      if (this.vcbText) {
        const text = this.vcbText;
        this.vcbText = '';
        const ok = this.tool?.vcb?.(text, this) ?? false;
        if (!ok) this.toast(`"${text}" isn't a value this tool can use`, 'error');
        this.emit('vcb');
        e.preventDefault();
      }
      return;
    }
    if (e.key === 'Backspace' && this.vcbText) {
      this.vcbText = this.vcbText.slice(0, -1);
      this.emit('vcb');
      e.preventDefault();
      return;
    }
    const typing = this.vcbText.length > 0;
    if (e.key.length === 1 && (typing || /[0-9.\-/'",<*x]/.test(e.key))) {
      this.vcbText += e.key;
      this.emit('vcb');
      e.preventDefault();
      return;
    }

    if (e.key === 'Escape') {
      if (this.vcbText) {
        this.vcbText = '';
        this.emit('vcb');
        return;
      }
      if (this.tool?.cancel) this.tool.cancel(this);
      else this.escapeDefault();
      return;
    }

    this.runShortcut(e);
  }

  /** Holding Shift locks the direction of the current inference (axis, parallel, or towards a point). */
  private startShiftLock(): void {
    const inf = this.lastInference;
    const from = this.lastInferenceFrom;
    if (!inf || !from) return;
    let dir: THREE.Vector3 | null = inf.dir?.clone() ?? null;
    if (!dir && (inf.kind === 'endpoint' || inf.kind === 'midpoint' || inf.kind === 'on-edge')) dir = inf.point.clone().sub(from);
    if (!dir || dir.lengthSq() < 1e-10) return;
    this.shiftLock = dir.normalize();
    this.setHint('Direction locked while Shift is held.');
  }

  /** Set by the file commands: open a model from text (drag and drop, Finder/Explorer). */
  openFileText: (text: string, name: string, path?: string) => Promise<void> = async () => {};
  openFilePath: (path: string) => Promise<void> = async () => {};
  /** Import another format (SketchUp .skp) into the open model. */
  importFile: (name: string, bytes: ArrayBuffer) => Promise<void> = async () => {};
  saveCurrent: () => Promise<void> = async () => {};

  /** Set by the UI: shows the right-click menu. */
  contextMenu: ((clientX: number, clientY: number) => void) | null = null;

  /** What Escape does when the tool has nothing in progress. */
  escapeDefault(): void {
    if (!this.selectionEmpty()) this.clearSelection();
    else if (this.context !== this.doc.root) this.exitGroup();
  }

  // ---------- scenes ----------

  /** Capture the current camera, hidden tags and active section as a scene. */
  captureScene(name: string): import('../core/document').Scene {
    const active = this.doc.sections.find((x) => x.active);
    return {
      name,
      camera: {
        position: this.vp.persp.position.toArray() as [number, number, number],
        target: this.vp.target.toArray() as [number, number, number],
        perspective: this.vp.perspective,
      },
      hiddenTags: this.doc.tags.filter((t) => !t.visible).map((t) => t.name),
      activeSection: active?.id ?? null,
    };
  }

  activeScene = -1;

  /** Go to a scene, animating the camera. Tag and section state switch immediately. */
  goToScene(index: number): void {
    const sc = this.doc.scenes[index];
    if (!sc) return;
    this.activeScene = index;
    this.isolate(null);
    for (const t of this.doc.tags) t.visible = !sc.hiddenTags.includes(t.name);
    for (const s of this.doc.sections) s.active = s.id === sc.activeSection;
    this.pruneSelection();
    this.emit('selection');
    this.vp.perspective = sc.camera.perspective;
    this.refresh();
    this.emit('change');
    const fromP = this.vp.persp.position.clone();
    const fromT = this.vp.target.clone();
    const toP = new THREE.Vector3(...sc.camera.position);
    const toT = new THREE.Vector3(...sc.camera.target);
    const start = performance.now();
    const dur = 450;
    const step = () => {
      const k = Math.min(1, (performance.now() - start) / dur);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.vp.lookAt(fromP.clone().lerp(toP, e), fromT.clone().lerp(toT, e));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Bounds of all visible geometry (for zoom extents). */
  modelBounds(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const g of this.doc.root.walk()) if (!isHidden(g)) box.union(g.mesh.bounds(g.worldMatrix()));
    return box;
  }
}
