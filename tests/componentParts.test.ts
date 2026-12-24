import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Matrix4, Vector3 } from 'three';
import { WorkbenchDocument } from '../src/core/document';
import { insertCabinetDemo } from '../src/core/sampleCabinet';
import { collectRows } from '../addons/cutlist';

const rowsOf = (doc: WorkbenchDocument) => collectRows({ doc, THREE } as never);

describe('WB-021: repeated cabinet parts are component copies', () => {
  it('makes both sides one component, and top and bottom another', () => {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Demo', () => insertCabinetDemo(doc));
    const by = (n: string) => cab.children.find((g) => g.name === n)!;
    expect(by('Left side').componentId).not.toBeNull();
    expect(by('Left side').componentId).toBe(by('Right side').componentId);
    expect(by('Top').componentId).toBe(by('Bottom').componentId);
    expect(by('Top').componentId).not.toBe(by('Left side').componentId);
    expect(by('Back').componentId).toBeNull();
    expect(doc.component(by('Left side').componentId)?.name).toBe('Side');
    expect(doc.component(by('Top').componentId)?.name).toBe('Top and bottom');
  });

  it('editing one side edits its twin', () => {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Demo', () => insertCabinetDemo(doc));
    const left = cab.children.find((g) => g.name === 'Left side')!;
    const right = cab.children.find((g) => g.name === 'Right side')!;
    const top = [...left.mesh.faces.values()].find((f) => left.mesh.normal(f).z > 0.9)!;
    doc.transact('Taller', () => {
      left.mesh.pushPull(top.id, 2);
      doc.syncComponent(left);
    });
    expect(right.localBounds().getSize(new Vector3()).z).toBeCloseTo(32);
  });

  it('the cut list counts component copies on one line under the component name', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Demo', () => insertCabinetDemo(doc));
    const rows = rowsOf(doc);
    const side = rows.find((r) => r.name === 'Side')!;
    expect(side.qty).toBe(2);
    expect(side.t).toBeCloseTo(0.75);
    expect(rows.find((r) => r.name === 'Top and bottom')!.qty).toBe(2);
    expect(rows.reduce((n, r) => n + r.qty, 0)).toBe(6);
    expect(rows.some((r) => r.name === 'Left side' || r.name === 'Right side')).toBe(false);
  });

  it('two cabinets give quantities across both', () => {
    const doc = new WorkbenchDocument();
    doc.transact('A', () => insertCabinetDemo(doc));
    doc.transact('B', () => insertCabinetDemo(doc, doc.root, [40, 0, 0]));
    const rows = rowsOf(doc);
    // each cabinet has its own component definitions, named the same: one line either way
    expect(rows.find((r) => r.name === 'Side')!.qty).toBe(4);
    expect(rows.find((r) => r.name === 'Shelf')!.qty).toBe(2);
  });
});

