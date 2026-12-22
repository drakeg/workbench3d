import * as THREE from 'three';
import type { App } from '../app/app';
import { COLORS } from '../app/viewport';
import { FollowMeError, SweepPath, isLoneFace, pathFromEdges, pathFromFace, pathLength, pathToEdge, sweep } from '../core/followMe';
import type { Mesh } from '../core/mesh';
import { icons } from './icons';
import { Tool, ToolEvent } from './tool';

/**
 * Sweep a profile face along a path. Either select the path first (edges, or a face to go around
 * its outline) and click the profile, or click the profile and then the path.
 */
export class FollowMeTool implements Tool {
  id = 'followme';
  name = 'Follow Me';
  icon = icons.followme;
  vcbLabel = 'Path';
  hint = 'Click a profile face, then click the path to sweep it along. Or select the path (edges, or a face to go around) before starting the tool.';
  private path: SweepPath | null = null;
  /** The face whose outline is the path, which can't also be the profile. */
  private pathFace: number | null = null;
  private contextId = 0;
  private profile: number | null = null;
  private previewKey = '';

  activate(app: App): void {
    this.reset(app);
    const { faces, edges } = app.selection;
    if (!faces.size && !edges.size) return;
    try {
      const mesh = app.context.mesh;
      if (faces.size === 1) {
        const id = [...faces][0];
        this.path = pathFromFace(mesh, mesh.faces.get(id)!);
        this.pathFace = id;
      } else if (!faces.size) this.path = pathFromEdges(mesh, edges);
      if (this.path) app.setHint('Path ready. Click the profile face to sweep along it. Esc to pick a different path.');
    } catch (err) {
      this.fail(app, err);
    }
  }

  private reset(app: App): void {
    this.path = null;
    this.pathFace = null;
    this.profile = null;
    this.previewKey = '';
    this.contextId = app.context.id;
    app.vp.clearOverlay();
    app.setVCB('', 'Path');
    app.setHint(this.hint);
  }

  private fail(app: App, err: unknown): void {
    if (!(err instanceof FollowMeError)) throw err;
    app.toast(err.message);
  }

  private faceAt(e: ToolEvent, app: App): { own: boolean; faceId: number } | null {
    const hit = app.vp.raycastFaces(e.ray, (g) => g === app.context || !!app.entityFor(g));
    return hit ? { own: hit.group === app.context, faceId: hit.faceId } : null;
  }

  /** The path under the cursor once a profile has been picked. */
  private pathAt(e: ToolEvent, app: App): { key: string; path: SweepPath } | null {
    const mesh = app.context.mesh;
    const profile = mesh.faces.get(this.profile!);
    const edge = app.pickEdge(e.x, e.y);
    if (!profile || !edge) return null;
    const keys = pathToEdge(mesh, profile, edge);
    return keys.length ? { key: keys.sort().join(), path: pathFromEdges(mesh, keys) } : null;
  }

  /** Undo, a file open or changing group can remove what was picked. */
  private stale(app: App): boolean {
    return app.context.id !== this.contextId ||
      (this.profile !== null && !app.context.mesh.faces.has(this.profile)) ||
      (this.pathFace !== null && !app.context.mesh.faces.has(this.pathFace));
  }

  private preview(app: App, key: string, profileId: number, path: SweepPath): void {
    if (key === this.previewKey) return;
    this.previewKey = key;
    app.vp.clearOverlay();
    const world = app.context.worldMatrix();
    const line = (pts: THREE.Vector3[]) => pts.flatMap((p) => p.clone().applyMatrix4(world).toArray());
    const P = path.points;
    const run: THREE.Vector3[] = [];
    for (let i = 0; i < P.length - (path.closed ? 0 : 1); i++) run.push(P[i], P[(i + 1) % P.length]);
    app.vp.overlayLines(line(run), COLORS.select, 3);
    app.setVCB(app.fmt(pathLength(path)), 'Path');
    try {
      const mesh = app.context.mesh;
      const solid = sweep(mesh, mesh.faces.get(profileId)!, path);
      app.vp.overlayLines(line([...solid.allEdges().values()].flatMap(([a, b]) => [solid.v(a), solid.v(b)])), COLORS.ink, 1.4);
      app.setHint(this.path ? 'Click to sweep this profile along the path.' : 'Click to sweep the profile along this path.');
    } catch (err) {
      if (!(err instanceof FollowMeError)) throw err;
      app.setHint(err.message);
    }
  }

  private clearPreview(app: App): void {
    if (!this.previewKey) return;
    this.previewKey = '';
    app.vp.clearOverlay();
    app.setVCB('', 'Path');
  }

  pointerMove(e: ToolEvent, app: App): void {
    if (this.stale(app)) this.reset(app);
    if (this.profile === null) {
      const hit = this.faceAt(e, app);
      const face = hit?.own && hit.faceId !== this.pathFace ? hit.faceId : null;
      if (face !== (app.hoverFace?.faceId ?? null)) {
        app.hoverFace = face === null ? null : { groupId: app.context.id, faceId: face };
        app.refresh();
      }
      if (this.path && face !== null) this.preview(app, `f${face}`, face, this.path);
      else this.clearPreview(app);
      return;
    }
    const at = this.pathAt(e, app);
    if (at) this.preview(app, at.key, this.profile, at.path);
    else this.clearPreview(app);
  }

  pointerDown(e: ToolEvent, app: App): void {
    if (this.stale(app)) this.reset(app);
    if (this.profile !== null) {
      const at = this.pathAt(e, app);
      if (at) this.commit(app, this.profile, at.path);
      else app.toast('Click an edge to use as the path, or press Esc to pick another profile.');
      return;
    }
    const hit = this.faceAt(e, app);
    if (!hit) return;
    if (!hit.own) {
      app.toast('That face is inside a group. Double-click the group with the Select tool to edit it.');
      return;
    }
    if (hit.faceId === this.pathFace) {
      app.toast('That face is the path. Click a different face to use as the profile.');
      return;
    }
    if (this.path) return this.commit(app, hit.faceId, this.path);
    this.profile = hit.faceId;
    app.hoverFace = null;
    app.setSelection({ faces: [hit.faceId] });
    app.setHint('Now click the path. On a plain run of lines, any edge picks the whole run.');
  }

  private commit(app: App, faceId: number, path: SweepPath): void {
    const ctx = app.context;
    const face = ctx.mesh.faces.get(faceId)!;
    let solid: Mesh;
    try {
      solid = sweep(ctx.mesh, face, path);
    } catch (err) {
      return this.fail(app, err);
    }
    const group = app.doc.transact('Follow Me', () => {
      const g = app.doc.newGroup('Follow Me');
      g.mesh = solid;
      // a loose profile becomes the sweep; a side of an existing solid is left alone
      if (isLoneFace(ctx.mesh, face)) ctx.mesh.removeEntities([faceId], []);
      ctx.add(g);
      return g;
    });
    app.hoverFace = null;
    this.reset(app);
    app.setSelection({ groups: [group.id] });
  }

  cancel(app: App): void {
    if (this.profile === null && !this.path) return app.escapeDefault();
    this.reset(app);
    app.clearSelection();
  }

  deactivate(app: App): void {
    app.hoverFace = null;
    app.vp.clearOverlay();
  }
}
