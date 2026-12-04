import { describe, expect, it } from 'vitest';
import { WorkbenchDocument } from '../src/core/document';
import { exportShopDrawing } from '../src/core/shopDrawing';
import { insertCabinetDemo } from '../src/core/sampleCabinet';

function setup() {
  const doc = new WorkbenchDocument();
  const ids = doc.transact('Setup', () => {
    const outer = doc.newGroup('Outer');
    const inner = doc.newGroup('Inner');
    doc.root.add(outer);
    outer.add(inner);
    outer.tag = 'Carcass';
    doc.tags.push({ name: 'Carcass', visible: true }, { name: 'Doors', visible: false });
    doc.sections.push({ id: doc.nextItemId++, point: [0, 0, 10], normal: [0, 0, 1], active: true });
    const sectionId = doc.sections[0].id;
    doc.scenes.push({ name: 'Cut', camera: { position: [1, 1, 1], target: [0, 0, 0], perspective: true }, hiddenTags: ['Carcass', 'Doors'], activeSection: sectionId });
    return { outer: outer.id, inner: inner.id, sectionId };
  });
  return { doc, ...ids };
}

describe('WB-020 section, tag and scene state', () => {
  it('treats a group as hidden when an ancestor is hidden or carries a hidden tag', () => {
    const { doc, outer, inner } = setup();
    const g = () => doc.findGroup(inner)!;
    expect(doc.isGroupShown(g())).toBe(true);
    doc.transact('Hide Tag', () => (doc.tags[0].visible = false));
    expect(doc.isGroupShown(g())).toBe(false);
    doc.undo();
    expect(doc.isGroupShown(g())).toBe(true);
    doc.transact('Hide', () => (doc.findGroup(outer)!.hidden = true));
    expect(doc.isGroupShown(g())).toBe(false);
    doc.undo();
    doc.redo();
    expect(doc.isGroupShown(doc.findGroup(inner)!)).toBe(false);
  });

  it('deleting a section clears scene references, and undo restores both', () => {
    const { doc, sectionId } = setup();
    doc.transact('Delete', () => doc.deleteSections(new Set([sectionId])));
    expect(doc.sections).toHaveLength(0);
    expect(doc.scenes[0].activeSection).toBeNull();
    doc.undo();
    expect(doc.sections.map((s) => s.id)).toEqual([sectionId]);
    expect(doc.scenes[0].activeSection).toBe(sectionId);
    const reopened = new WorkbenchDocument();
    reopened.load(doc.serialize());
    expect(reopened.sections[0]).toEqual(doc.sections[0]);
    expect(reopened.scenes[0].activeSection).toBe(sectionId);
  });

  it('deleting a tag untags parts and drops it from scenes, so a new tag with that name is not secretly hidden', () => {
    const { doc, outer } = setup();
    doc.transact('Delete Tag', () => doc.deleteTag('Carcass'));
    expect(doc.findGroup(outer)!.tag).toBe('');
    expect(doc.scenes[0].hiddenTags).toEqual(['Doors']);
    doc.undo();
    expect(doc.findGroup(outer)!.tag).toBe('Carcass');
    expect(doc.scenes[0].hiddenTags).toEqual(['Carcass', 'Doors']);
  });

  it('keeps section and tag state through save and reopen', () => {
    const { doc } = setup();
    doc.transact('Hide Tag', () => (doc.tags[0].visible = false));
    const reopened = new WorkbenchDocument();
    reopened.load(doc.serialize());
    expect(reopened.tags).toEqual(doc.tags);
    expect(reopened.sections).toEqual(doc.sections);
    expect(reopened.scenes).toEqual(doc.scenes);
  });

  it('leaves parts on a hidden tag out of the printed shop views', () => {
    const doc = new WorkbenchDocument();
    const cab = doc.transact('Demo', () => insertCabinetDemo(doc));
    const decode = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
    const all = decode(exportShopDrawing(doc.root, 'x', (t) => doc.isTagVisible(t)));
    doc.transact('Tag', () => {
      doc.tags.push({ name: 'Hidden', visible: false });
      cab.tag = 'Hidden';
    });
    expect(all).toContain('(24.000 in)');
    expect(() => exportShopDrawing(doc.root, 'x', (t) => doc.isTagVisible(t))).toThrow(/no visible edges/);
  });
});
