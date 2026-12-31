import * as THREE from 'three';
import type { App } from '../app/app';
import { Inference } from '../app/inference';
import { COLORS } from '../app/viewport';
import { icons } from './icons';
import { Tool, ToolEvent } from './tool';

/** The plane of a face, in world space, squared up to the face's longest side. */
export function facePlane(app: App, groupId: number, faceId: number): { origin: THREE.Vector3; n: THREE.Vector3; u: THREE.Vector3 } | null {
  const g = app.doc.findGroup(groupId);
  const f = g?.mesh.faces.get(faceId);
  if (!g || !f) return null;
  const W = g.worldMatrix();
  const pts = g.mesh.loopPoints(f.outer).map((p) => p.clone().applyMatrix4(W));
  const n = g.mesh.normal(f).applyMatrix3(new THREE.Matrix3().getNormalMatrix(W)).normalize();
  const sides = pts.map((p, i) => pts[(i + 1) % pts.length].clone().sub(p));
  return { origin: pts[0], n, u: sides.reduce((a, b) => (b.lengthSq() > a.lengthSq() + 1e-6 ? b : a)) };
}

/** Sets the plane the drawing tools use: a face's, or one through three points or tilted by an angle. */
export class PlaneTool implements Tool {
  id = 'plane';
  name = 'Drawing Plane';
  icon = icons.plane;
  shortcut = '';
  vcbLabel = 'Tilt';
  hint = 'Click a face to draw on its plane anywhere, or click two points along the plane and then a third. After two points you can type a tilt in degrees.';
  private origin: THREE.Vector3 | null = null;
  private second: THREE.Vector3 | null = null;

  activate(): void {
    this.origin = this.second = null;
  }

  private next(e: ToolEvent, app: App): Inference {
    return app.infer(e, { from: this.second ?? this.origin ?? undefined });
  }

  pointerMove(e: ToolEvent, app: App): void {
    const inf = this.next(e, app);
    app.showInference(inf);
    app.vp.clearOverlay();
    if (!this.origin) return;
    const pts = [this.origin, ...(this.second ? [this.second] : []), inf.point];
    app.vp.overlayLines(pts.slice(1).flatMap((p, i) => [...pts[i].toArray(), ...p.toArray()]), COLORS.select, 2, true);
    if (pts.length === 3) app.vp.overlayPolygon(pts, COLORS.select, 0.15);
  }

  pointerDown(e: ToolEvent, app: App): void {
    const inf = this.next(e, app);
    if (!this.origin) {
      if (inf.kind === 'on-face' && inf.group && inf.faceId !== undefined) {
        const p = facePlane(app, inf.group.id, inf.faceId);
        if (p) return this.done(app, p);
      }
      this.origin = inf.point.clone();
      return;
    }
    if (!this.second) {
      if (inf.point.distanceTo(this.origin) > 1e-3) this.second = inf.point.clone();
      return;
    }
    const u = this.second.clone().sub(this.origin).normalize();
    const n = u.clone().cross(inf.point.clone().sub(this.origin));
    if (n.length() < 1e-3) return app.toast('Those three points are in a line. Click a point to one side.');
    if (n.z < -1e-9) n.negate();
    this.done(app, { origin: this.origin, u, n });
  }

  vcb(text: string, app: App): boolean {
    const m = text.trim().match(/^(-?\d*\.?\d+)\s*°?$/);
    if (!m || !this.origin || !this.second) return false;
    const u = this.second.clone().sub(this.origin).normalize();
    // 0° is the plane through the line that is as level as it can be
    const n = new THREE.Vector3(0, 0, 1).addScaledVector(u, -u.z);
    if (n.length() < 1e-6) n.set(1, 0, 0);
    this.done(app, { origin: this.origin, u, n: n.normalize().applyAxisAngle(u, THREE.MathUtils.degToRad(parseFloat(m[1]))) });
    return true;
  }

  private done(app: App, p: { origin: THREE.Vector3; n: THREE.Vector3; u: THREE.Vector3 }): void {
    app.setDrawPlane(p);
    app.setTool('rect');
    app.toast('Drawing tools now draw on this plane.');
  }

  cancel(app: App): void {
    if (!this.origin) return app.escapeDefault();
    this.activate();
    app.vp.clearOverlay();
  }
}
