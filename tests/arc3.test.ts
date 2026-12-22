import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { WorkbenchDocument } from '../src/core/document';
import { arcThrough, circleThrough } from '../src/core/geom';
import { Arc3Tool, ArcTool } from '../src/tools/more';
import type { ToolEvent } from '../src/tools/tool';

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);

describe('three-point arc geometry', () => {
  it('finds the circle through three points in any plane', () => {
    const c = circleThrough(V(3, 0, 1), V(3, 5, 6), V(3, 10, 1))!;
    expect(c.center.distanceTo(V(3, 5, 1))).toBeLessThan(1e-9);
    expect(c.radius).toBeCloseTo(5);
    expect(circleThrough(V(0, 0), V(1, 1), V(5, 5))).toBeNull();
    expect(circleThrough(V(0, 0), V(0, 0), V(5, 5))).toBeNull();
  });

  it('starts, passes through and ends exactly on the given points', () => {
    for (const [a, b, c] of [
      [V(0, 0), V(5, 5), V(10, 0)],
      [V(0, 0), V(5, -5), V(10, 0)],
      [V(0, 0), V(0.2, 1), V(1, 0)],
      [V(5, 0), V(-5, 0), V(0, -5)], // more than half a circle
    ]) {
      const pts = arcThrough(a, b, c, 12)!;
      expect(pts).toHaveLength(13);
      expect(pts[0].equals(a) && pts[12].equals(c)).toBe(true);
      expect(pts.some((p) => p.equals(b))).toBe(true);
      const { center, radius } = circleThrough(a, b, c)!;
      for (const p of pts) expect(p.distanceTo(center)).toBeCloseTo(radius);
      const len = pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]), 0);
      expect(len).toBeLessThan(2 * Math.PI * radius);
      for (let i = 1; i < 13; i++) expect(pts[i].distanceTo(pts[i - 1])).toBeLessThan(radius * 1.2);
    }
  });
});

/** Enough of App to drive a drawing tool with clicks at known points. */
function fakeApp() {
  const doc = new WorkbenchDocument();
  return {
    doc,
    context: doc.root,
    toLocal: (p: THREE.Vector3) => p.clone(),
    infer: (e: { p: THREE.Vector3 }) => ({ point: e.p.clone(), kind: 'ground' }),
    showInference() {}, setVCB() {}, setHint() {}, toast() {}, escapeDefault() {},
    fmt: String,
    vp: { clearOverlay() {}, overlayLines() {} },
  };
}
const at = (x: number, y: number) => ({ p: V(x, y) }) as unknown as ToolEvent;

describe('arc tools with typed values', () => {
  const run = (tool: Arc3Tool | ArcTool, steps: (string | [number, number])[]) => {
    const app = fakeApp();
    tool.activate();
    const ok: boolean[] = [];
    for (const s of steps) {
      if (typeof s === 'string') ok.push(tool.vcb(s, app as never));
      else {
        tool.pointerMove(at(...s), app as never);
        tool.pointerDown(at(...s), app as never);
      }
    }
    return { app, ok, mesh: app.doc.root.mesh, move: (x: number, y: number) => tool.pointerMove(at(x, y), app as never), type: (t: string) => tool.vcb(t, app as never) };
  };

  it('draws from three clicks and undoes in one step', () => {
    const { app, mesh } = run(new Arc3Tool(), [[0, 0], [5, 5], [10, 0]]);
    expect(mesh.lines.size).toBe(12);
    app.doc.undo();
    expect(app.doc.root.mesh.lines.size).toBe(0);
    app.doc.redo();
    expect(app.doc.root.mesh.lines.size).toBe(12);
  });

  it('takes typed distances for the second and end points', () => {
    const r = run(new Arc3Tool(), [[0, 0]]);
    r.move(0, 1);
    expect(r.type('6')).toBe(true);
    r.move(3, 6);
    expect(r.type('8')).toBe(true);
    expect(r.mesh.findVertex(V(0, 6))).toBeDefined();
    expect(r.mesh.findVertex(V(8, 6))).toBeDefined();
    for (const p of r.mesh.verts.values()) expect(p.distanceTo(V(4, 3))).toBeCloseTo(5);
  });

  it('takes a typed radius and segment count', () => {
    const r = run(new Arc3Tool(), [[0, 0], [6, 0]]);
    r.move(9, 4);
    expect(r.type('2r')).toBe(false); // too small to reach both points
    expect(r.type('20s')).toBe(true);
    expect(r.type('5r')).toBe(true);
    expect(r.mesh.lines.size).toBe(20);
    for (const p of r.mesh.verts.values()) expect(p.distanceTo(V(3, 4))).toBeCloseTo(5);
  });

  it('refuses three points in a line and keeps going', () => {
    const r = run(new Arc3Tool(), [[0, 0], [5, 0], [10, 0]]);
    expect(r.mesh.lines.size).toBe(0);
    expect(r.app.doc.canUndo()).toBe(false);
    r.move(5, 5);
    expect(r.type('5')).toBe(true);
    expect(r.mesh.lines.size).toBe(12);
  });

  it('2-point arc accepts a typed chord length', () => {
    const r = run(new ArcTool(), [[0, 0]]);
    r.move(3, 0);
    expect(r.type('10')).toBe(true);
    expect(r.type('5')).toBe(true);
    expect(r.mesh.findVertex(V(10, 0))).toBeDefined();
    expect(r.mesh.lines.size).toBe(12);
  });
});
