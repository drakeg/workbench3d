import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { WorkbenchDocument } from '../src/core/document';
import { ScaleTool } from '../src/tools/more';

/** Just enough of App for the Scale tool to compute and draw its grips. */
function fakeApp() {
  const doc = new WorkbenchDocument();
  const listeners = new Map<string, Set<() => void>>();
  const app = {
    doc,
    selection: { faces: new Set<number>(), edges: new Set<string>(), groups: new Set<number>() },
    get context() {
      return doc.root;
    },
    selectedGroups() {
      return [...app.selection.groups].map((id) => doc.findGroup(id)!).filter(Boolean);
    },
    on(ev: string, fn: () => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
      return () => listeners.get(ev)!.delete(fn);
    },
    emit(ev: string) {
      for (const fn of listeners.get(ev) ?? []) fn();
    },
    select(ids: number[]) {
      app.selection.groups = new Set(ids);
      app.emit('selection');
    },
    listenerCount: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    setHint() {},
    vp: { clearOverlay() {}, overlayLines() {}, worldPerPixel: () => 0.01 },
  };
  return app;
}

function box(doc: WorkbenchDocument, name: string, x: number) {
  return doc.transact('Add', () => {
    const g = doc.newGroup(name);
    const m = g.mesh;
    const pts = [
      [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    ].map(([a, b, c]) => m.newVertex(new THREE.Vector3(a + x, b, c)));
    m.addFace(pts);
    doc.root.add(g);
    return g.id;
  });
}

const center = (t: ScaleTool) => (t as unknown as { box: { center: THREE.Vector3 } | null }).box?.center;

describe('WB-020 Scale tool follows the selection', () => {
  it('recomputes its grips when the selection changes while the tool is active', () => {
    const app = fakeApp();
    const a = box(app.doc, 'A', 0);
    const b = box(app.doc, 'B', 10);
    app.selection.groups = new Set([a]);
    const tool = new ScaleTool();
    tool.activate(app as never);
    expect(center(tool)!.x).toBeCloseTo(0.5);
    app.select([b]);
    expect(center(tool)!.x).toBeCloseTo(10.5);
    app.select([]);
    expect(center(tool)).toBeUndefined();
  });

  it('stops listening when the tool is put away', () => {
    const app = fakeApp();
    const tool = new ScaleTool();
    tool.activate(app as never);
    expect(app.listenerCount()).toBe(2);
    tool.deactivate(app as never);
    expect(app.listenerCount()).toBe(0);
  });
});
