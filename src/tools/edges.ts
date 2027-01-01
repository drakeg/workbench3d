import * as THREE from 'three';
import type { App } from '../app/app';
import { COLORS } from '../app/viewport';
import { parseEdgeKey } from '../core/mesh';
import { ShapeError, chamferEdges, cuttableEdges, edgeRun, filletEdges } from '../core/shaping';
import { parseLength } from '../core/units';
import { icons } from './icons';
import { Tool, ToolEvent } from './tool';

/** Fillet and Chamfer: pick an edge (or use the selected ones), then set the size by moving or typing. */
abstract class EdgeShapeTool implements Tool {
  abstract id: string;
  abstract name: string;
  abstract hint: string;
  abstract vcbLabel: string;
  shortcut = '';
  cursor = 'default';
  private op: {
    edges: string[];
    live: ReturnType<App['live']>;
    size: number;
    error: string | null;
    down: { x: number; y: number };
    perPixel: number;
  } | null = null;
  private last: { edges: string[]; revision: number } | null = null;

  protected abstract shape(app: App, edges: string[], size: number): void;

  activate(): void {
    this.op = null;
    this.last = null;
  }

  /** Selected edges, or the edges of selected faces, that this tool can work on. */
  private selected(app: App): string[] {
    const mesh = app.context.mesh;
    const keys = new Set(app.selection.edges);
    if (!keys.size) for (const id of app.selection.faces) for (const k of mesh.faceEdgeKeys(mesh.faces.get(id)!)) keys.add(k);
    return cuttableEdges(mesh, keys);
  }

  private under(e: ToolEvent, app: App): string[] {
    const key = app.pickEdge(e.x, e.y, 9);
    const chosen = this.selected(app);
    if (!key || chosen.includes(key)) return chosen;
    return cuttableEdges(app.context.mesh, edgeRun(app.context.mesh, key));
  }

  private outline(app: App, keys: string[]): void {
    app.vp.clearOverlay();
    const mesh = app.context.mesh;
    const pos = keys.flatMap((k) => parseEdgeKey(k).flatMap((v) => app.toWorld(mesh.v(v)).toArray()));
    app.vp.overlayLines(pos, COLORS.select, 4);
  }

  /** Whole sixteenths or millimetres while moving; typing gives any size. */
  private step(app: App): number {
    return app.doc.units.system === 'metric' ? 1 / 25.4 : 1 / 16;
  }

  pointerMove(e: ToolEvent, app: App): void {
    if (!this.op) return this.outline(app, this.under(e, app));
    const s = this.step(app);
    this.apply(app, Math.round((Math.hypot(e.x - this.op.down.x, e.y - this.op.down.y) * this.op.perPixel) / s) * s);
  }

  private apply(app: App, size: number): void {
    const op = this.op!;
    op.size = size;
    op.error = null;
    app.vp.clearOverlay();
    op.live.apply(() => {
      if (size <= 0) return;
      try {
        this.shape(app, op.edges, size);
      } catch (err) {
        if (!(err instanceof ShapeError)) throw err;
        op.error = err.message;
      }
    });
    app.setHint(op.error ?? this.hint);
    app.setVCB(app.fmt(size));
  }

  pointerDown(e: ToolEvent, app: App): void {
    if (this.op) return void this.finish(app);
    const edges = this.under(e, app);
    if (!edges.length) {
      const hit = app.vp.raycastFaces(e.ray);
      if (hit && hit.group !== app.context) app.toast('That edge is inside a group. Double-click the group with the Select tool to edit it.');
      else if (hit) app.toast('Click an edge where two faces meet, or select edges or a face first.');
      return;
    }
    const mid = app.toWorld(app.context.mesh.v(parseEdgeKey(edges[0])[0]));
    const at = app.vp.raycastFaces(e.ray)?.point ?? mid;
    this.op = { edges, live: app.live(this.name), size: 0, error: null, down: { x: e.x, y: e.y }, perPixel: app.vp.worldPerPixel(at) };
    app.setVCB(app.fmt(0));
  }

  pointerUp(e: ToolEvent, app: App): void {
    if (this.op && Math.hypot(e.x - this.op.down.x, e.y - this.op.down.y) > 6) this.finish(app);
  }

  private finish(app: App): boolean {
    const op = this.op!;
    if (op.error) {
      // stay in the gesture, so another size can be tried
      app.toast(op.error, 'error');
      return false;
    }
    this.op = null;
    app.vp.clearOverlay();
    app.setHint(this.hint);
    if (op.size <= 0) {
      op.live.cancel();
      return false;
    }
    op.live.commit();
    app.clearSelection();
    this.last = { edges: op.edges, revision: app.doc.revision };
    return true;
  }

  vcb(text: string, app: App): boolean {
    if (this.option(text, app)) {
      if (this.op) this.apply(app, this.op.size);
      return true;
    }
    const size = parseLength(text, app.doc.units);
    if (size === null || size <= 0) return false;
    if (this.op) {
      this.apply(app, size);
      this.finish(app);
      return true;
    }
    // typing again straight afterwards changes the size just made
    if (this.last?.revision !== app.doc.revision) return false;
    const { edges } = this.last;
    app.doc.undo();
    this.op = { edges, live: app.live(this.name), size, error: null, down: { x: 0, y: 0 }, perPixel: 0 };
    this.apply(app, size);
    if (!this.finish(app)) {
      this.op?.live.cancel();
      this.op = null;
      app.doc.redo();
      this.last = { edges, revision: app.doc.revision };
    }
    return true;
  }

  protected option(_text: string, _app: App): boolean {
    return false;
  }

  cancel(app: App): void {
    if (!this.op) return app.escapeDefault();
    this.op.live.cancel();
    this.op = null;
    app.vp.clearOverlay();
    app.setHint(this.hint);
    app.setVCB('');
  }

  deactivate(app: App): void {
    if (this.op) this.cancel(app);
  }
}

export class FilletTool extends EdgeShapeTool {
  id = 'fillet';
  name = 'Fillet';
  icon = icons.fillet;
  vcbLabel = 'Radius';
  hint = 'Click an edge (or select edges or a face first), then move to set the radius and click. Type a radius and press Enter, or "8s" for the number of segments.';
  segments = 6;

  protected shape(app: App, edges: string[], size: number): void {
    filletEdges(app.context.mesh, edges, size, this.segments);
  }

  protected override option(text: string, app: App): boolean {
    const m = text.trim().match(/^(\d+)\s*s$/i);
    if (!m) return false;
    this.segments = THREE.MathUtils.clamp(parseInt(m[1], 10), 1, 48);
    app.setHint(`${this.segments} segments. ${this.hint}`);
    return true;
  }
}

export class ChamferTool extends EdgeShapeTool {
  id = 'chamfer';
  name = 'Chamfer';
  icon = icons.chamfer;
  vcbLabel = 'Setback';
  hint = 'Click an edge (or select edges or a face first), then move to set how far in the cut goes on each face and click. Type a size and press Enter.';

  protected shape(app: App, edges: string[], size: number): void {
    chamferEdges(app.context.mesh, edges, size);
  }
}