describe('WB-021: moving a group to another parent keeps it in place', () => {
  function setup() {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Demo', () => insertCabinetDemo(doc, doc.root, [10, 5, 2]));
    const box = doc.newGroup('Drawer');
    const f = box.mesh.addPolygon([new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 4, 0), new Vector3(0, 4, 0)])!;
    box.mesh.pushPull(f.id, -4);
    box.matrix.copy(new Matrix4().makeRotationZ(0.3).setPosition(50, 7, 3));
    doc.transact('Add drawer', () => doc.root.add(box));
    return { doc, cab, box };
  }

  it('into a group: same world position, now a child, one undo step', () => {
    const { doc, cab, box } = setup();
    const before = box.worldMatrix().clone();
    expect(doc.transact('Move to group', () => doc.reparent(box, cab))).toBe(true);
    expect(box.parent).toBe(cab);
    expect(box.worldMatrix().elements.every((v, i) => Math.abs(v - before.elements[i]) < 1e-9)).toBe(true);
    doc.undo();
    const back = doc.findGroup(box.id)!;
    expect(back.parent).toBe(doc.root);
    expect(back.worldMatrix().elements.every((v, i) => Math.abs(v - before.elements[i]) < 1e-9)).toBe(true);
    doc.redo();
    expect(doc.findGroup(box.id)!.parent!.id).toBe(cab.id);
  });

  it('out of a group back to the model keeps world position', () => {
    const { doc, cab } = setup();
    const shelf = cab.children.find((g) => g.name === 'Shelf')!;
    const before = shelf.worldBounds().min.clone();
    doc.transact('Move out', () => doc.reparent(shelf, doc.root));
    expect(shelf.parent).toBe(doc.root);
    expect(shelf.worldBounds().min.distanceTo(before)).toBeLessThan(1e-9);
  });

  it('refuses to move a group into itself or its own contents', () => {
    const { doc, cab } = setup();
    const shelf = cab.children.find((g) => g.name === 'Shelf')!;
    expect(doc.reparent(cab, cab)).toBe(false);
    expect(doc.reparent(cab, shelf)).toBe(false);
    expect(cab.parent).toBe(doc.root);
  });

  it('moving a part into one copy of a component adds it to every copy', () => {
    const { doc, cab, box } = setup();
    const left = cab.children.find((g) => g.name === 'Left side')!;
    const right = cab.children.find((g) => g.name === 'Right side')!;
    doc.transact('Into side', () => doc.reparent(box, left));
    expect(left.children).toHaveLength(1);
    expect(right.children).toHaveLength(1);
    expect(right.children[0].id).not.toBe(left.children[0].id);
  });

  it('refuses to put a component copy inside a copy of itself', () => {
    const { doc, cab } = setup();
    const left = cab.children.find((g) => g.name === 'Left side')!;
    const right = cab.children.find((g) => g.name === 'Right side')!;
    expect(doc.reparent(left, right)).toBe(false);
  });
});

describe('WB-021: parts made by add-ons and generators', () => {
  const box = (doc: WorkbenchDocument, name: string, w: number, parent = doc.root) => {
    const g = doc.newGroup(name);
    const f = g.mesh.addPolygon([new Vector3(0, 0, 0), new Vector3(w, 0, 0), new Vector3(w, 4, 0), new Vector3(0, 4, 0)])!;
    g.mesh.pushPull(f.id, -0.75);
    parent.add(g);
    doc.shareComponent(g, name);
    return g;
  };

  it('same name and size share one component and one cut-list line', () => {
    const doc = new WorkbenchDocument();
    const [a, b, c] = doc.transact('Parts', () => [box(doc, 'Rail', 20), box(doc, 'Rail', 20), box(doc, 'Rail', 24)]);
    expect(b.componentId).toBe(a.componentId);
    expect(c.componentId).not.toBe(a.componentId);
    expect(doc.components.map((x) => x.name)).toEqual(['Rail', 'Rail']);
    expect(rowsOf(doc).map((r) => [r.name, r.l, r.qty])).toEqual([['Rail', 24, 1], ['Rail', 20, 2]]);
  });

  it('still matches after save and reopen, but not once the original was changed', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Parts', () => box(doc, 'Rail', 20));
    const again = new WorkbenchDocument();
    again.load(doc.serialize());
    const first = again.root.children[0];
    expect(box(again, 'Rail', 20).componentId).toBe(first.componentId);
    const top = [...first.mesh.faces.values()].find((f) => first.mesh.normal(f).z > 0.9)!;
    first.mesh.pushPull(top.id, 1);
    again.syncComponent(first);
    expect(box(again, 'Rail', 20).componentId).not.toBe(first.componentId);
  });

  it('never makes a part a copy of the component it is inside', () => {
    const doc = new WorkbenchDocument();
    const outer = box(doc, 'Rail', 20);
    expect(box(doc, 'Rail', 20, outer).componentId).not.toBe(outer.componentId);
  });

  it('undo removes the parts and their component together', () => {
    const doc = new WorkbenchDocument();
    doc.transact('Parts', () => [box(doc, 'Rail', 20), box(doc, 'Rail', 20)]);
    doc.undo();
    expect(doc.components).toHaveLength(0);
    doc.redo();
    expect(doc.instances(doc.components[0].id)).toHaveLength(2);
  });
});
