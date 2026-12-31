import { describe, expect, it } from 'vitest';
import { WorkbenchDocument } from '../src/core/document';

function model() {
  const doc = new WorkbenchDocument();
  const [outer, inner, free] = ['Outer', 'Inner', 'Free'].map((n) => doc.newGroup(n));
  doc.root.add(outer);
  outer.add(inner);
  doc.root.add(free);
  doc.tags.push({ name: 'Frame', visible: true });
  return { doc, outer, inner, free };
}

describe('locked tags (WB-037)', () => {
  it('reach what is inside, and hold the part around them', () => {
    const { doc, outer, inner, free } = model();
    outer.tag = 'Frame';
    expect(doc.lockOn(outer)).toBeNull();
    doc.setTagLocked('Frame', true);
    expect([outer, inner, free].map((g) => doc.lockOn(g))).toEqual(['Frame', 'Frame', null]);
    outer.tag = '';
    inner.tag = 'Frame';
    expect(doc.lockOn(outer)).toBe('Frame'); // moving it would take the locked part along
    expect(doc.lockOn(outer, false)).toBeNull(); // but it can be opened
  });

  it('are undoable, saved, and leave no trace in the file when off', () => {
    const { doc } = model();
    const before = doc.serialize();
    expect(before).not.toContain('locked');
    doc.transact('Lock Tag', () => doc.setTagLocked('Frame', true));
    const again = new WorkbenchDocument();
    again.load(doc.serialize());
    expect(again.isTagLocked('Frame')).toBe(true);
    doc.transact('Unlock Tag', () => doc.setTagLocked('Frame', false));
    expect(doc.serialize()).toBe(before);
    doc.undo();
    expect(doc.isTagLocked('Frame')).toBe(true);
    const odd = JSON.parse(before);
    odd.tags[0].locked = 'yes';
    again.load(JSON.stringify(odd));
    expect(again.isTagLocked('Frame')).toBe(false);
  });
});
