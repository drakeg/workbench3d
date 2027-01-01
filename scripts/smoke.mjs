// End-to-end smoke test: drives the real UI in a headless Chrome.
// Usage: npm run build && npx vite preview --port 4173 &  then
//        CHROME_PATH=/path/to/chrome node scripts/smoke.mjs [url] [screenshot-dir]
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? '.';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(url);
await page.waitForFunction(() => window.workbench);
await page.evaluate(() => localStorage.setItem('workbench3d.welcomed', '1'));
await page.reload();
await page.waitForFunction(() => window.workbench);

const canvas = await page.$('canvas');
const box = await canvas.boundingBox();
const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
const state = () =>
  page.evaluate(() => {
    const d = window.workbench.doc;
    let faces = 0;
    let groups = 0;
    for (const g of d.root.walk()) {
      faces += g.mesh.faces.size;
      if (g !== d.root) groups++;
    }
    const b = window.workbench.modelBounds();
    return { faces, groups, size: b.isEmpty() ? null : [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].map((v) => +v.toFixed(3)) };
  });
const check = (label, cond, info) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}`, info ? JSON.stringify(info) : '');
  if (!cond) process.exitCode = 1;
};

// 1. Rectangle with typed dimensions
await page.keyboard.press('r');
await page.mouse.move(...at(0.45, 0.6));
await page.mouse.click(...at(0.45, 0.6));
await page.mouse.move(...at(0.55, 0.55));
await page.keyboard.type('24,48');
await page.keyboard.press('Enter');
let s = await state();
check('rectangle 24 x 48 drawn', s.faces === 1 && s.size && Math.abs(s.size[0] - 24) < 1e-3 && Math.abs(s.size[1] - 48) < 1e-3, s);

// 2. Push/pull with typed distance
await page.keyboard.press('Shift+Z');
await page.keyboard.press('p');
const c = at(0.5, 0.5);
await page.mouse.move(c[0], c[1]);
await page.mouse.click(c[0], c[1]);
await page.mouse.move(c[0], c[1] - 60);
await page.keyboard.type('3/4');
await page.keyboard.press('Enter');
s = await state();
check('push/pull to 3/4" makes a box', s.faces === 6 && s.size && Math.abs(s.size[2] - 0.75) < 1e-3, s);

// 3. Select all + group
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+g' : 'Control+g');
s = await state();
check('grouped', s.groups === 1, s);

// 4. Undo / redo
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
s = await state();
check('undo group', s.groups === 0, s);
// Redo is Cmd+Shift+Z on macOS (Cmd+Y is not bound there) and Ctrl+Y elsewhere.
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y');
s = await state();
check('redo group', s.groups === 1, s);

// 5. Lumber add-on through its dialog
await page.evaluate(() => window.workbench.runCommand('lumber.insert'));
await page.waitForSelector('.modal form');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(200);
s = await state();
check('inserted a 2x4 via add-on', s.groups === 2, s);

// 6. Steel add-on
await page.evaluate(() => window.workbench.runCommand('steel.insert'));
await page.waitForSelector('.modal form');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(200);
s = await state();
check('inserted square tube via add-on', s.groups === 3, s);

// 7. Cut list
await page.keyboard.press('Escape');
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('table.cutlist');
const rows = await page.$$eval('table.cutlist tbody tr', (r) => r.map((x) => x.textContent));
check('cut list has 3 parts', rows.length === 3, rows);
await page.screenshot({ path: `${out}/cutlist.png` });
await page.click('[role=tab][data-tab=layout]');
const sheets = await page.$$eval('svg.cut-sheet', (s) => s.length);
check('cut list lays the parts out on stock', sheets >= 2, sheets);
// Regression WB-023: rerendering a layout after an Enter/change must not
// discard a focused measurement's exact fractional text or caret position.
const kerfInput = page.locator('.cut-settings input[name=kerf]');
await kerfInput.fill('3/16');
await kerfInput.evaluate((el) => el.setSelectionRange(2, 2));
await kerfInput.dispatchEvent('change');
const kerfEdit = await page.evaluate(() => {
  const el = document.querySelector('.cut-settings input[name=kerf]');
  return { value: el.value, focused: document.activeElement === el, caret: el.selectionStart };
});
check('layout keeps focused typed kerf and caret after recompute', kerfEdit.value === '3/16' && kerfEdit.focused && kerfEdit.caret === 2, kerfEdit);
await kerfInput.fill('1/8');
await kerfInput.dispatchEvent('change');
const stockInput = page.locator('.cut-group input[name=width]').first();
await stockInput.fill('48"');
await stockInput.evaluate((el) => el.setSelectionRange(1, 1));
await stockInput.dispatchEvent('change');
const stockEdit = await page.evaluate(() => {
  const el = document.querySelector('.cut-group input[name=width]');
  return { value: el.value, focused: document.activeElement === el, caret: el.selectionStart };
});
check('layout keeps focused stock width and caret after recompute', stockEdit.value === '48"' && stockEdit.focused && stockEdit.caret === 1, stockEdit);
// A stock-width edit must apply to the current purchase estimate and survive
// subsequent settings changes, rather than being overwritten by a stale layout.
const stockGroupsBefore = await page.locator('.cut-group').count();
const modifiedWidth = page.locator('.cut-group input[name=width]').first();
await modifiedWidth.fill('60"');
await modifiedWidth.dispatchEvent('change');
const stockWidthAfterEdit = await page.locator('.cut-group input[name=width]').first().inputValue();
check('layout accepts edited stock width', stockWidthAfterEdit === '60"', stockWidthAfterEdit);
await kerfInput.fill('1/4');
await kerfInput.dispatchEvent('change');
const stockWidthAfterKerf = await page.locator('.cut-group input[name=width]').first().inputValue();
check('editing kerf does not roll back stock width', stockWidthAfterKerf === '60"' || stockWidthAfterKerf === "5' 0\"", stockWidthAfterKerf);
check('stock group count stays stable after edits', await page.locator('.cut-group').count() === stockGroupsBefore, await page.locator('.cut-group').count());
// WB-023: model history is separate from local cut-list stock settings. An undo
// and redo must not resurrect old stock dimensions on the next layout change.
await page.evaluate(() => {
  const doc = window.workbench.doc;
  doc.undo();
  doc.redo();
});
await page.locator('.cut-settings input[name=margin]').fill('1/16');
await page.locator('.cut-settings input[name=margin]').dispatchEvent('change');
const widthAfterHistory = await page.locator('.cut-group input[name=width]').first().inputValue();
check('undo and redo followed by layout edit retain saved stock width',
  widthAfterHistory === '60"' || widthAfterHistory === "5' 0\"", widthAfterHistory);
check('undo and redo followed by layout edit preserve stock groups',
  await page.locator('.cut-group').count() === stockGroupsBefore,
  await page.locator('.cut-group').count());
await page.screenshot({ path: `${out}/cutlist-layout.png` });
const [pdfDownload] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button.primary')]);
const pdfHead = (await (await import('node:fs')).promises.readFile(await pdfDownload.path())).subarray(0, 8).toString();
check('cutting plan downloads as a PDF', pdfDownload.suggestedFilename() === 'cutting-plan.pdf' && pdfHead === '%PDF-1.4', { name: pdfDownload.suggestedFilename(), pdfHead });
await (await import('node:fs')).promises.copyFile(await pdfDownload.path(), `${out}/cutting-plan.pdf`);
await page.click('.modal-footer button:not(.primary)');

// WB-023: close and reopen the real dialog, rather than only checking the
// current DOM after a recompute. Stock dimensions and cutting settings are
// stored per add-on and must still be there in the next dialog instance.
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('.cutlist-view');
await page.click('[role=tab][data-tab=layout]');
const reopenedSettings = await page.evaluate(() => ({
  kerf: document.querySelector('.cut-settings input[name=kerf]')?.value,
  margin: document.querySelector('.cut-settings input[name=margin]')?.value,
  width: document.querySelector('.cut-group input[name=width]')?.value,
  groups: document.querySelectorAll('.cut-group').length,
}));
check('reopened cut list retains kerf and trim margin',
  reopenedSettings.kerf === '1/4"' && reopenedSettings.margin === '1/16"', reopenedSettings);
check('reopened cut list retains stock width and group count',
  (reopenedSettings.width === '60"' || reopenedSettings.width === "5' 0\"")
    && reopenedSettings.groups === stockGroupsBefore, reopenedSettings);
await page.click('.modal-footer button:not(.primary)');

await page.keyboard.press('Shift+Z');
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/model.png` });

// ---------- part 2: modeling on faces ----------
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
await page.evaluate(() => {
  const a = window.workbench;
  a.doc.clear();
  a.setTool('select');
  a.vp.setStandardView('iso', a.modelBounds());
});
const proj = (x, y, z) =>
  page.evaluate(([x, y, z]) => {
    const a = window.workbench;
    const p = a.vp.project(new (Object.getPrototypeOf(a.vp.target).constructor)(x, y, z));
    return [p.x, p.y];
  }, [x, y, z]).then(([px, py]) => [box.x + px, box.y + py]);
const volume = () =>
  page.evaluate(() => {
    let v = 0;
    for (const g of window.workbench.doc.root.walk()) {
      const m = g.mesh;
      const W = g.worldMatrix();
      for (const f of m.faces.values())
        for (const [a, b, c] of m.triangulateFace(f)) {
          const A = m.v(a).clone().applyMatrix4(W), B = m.v(b).clone().applyMatrix4(W), C = m.v(c).clone().applyMatrix4(W);
          v += A.dot(B.clone().cross(C)) / 6;
        }
    }
    return +v.toFixed(3);
  });

// box 24 x 24 x 10 from the origin
await page.keyboard.press('r');
let p = await proj(0, 0, 0);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
p = await proj(20, 20, 0);
await page.mouse.move(p[0], p[1]);
await page.keyboard.type('24,24');
await page.keyboard.press('Enter');
await page.keyboard.press('Shift+Z');
await page.keyboard.press('p');
p = await proj(12, 12, 0);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
await page.mouse.move(p[0], p[1] - 80);
await page.keyboard.type('10');
await page.keyboard.press('Enter');
check('box volume 24*24*10', (await volume()) === 5760, await volume());

// rectangle on the top face -> hole + inner face
await page.keyboard.press('Shift+Z');
await page.keyboard.press('r');
p = await proj(6, 6, 10);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
p = await proj(10, 10, 10);
await page.mouse.move(p[0], p[1]);
await page.keyboard.type('6,6');
await page.keyboard.press('Enter');
s = await state();
check('rectangle on face splits into hole + inner face', s.faces === 7, s);

// push the inner face down 2 -> pocket
await page.keyboard.press('p');
p = await proj(9, 9, 10);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
await page.mouse.move(p[0], p[1] + 40);
await page.keyboard.type('2');
await page.keyboard.press('Enter');
check('pocket 6x6x2 removed', (await volume()) === 5760 - 72, await volume());

// line across the top from edge midpoint to edge midpoint splits the face
await page.keyboard.press('l');
p = await proj(0, 18, 10);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
p = await proj(24, 18, 10);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
await page.keyboard.press('Escape');
const before = (await state()).faces;
await page.keyboard.press('p');
p = await proj(12, 21, 10);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
await page.mouse.move(p[0], p[1] + 40);
await page.keyboard.type('3');
await page.keyboard.press('Enter');
check('rabbet: split strip pushed down 3', Math.abs((await volume()) - (5760 - 72 - 24 * 6 * 3)) < 0.01, { v: await volume(), facesBefore: before });

// group it, then copy it 3 times along red with Move + Ctrl + "x3"
await page.keyboard.press(`${MOD}+a`);
await page.keyboard.press(`${MOD}+g`);
// Pointer-inference updates can lag behind a tool shortcut in headless Chrome.
// A failed first gesture must be rechecked, not mistaken for a geometry regression.
const firstMoveCopy = async () => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.workbench.setSelection({ groups: [window.workbench.doc.root.children[0].id] }));
  await page.keyboard.press('m');
  await page.waitForTimeout(100);
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt' : 'Control');
  await page.waitForTimeout(100);
  p = await proj(24, 0, 0);
  await page.mouse.move(p[0] - 6, p[1] - 6);
  await page.mouse.move(p[0], p[1], { steps: 4 });
  await page.waitForTimeout(50);
  await page.mouse.click(p[0], p[1]);
  p = await proj(40, 0, 0);
  await page.mouse.move(p[0], p[1], { steps: 4 });
  await page.waitForTimeout(50);
  await page.keyboard.type('30');
  await page.keyboard.press('Enter');
};
await firstMoveCopy();
if ((await state()).groups !== 2) {
  console.log('Initial move-copy gesture produced no duplicate; retrying once:', JSON.stringify(await state()));
  await firstMoveCopy();
}
const firstCopy = await state();
check('move-copy creates first duplicate', firstCopy.groups === 2, firstCopy);
if (firstCopy.groups === 2) {
  await page.keyboard.type('x3');
  await page.keyboard.press('Enter');
}
s = await state();
check('move-copy array makes 4 parts', s.groups === 4 && Math.abs(s.size[0] - (24 + 90)) < 1e-3, s);

// rotate the selected copy 90 degrees about blue
await page.keyboard.press('Escape');
await page.evaluate(() => {
  const a = window.workbench;
  a.setSelection({ groups: [a.doc.root.children[0].id] });
});
await page.keyboard.press('q');
p = await proj(0, 0, 0);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
p = await proj(10, 0, 0);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
p = await proj(0, 10, 0);
await page.mouse.move(p[0], p[1]);
await page.keyboard.type('90');
await page.keyboard.press('Enter');
const rot = await page.evaluate(() => {
  const g = window.workbench.doc.root.children[0];
  const b = g.worldBounds();
  return [b.min.x, b.max.x, b.min.y, b.max.y].map((v) => +v.toFixed(3));
});
check('rotated part now spans -24..0 on red', rot[0] === -24 && rot[1] === 0 && rot[2] === 0 && rot[3] === 24, rot);

// save + load roundtrip keeps everything
const rt = await page.evaluate(() => {
  const a = window.workbench;
  const json = a.doc.serialize();
  a.doc.load(json);
  return a.doc.root.children.length;
});
check('save/load roundtrip', rt === 4, rt);
await page.keyboard.press('Shift+Z');
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/model2.png` });

// ---------- part 3: third-party add-on loaded from source ----------
const fs = await import('node:fs');
const code = fs.readFileSync(new URL('../examples/addons/cabinet-box.js', import.meta.url), 'utf8');
await page.evaluate(async (code) => {
  window.workbench.doc.clear();
  await window.workbenchAddOns.install(code);
  window.workbench.runCommand('example.cabinet-box.build');
}, code);
await page.waitForSelector('.modal form');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(200);
s = await state();
check('example add-on built a cabinet (1 + 7 parts)', s.groups === 8 && Math.abs(s.size[0] - 30) < 1e-3 && Math.abs(s.size[2] - 36) < 1e-3, s);
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('table.cutlist');
const cab = await page.$$eval('table.cutlist tbody tr', (r) => r.map((x) => x.textContent));
check('cut list groups identical panels', cab.length === 5, cab);
await page.screenshot({ path: `${out}/cabinet-cutlist.png` });
await page.click('.modal-footer button:not(.primary)');
await page.keyboard.press('Shift+Z');
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/cabinet.png` });
// ---------- part 4: edit inside a group, circles, paint, eraser ----------
await page.evaluate(() => {
  const a = window.workbench;
  a.doc.clear();
  a.setTool('select');
  a.vp.setStandardView('iso', a.modelBounds()); // frame the origin again
});
await page.keyboard.press('c');
p = await proj(0, 0, 0);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
p = await proj(5, 0, 0);
await page.mouse.move(p[0], p[1]);
await page.keyboard.type('4');
await page.keyboard.press('Enter');
await page.keyboard.press('Shift+Z');
await page.keyboard.press('p');
p = await proj(0, 0, 0);
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
await page.mouse.move(p[0], p[1] - 50);
await page.keyboard.type('6');
await page.keyboard.press('Enter');
s = await state();
check('circle push/pulled into a 24-sided cylinder', s.faces === 26 && Math.abs(s.size[2] - 6) < 1e-3, s);
await page.keyboard.press(`${MOD}+a`);
await page.keyboard.press(`${MOD}+g`);
await page.keyboard.press('Escape');
await page.keyboard.press('Shift+Z');
// double-click the group with Select to open it, then push/pull its top inside the group
await page.keyboard.press(' ');
p = await proj(0, 0, 6);
await page.mouse.dblclick(p[0], p[1]);
const ctx = await page.evaluate(() => window.workbench.context.id);
check('double-click opens the group for editing', ctx !== 0, ctx);
await page.keyboard.press('p');
await page.mouse.move(p[0], p[1]);
await page.mouse.click(p[0], p[1]);
await page.mouse.move(p[0], p[1] - 40);
await page.keyboard.type('2');
await page.keyboard.press('Enter');
s = await state();
check('push/pull inside the group', Math.abs(s.size[2] - 8) < 1e-3 && s.groups === 1, s);
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');
check('escape closes the group', (await page.evaluate(() => window.workbench.context.id)) === 0);
// paint the group walnut
await page.click('.swatch[title="Walnut"]');
await page.mouse.click(p[0], p[1] - 10);
const colors = await page.evaluate(() => [...new Set([...window.workbench.doc.root.children[0].mesh.faces.values()].map((f) => f.color))]);
check('paint bucket colours the whole group', colors.length === 1 && colors[0] === '#6b4a32', colors);
// erase it
await page.keyboard.press('e');
await page.mouse.click(p[0], p[1] - 10);
s = await state();
check('eraser removes the group', s.groups === 0, s);
await page.keyboard.press(`${MOD}+z`);
s = await state();
check('undo brings it back', s.groups === 1, s);

// ---------- part 5: v0.2 tools ----------
const reset = () =>
  page.evaluate(() => {
    const a = window.workbench;
    a.doc.clear();
    a.setTool('select');
    a.vp.setStandardView('iso', a.modelBounds());
  });
const drag = async (fromW, toW, typed) => {
  let q = await proj(...fromW);
  // several moves, like a real hand, so hover and inference are settled before the click
  await page.mouse.move(q[0] - 6, q[1] - 6);
  await page.mouse.move(q[0], q[1], { steps: 4 });
  await page.waitForTimeout(30);
  await page.mouse.click(q[0], q[1]);
  q = await proj(...toW);
  await page.mouse.move(q[0], q[1], { steps: 4 });
  await page.waitForTimeout(30);
  if (typed) {
    await page.keyboard.type(typed);
    await page.keyboard.press('Enter');
  }
};
const makeBox = async (w, d, h) => {
  await page.keyboard.press('r');
  await drag([0, 0, 0], [w * 0.8, d * 0.8, 0], `${w},${d}`);
  await page.keyboard.press('Shift+Z');
  await page.keyboard.press('p');
  let q = await proj(w / 2, d / 2, 0);
  await page.mouse.move(q[0], q[1]);
  await page.mouse.click(q[0], q[1]);
  await page.mouse.move(q[0], q[1] - 60);
  await page.keyboard.type(String(h));
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Z');
};

// Offset: inset the top of a box by 2, push the inner face down 1
await reset();
await makeBox(20, 20, 4);
await page.keyboard.press('f');
await drag([10, 0.5, 4], [10, 6, 4], '2');
s = await state();
check('offset inset the top face', s.faces === 7, s);
await page.keyboard.press('p');
await drag([10, 10, 4], [10, 10, 2], '1');
check('push/pull the offset face into a tray', Math.abs((await volume()) - (1600 - 16 * 16)) < 0.01, await volume());

// Arc on the ground: 2-point arc with a typed bulge
await reset();
await page.keyboard.press('a');
await drag([0, 0, 0], [10, 0, 0]);
let q = await proj(10, 0, 0);
await page.mouse.click(q[0], q[1]);
q = await proj(5, 3, 0);
await page.mouse.move(q[0], q[1]);
await page.keyboard.type('5');
await page.keyboard.press('Enter');
const arcEdges = await page.evaluate(() => window.workbench.doc.root.mesh.lines.size);
check('arc made 12 edges (half circle)', arcEdges === 12, arcEdges);
// close it with a line: the half-disc becomes a face
await page.keyboard.press('l');
await drag([0, 0, 0], [10, 0, 0]);
q = await proj(10, 0, 0);
await page.mouse.click(q[0], q[1]);
await page.keyboard.press('Escape');
const halfDisc = await page.evaluate(() => {
  const m = window.workbench.doc.root.mesh;
  return [...m.faces.values()].map((f) => +m.area(f).toFixed(2));
});
check('arc + chord closes into a face', halfDisc.length === 1 && Math.abs(halfDisc[0] - 39.06) < 0.3, halfDisc);

// Scale: stretch a grouped box along red to 30" by typing a size
await reset();
await makeBox(10, 10, 10);
await page.keyboard.press(`${MOD}+a`);
await page.keyboard.press(`${MOD}+g`);
await page.keyboard.press('s');
await page.waitForTimeout(100);
q = await proj(10, 5, 5); // +X face-centre grip
await page.mouse.move(q[0], q[1]);
await page.mouse.click(q[0], q[1]);
const q2 = await proj(14, 5, 5);
await page.mouse.move(q2[0], q2[1]);
await page.keyboard.type('30"');
await page.keyboard.press('Enter');
const scaled = await page.evaluate(() => {
  const g = window.workbench.doc.root.children[0];
  const s = g.localBounds().getSize(new (window.workbench.vp.target.constructor)());
  return [s.x, s.y, s.z].map((v) => +v.toFixed(3));
});
check('scale to 30" along red (baked into the group)', scaled[0] === 30 && scaled[1] === 10 && scaled[2] === 10, scaled);

// Components: make one, copy it, edit inside one -> the copy changes too
await page.keyboard.press(' ');
await page.evaluate(() => window.workbench.setSelection({ groups: [window.workbench.doc.root.children[0].id] }));
await page.keyboard.press('g');
await page.waitForSelector('.modal form');
await page.fill('.modal input[type=text]', 'Block');
await page.click('.modal-footer button.primary');
await page.waitForSelector('.modal', { state: 'detached' });
await page.waitForTimeout(150);
// Copy it 40" along green with Move + the copy key. On a slow CI machine the first click has
// occasionally been lost; if nothing happened, log what the app was doing and try once more.
const copyComponent = async () => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.workbench.setSelection({ groups: [window.workbench.doc.root.children[0].id] }));
  await page.keyboard.press('m');
  await page.waitForTimeout(100);
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt' : 'Control');
  await page.waitForTimeout(100);
  await drag([0, 0, 0], [0, 30, 0], '40');
  await page.waitForTimeout(100);
};
await copyComponent();
if ((await state()).groups !== 2) {
  const why = await page.evaluate(() => ({
    tool: window.workbench.toolId ?? window.workbench.tool?.id,
    hint: document.querySelector('.status, .statusbar')?.textContent?.slice(0, 120),
    focus: document.activeElement?.tagName + '.' + document.activeElement?.className,
    modal: !!document.querySelector('.modal'),
    selected: [...window.workbench.selection.groups],
  }));
  console.log('component copy did nothing the first time, retrying:', JSON.stringify(why));
  await page.screenshot({ path: `${out}/component-copy-retry.png` });
  await copyComponent();
}
s = await state();
const comp = await page.evaluate(() => window.workbench.doc.root.children.map((g) => g.componentId));
check('component copied', s.groups === 2 && comp[0] != null && comp[0] === comp[1], { s, comp });
const componentHeights = () => page.evaluate(() => window.workbench.doc.root.children.map((g) => +g.localBounds().getSize(new (window.workbench.vp.target.constructor)()).z.toFixed(3)));
// Wait for two rendered frames so the raycast scene matches the document after a context change.
const settleFrames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const editComponent = async () => {
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const wb = window.workbench;
    // Reframe first: the preceding Move can leave the camera so close that the top face is
    // off-screen, which made this check flaky (the click missed both instances).
    wb.vp.setStandardView('iso', wb.modelBounds());
    wb.enterGroup(wb.doc.root.children[0].id);
    // Select the tool directly: the 'p' shortcut is ignored if focus is still in a panel or field.
    wb.setTool('pushpull');
  });
  await settleFrames();
  // Confirm the tool is active before the gesture, rather than relying on a fixed sleep.
  await page.waitForFunction(() => window.workbench.tool?.id === 'pushpull', null, { timeout: 2000 });
  const target = await proj(15, 5, 10);
  const vp = page.viewportSize();
  if (!(target[0] > 0 && target[1] > 0 && target[0] < vp.width && target[1] < vp.height)) console.log('component top face is off-screen:', JSON.stringify(target));
  await drag([15, 5, 10], [15, 5, 14], '2');
  await settleFrames();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
};
await editComponent();
let heights = await componentHeights();
// Retry only when neither instance changed (the gesture missed). A change to one instance but
// not the other is a real component-sync defect and must fail, not be retried away.
if (heights[0] === 10 && heights[1] === 10) {
  console.log('First component face gesture did not change either instance; retrying once:', JSON.stringify(heights));
  await page.screenshot({ path: `${out}/component-edit-retry.png` });
  await editComponent();
  heights = await componentHeights();
}
check('editing one instance updates the other', heights[0] === 12 && heights[1] === 12, heights);
await page.screenshot({ path: `${out}/components.png` });

// Right-click context menu on a group. Reframe after the preceding move,
// scale and edit operations: a stale camera makes projected coordinates fall
// outside the canvas and the context-menu wait times out with no explanation.
await page.keyboard.press('Escape');
await page.evaluate(() => {
  const a = window.workbench;
  a.setTool('select');
  a.vp.setStandardView('iso', a.modelBounds());
});
await page.waitForTimeout(200);
q = await proj(5, 45, 6);
const contextTarget = await page.evaluate(([x, y]) => {
  const a = window.workbench;
  const rect = a.vp.dom.getBoundingClientRect();
  const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  return { inside, hit: inside && !!a.vp.raycastFaces(a.vp.ray(x - rect.left, y - rect.top)) };
}, q);
check('component context-menu target is visible and pickable', contextTarget.inside && contextTarget.hit, contextTarget);
if (!contextTarget.inside || !contextTarget.hit)
  throw new Error('Component context-menu target is not pickable after framing model');
await page.mouse.click(q[0], q[1], { button: 'right' });
await page.waitForSelector('.context-menu', { timeout: 5000 });
const menuItems = await page.$$eval('.context-menu .menu-item span', (els) => els.map((e) => e.textContent));
check('context menu offers Make Unique and Explode', menuItems.includes('Make Unique') && menuItems.includes('Explode'), menuItems);
await page.click('.context-menu .menu-item:has-text("Make Unique")');
const comps = await page.evaluate(() => new Set(window.workbench.doc.root.children.map((g) => g.componentId)).size);
check('make unique gives the copy its own definition', comps === 2, comps);

// Tags: tag the second block, hide the tag
await page.evaluate(() => {
  const a = window.workbench;
  a.doc.transact('Tag', () => {
    a.doc.tags.push({ name: 'Blocks', visible: true });
    a.doc.root.children[1].tag = 'Blocks';
  });
  a.doc.transact('Hide Tag', () => (a.doc.tags[0].visible = false));
});
const hiddenHit = await page.evaluate(([x, y]) => {
  const a = window.workbench;
  const r = a.vp.dom.getBoundingClientRect();
  return !!a.vp.raycastFaces(a.vp.ray(x - r.left, y - r.top));
}, q);
check('hidden tag removes the part from view and picking', hiddenHit === false, hiddenHit);

// Scenes: save, move the camera, go back
await page.evaluate(() => window.workbench.runCommand('scene.add'));
const cam0 = await page.evaluate(() => window.workbench.vp.persp.position.toArray().map((v) => +v.toFixed(2)));
await page.evaluate(() => {
  const a = window.workbench;
  a.doc.tags[0].visible = true;
  a.vp.setStandardView('top', a.modelBounds());
});
await page.click('.scene-tabs button');
await page.waitForTimeout(700);
const cam1 = await page.evaluate(() => window.workbench.vp.persp.position.toArray().map((v) => +v.toFixed(2)));
const tagBack = await page.evaluate(() => window.workbench.doc.tags[0].visible);
check('scene restores camera and tag visibility', JSON.stringify(cam0) === JSON.stringify(cam1) && tagBack === false, { cam0, cam1, tagBack });

// Tape measure guide: parallel guide 3" from an edge; dimension; section plane
await reset();
await makeBox(20, 20, 4);
await page.keyboard.press('t');
await drag([10, 0, 4], [10, 2, 4], '3');
const guides = await page.evaluate(() => window.workbench.doc.guides);
check('tape from an edge places a parallel guide 3" away', guides.length === 1 && Math.abs(guides[0].point[1] - 3) < 1e-3 && Math.abs(guides[0].dir[0]) === 1, guides);
await page.evaluate(() => window.workbench.setTool('dimension'));
q = await proj(6, 0, 0);
await page.mouse.move(q[0], q[1]);
await page.mouse.click(q[0], q[1]); // on the front-bottom edge
q = await proj(6, -6, 0);
await page.mouse.move(q[0], q[1]);
await page.mouse.click(q[0], q[1]);
const dimText = await page.$$eval('.dim-label', (els) => els.map((e) => e.textContent));
check('dimension shows the edge length', dimText.length === 1 && dimText[0] === `1' 8"`, dimText);
await page.evaluate(() => window.workbench.setTool('section'));
await drag([10, 0, 2], [10, 5, 2], '10');
const sec = await page.evaluate(() => {
  const a = window.workbench;
  const s = a.doc.sections[0];
  const r = a.vp.dom.getBoundingClientRect();
  return { y: +s.point[1].toFixed(3), active: s.active, clipped: !!a.vp.clipPlane };
});
check('section plane cuts 10" into the box', sec.y === 10 && sec.active && sec.clipped, sec);
await page.keyboard.press('Shift+Z');
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/section.png` });

// SketchUp import (the parser loads on first use)
await reset();
const skp = (await import('node:fs')).readFileSync(new URL('../tests/fixtures/sample.skp', import.meta.url)).toString('base64');
await page.evaluate(async (b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  await window.workbench.importFile('sample.skp', bytes.buffer);
}, skp);
const imported = await page.evaluate(() => {
  const a = window.workbench;
  const top = a.doc.root.children[0];
  return {
    name: top?.name,
    children: top?.children.length,
    components: a.doc.components.length,
    tags: a.doc.tags.map((t) => t.name),
    selected: [...a.selection.groups],
    id: top?.id,
  };
});
check('imports a SketchUp file as one group with its components and tags',
  imported.name === 'sample' && imported.children === 3 && imported.components === 1 && imported.tags.includes('Cabinets') && imported.selected[0] === imported.id, imported);
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/skp-import.png` });

// WB-035: pictures, glass, notes and dimensions from a SketchUp file, and what was left out
await reset();
{
  const { create } = await import('openskp');
  const { png } = await import('../tests/helpers/png.ts');
  const b = create();
  const checks = b.addTextureMaterial('Checks', png(2, 2, [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]]), 'checks.png', 8, 8);
  const glass = b.addMaterial('Glass', [100, 150, 200, 255], 0.4);
  b.addFace([[0, 0, 0], [16, 0, 0], [16, 16, 0], [0, 16, 0]], { material: checks });
  b.addFace([[20, 0, 0], [30, 0, 0], [30, 10, 0], [20, 10, 0]], { material: glass });
  b.addDimension([0, 0, 0], [16, 0, 0], -4, { text: 'about <>' });
  b.addText('Glue <b>here</b>', [16, 16, 0], [4, 4, 0]);
  b.addSectionPlane([3, 3, 3], [0, 0, 1]);
  const load = () => page.evaluate((b64) => {
    void window.workbench.importFile('rich.skp', Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
  }, Buffer.from(b.toBytes()).toString('base64'));
  const leftOut = page.locator('.modal:has-text("Some things were left out")');
  await load();
  await leftOut.waitFor();
  check('the import says what it left out', (await leftOut.locator('.import-skipped li').allTextContents()).join() === 'section planes');
  await leftOut.locator('button', { hasText: 'Undo Import' }).click();
  check('Undo Import takes everything back', await page.evaluate(() => { const d = window.workbench.doc; return !d.root.children.length && !d.notes.length && !d.dimensions.length && !d.toJSON().images; }));
  await load();
  await leftOut.waitFor();
  await leftOut.locator('button', { hasText: 'Keep' }).click();
  await page.evaluate(() => { const a = window.workbench; a.clearSelection(); a.vp.setStandardView('top', a.modelBounds()); });
  await page.waitForTimeout(400);
  const seen = await page.evaluate(async () => {
    const a = window.workbench;
    const img = new Image();
    img.src = a.vp.screenshot();
    await img.decode();
    const c = document.createElement('canvas');
    [c.width, c.height] = [img.width, img.height];
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const V = a.vp.target.constructor;
    const at = (x, y) => { const p = a.vp.project(new V(x, y, 0)); const k = img.width / a.vp.width; return [...g.getImageData(Math.round(p.x * k), Math.round(p.y * k), 1, 1).data].slice(0, 3); };
    return { blue: at(2, 2), yellow: at(6, 2), red: at(2, 6), green: at(6, 6), again: at(10, 10), labels: [...document.querySelectorAll('.dim-label')].map((e) => e.textContent) };
  });
  const is = ([r, g, b], R, G, B) => [[r, R], [g, G], [b, B]].every(([v, on]) => (on ? v > 120 : v < 90));
  check('a picture is the right way up and repeats at its size', is(seen.blue, 0, 0, 1) && is(seen.yellow, 1, 1, 0) && is(seen.red, 1, 0, 0) && is(seen.green, 0, 1, 0) && is(seen.again, 0, 0, 1), seen);
  check('dimension words and notes are shown as plain text', seen.labels.length === 2 && seen.labels.some((t) => /^about 1' ?-?4"$/.test(t)) && seen.labels.includes('Glue <b>here</b>'), seen.labels);
  await page.screenshot({ path: `${out}/skp-fidelity.png` });
  const reopened = await page.evaluate(() => { const d = window.workbench.doc; const t = d.serialize(); d.load(t); return d.serialize() === t && d.images.size === 1; });
  check('pictures and notes survive save and reopen', reopened);
  await page.waitForTimeout(200); // labels are placed when the next frame is drawn
  const note = await page.locator('.note-label').boundingBox();
  await page.keyboard.press('Space');
  await page.mouse.click(note.x + note.width / 2, note.y + note.height / 2);
  await page.locator('.actions button', { hasText: 'Edit text…' }).click();
  await page.locator('.modal input').fill('Clamp here');
  await page.locator('.modal-footer button.primary').click();
  await page.waitForFunction(() => window.workbench.doc.notes[0]?.text === 'Clamp here');
  await page.keyboard.press('Delete');
  check('a note can be edited and deleted', await page.evaluate(() => window.workbench.doc.notes.length === 0));
}

// WB-025: a file changed by something else is not silently replaced by Save
await page.evaluate(() => {
  window.realOpen = window.showOpenFilePicker;
  const w = (window.disk = { text: '', writes: 0 });
  const d = window.workbench.doc;
  d.dirty = false;
  w.text = d.serialize();
  const handle = { name: 'shared.wb3d', getFile: async () => new File([w.text], 'shared.wb3d'), createWritable: async () => { let t = ''; return { write: async (x) => { t = x; }, close: async () => { w.text = t; w.writes++; } }; } };
  window.showOpenFilePicker = async () => [handle];
  window.workbench.runCommand('file.open');
});
await page.waitForFunction(() => window.workbench.fileName === 'shared.wb3d');
{
  // the app runs one command once when asked twice within 150 ms
  const pause = () => page.waitForTimeout(200);
  const edit = async () => { await pause(); await page.evaluate(() => { const d = window.workbench.doc; d.transact('Edit', () => d.root.add(d.newGroup('Mine'))); window.workbench.runCommand('file.save'); }); };
  const changed = page.locator('.modal:has-text("The file has changed")');
  await edit();
  await page.waitForFunction(() => window.disk.writes === 1);
  await edit();
  await page.waitForFunction(() => window.disk.writes === 2);
  check('saving again after our own save asks nothing', (await changed.count()) === 0);
  await page.evaluate(() => { window.disk.text = 'from elsewhere'; });
  await edit();
  await changed.waitFor();
  await changed.locator('button', { hasText: 'Cancel' }).click();
  check('Save stops when the file was changed elsewhere', await page.evaluate(() => window.disk.text === 'from elsewhere' && window.workbench.doc.dirty));
  await pause();
  await page.evaluate(() => window.workbench.runCommand('file.save'));
  await changed.waitFor();
  await changed.locator('button', { hasText: 'Replace' }).click();
  await page.waitForFunction(() => window.disk.writes === 3);
  check('Replace saves our version', await page.evaluate(() => JSON.parse(window.disk.text).format === 'workbench3d' && !window.workbench.doc.dirty));
  await page.evaluate(() => { window.showOpenFilePicker = window.realOpen; });
}

// WB-026/027/028: a cabinet with dados, mortised doors and drilling, through the real dialogs.
await reset();
await page.evaluate(() => { window.workbench.runCommand('cabinet.build'); });
await page.waitForSelector('.cabinet-builder');
const cb = (name) => page.locator(`.cabinet-builder [name=${name}]`);
await cb('joinery').selectOption('dado');
await cb('backJoint').selectOption('groove');
await cb('backThickness').fill('1/2');
await cb('hardware').check();
await cb('doorStyle').selectOption('shaker');
await cb('doorJoint').selectOption('mortise');
await cb('bottomRailWidth').fill('3');
check('cabinet builder shows the exact fit clearance', /^(1\/64"|0\.0156\d*")$/.test(await cb('fitClearance').inputValue()), await cb('fitClearance').inputValue());
check('cabinet builder previews hardware and checks', /Concealed hinge/.test(await page.locator('.cb-summary').innerText()) && /Measure yours/.test(await page.locator('.cb-summary').innerText()));
await page.screenshot({ path: `${out}/cabinet-joinery-dialog.png` });
await page.click('.modal-footer button.primary');
await page.waitForFunction(() => window.workbench.doc.root.children[0]?.children.length > 6);
const joined = await page.evaluate(() => {
  const cab = window.workbench.doc.root.children[0];
  const find = (n) => cab.children.find((g) => g.name === n);
  return { recipe: cab.attributes.cabinet, sideFaces: find('Left side').mesh.faces.size, ops: find('Left side').attributes.machining.ops.length, door: find('Door').children.map((g) => g.name) };
});
check('dados are cut into the sides and the recipe is kept', joined.recipe.joinery === 'dado' && joined.recipe.backThickness === 0.5 && joined.sideFaces > 6 && joined.ops >= 6 && joined.door.includes('Hinge stile'), joined);
await page.evaluate(() => { const d = window.workbench.doc; d.transact('Hide door', () => { d.root.children[0].children.find((g) => g.name === 'Door').hidden = true; }); });
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/cabinet-dados.png` });
await page.evaluate(() => window.workbench.doc.undo());
await page.evaluate(() => { window.workbench.runCommand('cutlist.show'); });
await page.click('.cutlist-view [data-tab=joinery]');
const joineryText = await page.locator('.cutlist-view [data-panel=joinery]').innerText();
check('cut list has a Joinery tab with dados, mortises, drilling and hardware',
  ['Rabbet', 'Groove', 'Mortise', 'Tenon', 'Drill 35 mm', 'from bottom edge', 'Shelf pin', 'Check before cutting'].every((t) => joineryText.includes(t)), joineryText.slice(0, 300));
await page.screenshot({ path: `${out}/cutlist-joinery.png` });

// The offcut rack: add a piece, see it used, record the cut, undo it, and find it again on reopening.
await page.click('.cutlist-view [data-tab=layout]');
await page.click('.cut-rack-box summary');
const plySheets = () => page.locator('.cut-group').filter({ hasText: 'Plywood 1/2"' }).locator('.cut-sheet').count();
const rackRows = () => page.locator('.cut-rack tbody tr').allInnerTexts();
await page.fill('[name=rackMaterial]', 'plywood');
await page.fill('[name=rackT]', '1/2');
await page.fill('[name=rackW]', '24');
await page.fill('[name=rackL]', '50');
await page.click('[data-action=rack-add]');
const savings = await page.locator('.cut-savings').innerText();
check('an offcut takes the back and saves a sheet', /1 part from 1 offcut, 1 sheet fewer to buy/.test(savings) && await plySheets() === 1, savings);
check('edge banding shows the allowance and rolls', /ft of edges, buy .* ft with 10% extra \(\d+ rolls? of 25 ft\)/.test(savings), savings);
await page.locator('.cut-rack-box').scrollIntoViewIfNeeded();
await page.screenshot({ path: `${out}/cutlist-offcuts.png` });
await page.click('[data-action=rack-record]');
const recorded = await rackRows();
check('recording the cut takes the offcut away and keeps leftovers', recorded.length > 0 && !recorded.some((r) => /4' 2"|50"/.test(r) && /24"|2' 0"/.test(r)) && await plySheets() === 1, recorded);
await page.click('[data-action=rack-record]');
check('a recorded cut can be undone', (await rackRows()).length === 1, await rackRows());
const [shopCsvFile] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button:text("Download CSV")')]);
const shopCsvText = await (await import('node:fs')).promises.readFile(await shopCsvFile.path(), 'utf8');
check('the CSV lists operations, hardware and savings', /,mortise,/.test(shopCsvText) && shopCsvText.includes('Hardware,Qty') && shopCsvText.includes('Offcut savings'));
await page.waitForTimeout(200);
if (!await page.locator('.cutlist-view').count()) await page.evaluate(() => { window.workbench.runCommand('cutlist.show'); });
await page.waitForSelector('.cutlist-view');
const [planFile] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button.primary')]);
await (await import('node:fs')).promises.copyFile(await planFile.path(), `${out}/cabinet-plan.pdf`);
const planText = (await (await import('node:fs')).promises.readFile(`${out}/cabinet-plan.pdf`)).toString('latin1');
check('the PDF has a joinery page and the offcut diagram', planText.includes('Joinery and drilling') && planText.includes('offcut 1 of 1'));
await page.keyboard.press('Escape');
check('the rack is saved between sessions', await page.evaluate(() => Object.keys(localStorage).some((k) => k.endsWith('workbench.cutlist.offcuts') && JSON.parse(localStorage[k]).offcuts.length === 1)));
await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (/workbench\.(cutlist\.offcuts|cabinet-builder\.last)$/.test(k)) localStorage.removeItem(k); });

// Add Joint on two hand-made parts
await reset();
const jointIds = await page.evaluate(() => {
  const app = window.workbench;
  const V = app.vp.target.constructor;
  const board = (name, at, [w, d, h]) => {
    const g = app.doc.newGroup(name);
    const f = g.mesh.addPolygon([new V(0, 0, 0), new V(w, 0, 0), new V(w, d, 0), new V(0, d, 0)]);
    g.mesh.pushPull(f.id, -h);
    g.matrix.makeTranslation(...at);
    app.doc.root.add(g);
    return g.id;
  };
  return app.doc.transact('Boards', () => [board('Stile', [0, 0, 0], [2.5, 0.75, 30]), board('Rail', [2.5, 0, 5], [15, 0.75, 3])]);
});
await page.evaluate((groups) => { window.workbench.setSelection({ groups }); window.workbench.runCommand('joinery.add'); }, jointIds);
await page.locator('.modal select').selectOption('mortise');
await page.click('.modal-footer button:text("Next")');
await page.waitForSelector('.modal-footer button:text("Add Joint")');
await page.click('.modal-footer button:text("Add Joint")');
await page.waitForFunction((id) => window.workbench.doc.findGroup(id).attributes.machining, jointIds[0]);
const joint = await page.evaluate((ids) => {
  const [a, b] = ids.map((id) => window.workbench.doc.findGroup(id));
  const s = b.worldBounds();
  return { faces: a.mesh.faces.size, rail: +(s.max.x - s.min.x).toFixed(4), undo: window.workbench.doc.undoLabel(), kinds: [a, b].map((g) => g.attributes.machining.ops[0].kind) };
}, jointIds);
check('Add Joint cuts a mortise and tenon as one undo step', joint.faces > 6 && joint.rail === 16 && joint.undo === 'Add Joint' && joint.kinds.join() === 'mortise,tenon', joint);
await page.evaluate(() => window.workbench.doc.undo());
check('undo removes the joint from both parts', await page.evaluate((ids) => ids.every((id) => { const g = window.workbench.doc.findGroup(id); return g.mesh.faces.size === 6 && !g.attributes.machining; }), jointIds));

// SMB demo: users can generate an editable cabinet and inspect its cut-list layout.
await reset();
await page.evaluate(() => window.workbench.runCommand('cabinet-demo.insert'));
await page.waitForFunction(() => window.workbench.doc.root.children[0]?.children.length === 6);
const cabinetDemo = await page.evaluate(() => {
  const cabinet = window.workbench.doc.root.children[0];
  return { parts: cabinet.children.length, names: cabinet.children.map((p) => p.name), material: cabinet.children.map((p) => p.attributes.material) };
});
check('built-in sample cabinet inserts six plywood parts', cabinetDemo.parts === 6 &&
  cabinetDemo.material.every((m) => m === 'Plywood'), cabinetDemo);
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('.cutlist-view .cutlist tbody tr');
const cabinetRows = await page.$$eval('.cutlist-view .cutlist tbody tr', (r) => r.map((x) => [...x.children].map((c) => c.textContent)));
// WB-021: the twin sides and the top/bottom are component copies, one line each with qty 2
check('sample cabinet cut list counts its six panels on four lines',
  cabinetRows.length === 4 && cabinetRows.reduce((n, r) => n + Number(r[0]), 0) === 6 && cabinetRows.some((r) => r[0] === '2' && r[1] === 'Side'), cabinetRows);
await page.click('.cutlist-view [data-tab=layout]');
const cabinetSheets = await page.locator('.cutlist-view .cut-sheet').count();
const tooLarge = await page.locator('.cutlist-view .cut-groups .error').count();
check('sample cabinet layout fits plywood stock', cabinetSheets > 0 && tooLarge === 0, { cabinetSheets, tooLarge });
const beforeQuote = await page.locator('.cutlist-view .cut-estimate').innerText();
check('unquoted cabinet stock shows incomplete estimate', beforeQuote.includes('incomplete') && beforeQuote.includes('unquoted'), beforeQuote);
const priceField = page.locator('.cutlist-view input[name="price"]').first();
await priceField.fill('48.75');
await priceField.dispatchEvent('change');
const pricedEstimate = await page.locator('.cutlist-view .cut-estimate').innerText();
check('cabinet material estimate uses whole sheet price', pricedEstimate.includes('$48.75') && pricedEstimate.includes('Estimated stock material total'), pricedEstimate);
await page.screenshot({ path: `${out}/cabinet-cost-estimate.png` });
// Price book: each saved price records its date, offers check-price links, and round-trips through CSV.
const todayIso = await page.evaluate(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; });
const priceMeta = await page.locator('.cutlist-view .cut-price-meta').first().innerText();
const priceLinks = await page.locator('.cutlist-view .cut-price-meta').first().locator('a').evaluateAll((as) => as.map((a) => a.href));
check('saved price shows its date and check-price links', priceMeta.includes(todayIso) && priceMeta.includes('Check price') &&
  priceLinks.some((h) => h.startsWith('https://www.homedepot.com/s/')) && priceLinks.some((h) => h.startsWith('https://www.lowes.com/search')), { priceMeta, priceLinks });
const [bookDownload] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button:has-text("Export prices")')]);
const bookCsv = await (await import('node:fs')).promises.readFile(await bookDownload.path(), 'utf8');
check('price book export includes the sheet price and date', bookCsv.startsWith('material,thickness_in') && bookCsv.includes('48.75') && bookCsv.includes(todayIso), bookCsv);
await page.waitForSelector('.cutlist-view');
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.modal-footer button:has-text("Import prices")')]);
await chooser.setFiles({ name: 'prices.csv', mimeType: 'text/csv', buffer: Buffer.from(bookCsv.replace('48.75', '50.00')) });
await page.waitForFunction(() => document.querySelector('.cutlist-view input[name="price"]')?.value === '50.00', null, { timeout: 5000 }).catch(() => {});
const importedPrice = await page.locator('.cutlist-view input[name="price"]').first().inputValue().catch(() => '');
check('price book import updates the saved price', importedPrice === '50.00', importedPrice);
await page.click('.cutlist-view [data-tab=layout]').catch(() => {});
await page.screenshot({ path: `${out}/price-book.png` });
// explicit price units: board-foot pricing keeps the amount and reprices by purchased volume
const unitSelect = page.locator('.cutlist-view select[name="priceUnit"]').first();
check('price unit defaults to per sheet', (await unitSelect.inputValue()) === 'piece', await unitSelect.inputValue());
await unitSelect.selectOption('board_ft');
await priceField.fill('2.00');
await priceField.dispatchEvent('change');
const bdFtCost = await page.locator('.cutlist-view .cut-cost').first().innerText();
const bdFtEstimate = await page.locator('.cutlist-view .cut-estimate').innerText();
const bdFtSheets = await page.locator('.cutlist-view .cut-sheet').count();
check('board-foot price shows quantity and total', bdFtCost.includes('bd ft') && bdFtEstimate.includes('$' + (bdFtSheets * 48).toFixed(2)), { bdFtCost, bdFtEstimate });
await page.screenshot({ path: `${out}/cabinet-cost-board-ft.png` });
await page.screenshot({ path: `${out}/cabinet-demo.png` });

// Shop views PDF: assembly sheet + one fabrication sheet per unique part, each with a title block
await page.evaluate(() => { delete window.showSaveFilePicker; });
const [shopDownload] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.workbench.runCommand('file.exportDrawing'))]);
const shopPdf = (await (await import('node:fs')).promises.readFile(await shopDownload.path())).toString('latin1');
const shopPages = Number(/\/Count (\d+)/.exec(shopPdf)?.[1] ?? 0);
const partSheets = (shopPdf.match(/\(Part: /g) ?? []).length;
check('shop views PDF has a title block on every sheet', shopPages > 1 && shopPdf.includes(`(1 of ${shopPages})`) && shopPdf.includes(`(${shopPages} of ${shopPages})`), { shopPages });
check('shop views PDF has one fabrication sheet per unique part', partSheets >= 4 && shopPages === partSheets + 1 && shopPdf.includes('(Part: Side)'), { shopPages, partSheets });

await page.keyboard.press('Escape'); // close the Cut List before testing the unsaved-file prompt
// WB-021: drag a part out of the cabinet in the Outliner; it stays where it is in the model.
const shelfBefore = await page.evaluate(() => {
  const shelf = window.workbench.doc.root.children[0].children.find((g) => g.name === 'Shelf');
  const b = shelf.worldBounds();
  return { id: shelf.id, min: b.min.toArray() };
});
// HTML5 drag events with a real DataTransfer, as the browser sends them for a mouse drag
await page.evaluate(() => {
  const item = [...document.querySelectorAll('.outliner .ol-item')].find((i) => i.textContent.endsWith('Shelf'));
  const list = document.querySelector('.outliner');
  const dt = new DataTransfer();
  item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
  list.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  item.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
});
const shelfAfter = await page.evaluate((id) => {
  const app = window.workbench;
  const g = app.doc.findGroup(id);
  return { top: g.parent === app.doc.root, min: g.worldBounds().min.toArray(), undo: app.doc.undoStack.at(-1)?.label };
}, shelfBefore.id);
check('dragging a part out in the Outliner keeps it in place, as one undo step',
  shelfAfter.top && shelfAfter.min.every((v, i) => Math.abs(v - shelfBefore.min[i]) < 1e-6) && shelfAfter.undo === 'Move Out of Group', { shelfBefore, shelfAfter });
if (shelfAfter.undo === 'Move Out of Group') await page.evaluate(() => window.workbench.doc.undo());
// WB-017: dirty model must not be discarded unless the user explicitly chooses it.
await page.evaluate(() => { window.workbench.doc.dirty = true; window.workbench.runCommand('file.new'); });
const unsavedPrompt = page.locator('.modal').filter({ has: page.locator('.modal-head h2', { hasText: 'Unsaved changes' }) });
await unsavedPrompt.waitFor();
const choices = await unsavedPrompt.locator('.modal-footer button').allTextContents();
check('unsaved work offers Save, Don\'t Save and Cancel',
  choices.includes('Save') && choices.includes("Don't Save") && choices.includes('Cancel'), choices);
await unsavedPrompt.locator('.modal-footer button', { hasText: 'Cancel' }).click();
check('Cancel leaves the active cabinet intact', (await state()).groups > 0);
await page.waitForTimeout(200); // runCommand intentionally deduplicates the same command within 150 ms
await page.evaluate(() => window.workbench.runCommand('file.new'));
await unsavedPrompt.waitFor();
await unsavedPrompt.locator('.modal-footer button', { hasText: "Don't Save" }).click();
await page.waitForFunction(() => window.workbench.doc.root.children.length === 0);
check('Don\'t Save creates a new model only after explicit confirmation',
  (await state()).groups === 0);

// WB-027: Cabinet Builder — build a 36" base cabinet with two doors, check parts and cut list, then edit it.
await page.evaluate(() => window.workbench.runCommand('cabinet.build'));
const builder = page.locator('.modal').filter({ has: page.locator('form.cabinet-builder') });
await builder.waitFor();
await builder.locator('[data-type=base]').click();
await builder.locator('input[name=width]').fill('36');
await builder.locator('select[name=doors]').selectOption('2');
await builder.locator('input[name=shelves]').fill('2');
await page.waitForTimeout(100);
const preview = await builder.locator('.cb-summary').innerText();
await page.screenshot({ path: `${out}/cabinet-builder.png` });
await builder.locator('.modal-footer button.primary').click();
await page.waitForFunction(() => window.workbench.doc.root.children.some((g) => g.attributes?.cabinet));
const built = await page.evaluate(() => {
  const cab = window.workbench.doc.root.children.find((g) => g.attributes?.cabinet);
  const b = cab.worldBounds();
  return { name: cab.name, parts: cab.children.map((p) => p.name), width: b.max.x - b.min.x, height: b.max.z - b.min.z, comps: window.workbench.doc.components.map((c) => c.name) };
});
check('Cabinet Builder builds a 36" base cabinet with two doors and two shelves',
  built.name === 'Base cabinet 36 × 24 × 34 1/2' && Math.abs(built.width - 36) < 1e-6 && Math.abs(built.height - 34.5) < 1e-6 &&
  built.parts.includes('Left door') && built.parts.includes('Shelf 2') && built.comps.includes('Door') && preview.includes('Door'), { built, preview });
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('.cutlist-view .cutlist tbody tr');
const cabRows = await page.$$eval('.cutlist-view .cutlist tbody tr', (r) => r.map((x) => [...x.children].map((c) => c.textContent)));
check('its cut list counts sides, shelves and doors as pairs and keeps the 1/4" back separate',
  ['Side', 'Shelf', 'Door'].every((n) => cabRows.some((r) => r[1] === n && r[0] === '2')) && cabRows.some((r) => r[1] === 'Back' && r[3] === '1/4"'), cabRows);
await page.click('[role=tab][data-tab=layout]');
await page.screenshot({ path: `${out}/cabinet-builder-layout.png` });
await page.keyboard.press('Escape');
await page.evaluate(() => window.workbench.runCommand('cabinet.edit'));
await builder.waitFor();
check('Edit Cabinet opens with the cabinet\'s own numbers', (await builder.locator('input[name=width]').inputValue()).startsWith('3\' 0'), await builder.locator('input[name=width]').inputValue());
await builder.locator('input[name=width]').fill('30');
await builder.locator('.modal-footer button.primary').click();
await page.waitForFunction(() => window.workbench.doc.root.children.some((g) => g.name.startsWith('Base cabinet 30')));
const edited = await page.evaluate(() => {
  const app = window.workbench;
  const cab = app.doc.root.children.find((g) => g.attributes?.cabinet);
  const b = cab.worldBounds();
  return { w: b.max.x - b.min.x, undo: app.doc.undoStack.at(-1)?.label, cabinets: app.doc.root.children.length };
});
check('Edit Cabinet rebuilds it in place as one undo step', Math.abs(edited.w - 30) < 1e-6 && edited.undo.startsWith('Edit Base cabinet 36') && edited.cabinets === 1, edited);

// Shaker doors and a run: two base cabinets with matching uppers, one cut list.
await page.evaluate(() => window.workbench.runCommand('cabinet.build'));
await builder.waitFor();
await builder.locator('[data-type=base]').click();
await builder.locator('select[name=doors]').selectOption('1');
await builder.locator('select[name=doorStyle]').selectOption('shaker');
await builder.locator('input[name=stileWidth]').waitFor();
await builder.locator('input[name=run]').fill('15, 24');
await builder.locator('input[name=uppers]').check();
await page.waitForTimeout(100);
const runPreview = await builder.locator('.cb-summary').innerText();
await page.screenshot({ path: `${out}/cabinet-run-builder.png` });
await builder.locator('.modal-footer button.primary').click();
await page.waitForFunction(() => window.workbench.doc.root.children.some((g) => g.attributes?.cabinetRun));
const runInfo = await page.evaluate(() => {
  const run = window.workbench.doc.root.children.find((g) => g.attributes?.cabinetRun);
  return { cabinets: run.children.map((c) => c.name) };
});
check('a run builds two base cabinets with matching shaker wall cabinets',
  runInfo.cabinets.length === 4 && runInfo.cabinets.filter((n) => n.startsWith('Wall cabinet')).length === 2 && runPreview.includes('side by side'), { runInfo, runPreview });
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('.cutlist-view .cutlist tbody tr');
const runRows = await page.$$eval('.cutlist-view .cutlist tbody tr', (r) => r.map((x) => [...x.children].map((c) => c.textContent)));
check('the run\'s cut list has stiles, rails and panels in poplar and plywood',
  runRows.some((r) => r[1] === 'Stile' && r[2] === 'Poplar') && runRows.some((r) => r[1] === 'Rail') && runRows.some((r) => r[1] === 'Panel' && r[3] === '1/4"'), runRows);
await page.click('[role=tab][data-tab=layout]');
await page.screenshot({ path: `${out}/cabinet-run-layout.png` });
await page.keyboard.press('Escape');
await page.evaluate(() => window.workbench.vp.zoomExtents?.(window.workbench.modelBounds()));
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/cabinet-run-model.png` });

// Room Planner + WB-018: insert a room, add a door, dimension a wall with the Dimension tool,
// resize the room and check the dimension follows; delete the wall and check it is flagged.
await reset();
await page.evaluate(() => window.workbench.runCommand('room-planner.insert-room'));
await page.waitForSelector('.modal form');
await page.click('.modal-footer button.primary');
await page.waitForFunction(() => window.workbench.doc.root.children[0]?.children.length === 5);
const roomInfo = await page.evaluate(() => {
  const room = window.workbench.doc.root.children[0];
  return room.children.map((g) => g.name);
});
check('room inserts a floor and four walls', ['Floor', 'South wall', 'East wall', 'North wall', 'West wall'].every((n) => roomInfo.includes(n)), roomInfo);
await page.evaluate(() => {
  const wb = window.workbench;
  const south = wb.doc.root.children[0].children.find((g) => g.name === 'South wall');
  wb.setSelection({ groups: [south.id] });
  wb.runCommand('room-planner.add-door');
});
await page.waitForSelector('.modal form');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(150);
const doorCount = await page.evaluate(() => window.workbench.doc.root.children[0].children.find((g) => g.name === 'South wall').attributes.roomWall.openings.length);
check('door is added to the selected wall', doorCount === 1, doorCount);
await page.evaluate(() => { const wb = window.workbench; wb.setSelection({ groups: [] }); wb.vp.setStandardView('iso', wb.modelBounds()); wb.setTool('dimension'); });
await settleFrames();
for (const [x, y, z] of [[-4.5, 0, 96], [148.5, 0, 96]]) {
  const [px, py] = await proj(x, y, z);
  await page.mouse.move(px, py);
  await page.waitForTimeout(60);
  await page.mouse.click(px, py);
  await page.waitForTimeout(60);
}
{
  const [px, py] = await proj(72, -30, 96);
  await page.mouse.move(px, py);
  await page.waitForTimeout(60);
  await page.mouse.click(px, py);
}
await page.keyboard.press('Escape');
const dimInfo = await page.evaluate(() => window.workbench.doc.dimensions.map((d) => ({ refA: !!d.refA, refB: !!d.refB, a: d.a, b: d.b })));
check('Dimension tool attaches both ends to wall corners', dimInfo.length === 1 && dimInfo[0].refA && dimInfo[0].refB, dimInfo);
await page.evaluate(() => { const wb = window.workbench; wb.setSelection({ groups: [wb.doc.root.children[0].id] }); wb.runCommand('room-planner.edit-room'); });
await page.waitForSelector('.modal form');
await page.fill('.modal form input[id^="f_length_"]', '180');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(150);
const dimAfter = await page.evaluate(() => {
  const d = window.workbench.doc.dimensions[0];
  return { len: Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1], d.b[2] - d.a[2]), detached: !!d.detached, label: document.querySelector('.dim-label')?.textContent };
});
check('attached dimension follows a room resize', Math.abs(dimAfter.len - 189) < 1e-6 /* 180 + 2 × 4.5 in walls */ && !dimAfter.detached, dimAfter);
await page.evaluate(() => window.workbench.vp.setStandardView('iso', window.workbench.modelBounds()));
await settleFrames();
await page.screenshot({ path: `${out}/room-planner.png` });
await page.evaluate(() => {
  const wb = window.workbench;
  const south = wb.doc.root.children[0].children.find((g) => g.name === 'South wall');
  wb.doc.transact('Delete wall', () => south.parent.remove(south));
});
await settleFrames();
const detached = await page.evaluate(() => ({ flag: !!window.workbench.doc.dimensions[0].detached, cls: document.querySelector('.dim-label')?.className ?? '' }));
check('dimension is flagged when its wall is deleted', detached.flag && detached.cls.includes('detached'), detached);

// WB-006: RV planner — insert a starter plan, resize a shared block, save → reopen, undo.
await reset();
await page.evaluate(() => window.workbench.runCommand('rv-planner.insert-plan'));
await page.waitForSelector('.modal form');
await page.selectOption('.modal form select[id^="f_template_"]', 'trailer-24');
await page.click('.modal-footer button.primary');
await page.waitForFunction(() => window.workbench.doc.root.children[0]?.children.length > 1);
const rvSizes = () => page.evaluate(() => {
  const plan = window.workbench.doc.root.children[0];
  const size = (g) => { const b = g.localBounds().getSize(new (window.workbench.vp.target.constructor)()); return [+b.x.toFixed(3), +b.y.toFixed(3), +b.z.toFixed(3)]; };
  return plan.children.map((g) => ({ id: g.id, kind: g.attributes.rvBlock, comp: g.componentId, size: size(g) }));
});
let rv = await rvSizes();
const benches = rv.filter((b) => b.kind === 'dinette-bench');
check('RV starter plan inserts a footprint and appliance blocks', rv.some((b) => b.kind === 'floor') && rv.length === 12 &&
  benches.length === 2 && benches[0].comp === benches[1].comp, rv);
await page.evaluate((id) => window.workbench.setSelection({ groups: [id] }), benches[0].id);
await page.evaluate(() => window.workbench.runCommand('rv-planner.resize-block'));
await page.waitForSelector('.modal form');
await page.fill('.modal form input[id^="f_width_"]', '24');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(150);
rv = await rvSizes();
check('resizing one RV block resizes its copies', rv.filter((b) => b.kind === 'dinette-bench').every((b) => b.size[0] === 24), rv);
const reopened = await page.evaluate(() => {
  const a = window.workbench;
  a.doc.load(a.doc.serialize());
  const plan = a.doc.root.children[0];
  return plan.children.filter((g) => g.attributes.rvBlock === 'dinette-bench').map((g) => g.componentId);
});
check('RV plan survives save → reopen with shared blocks', reopened.length === 2 && reopened[0] != null && reopened[0] === reopened[1], reopened);
await page.evaluate(() => window.workbench.vp.zoomExtents?.(window.workbench.modelBounds()));
await page.waitForTimeout(150);
await page.screenshot({ path: `${out}/rv-floor-plan.png` });

// WB-010: 3-point arc with a typed radius, then WB-007: sweep a profile along it.
await reset();
const clickAt = async (...w) => {
  const [x, y] = await proj(...w);
  await page.mouse.move(x - 5, y - 5);
  await page.mouse.move(x, y, { steps: 4 });
  await page.waitForTimeout(40);
  await page.mouse.click(x, y);
  await page.waitForTimeout(40);
};
const hoverAt = async (...w) => {
  const [x, y] = await proj(...w);
  await page.mouse.move(x, y, { steps: 4 });
  await page.waitForTimeout(40);
};
await page.evaluate(() => window.workbench.setTool('arc3'));
await clickAt(0, 0, 0);
await hoverAt(6, 0, 0);
await page.keyboard.type('6');
await page.keyboard.press('Enter');
await hoverAt(9, 4, 0);
await page.screenshot({ path: `${out}/arc3.png` });
await page.keyboard.type('5r');
await page.keyboard.press('Enter');
const arc3 = await page.evaluate(() => {
  const wb = window.workbench;
  const vs = [...wb.doc.root.mesh.verts.values()];
  return { edges: wb.doc.root.mesh.lines.size, off: Math.max(...vs.map((p) => Math.abs(Math.hypot(p.x - 3, p.y - 4) - 5))), undo: wb.doc.undoLabel() };
});
check('3-point arc with a typed length and radius', arc3.edges === 12 && arc3.off < 1e-5 && arc3.undo === '3-Point Arc', arc3);

await reset();
await page.evaluate(() => {
  const wb = window.workbench;
  const V = wb.vp.target.constructor;
  wb.doc.transact('Setup', () => {
    const m = wb.doc.root.mesh;
    const ids = [[0, 0, 0], [0, 30, 0], [30, 30, 0]].map((p) => m.vertexAt(new V(...p)));
    m.addLine(ids[0], ids[1]);
    m.addLine(ids[1], ids[2]);
    m.addPolygon([[-3, 0, 0], [3, 0, 0], [3, 0, 6], [-3, 0, 6]].map((p) => new V(...p)));
  });
  wb.vp.setStandardView('iso', wb.modelBounds());
  wb.setTool('followme');
});
await settleFrames();
await clickAt(1, 0, 4);
await hoverAt(22, 30, 0);
await page.screenshot({ path: `${out}/follow-me-preview.png` });
await clickAt(22, 30, 0);
const swept = async () => ({ ...(await state()), volume: await volume(), undo: await page.evaluate(() => window.workbench.doc.undoLabel()) });
let fm = await swept();
check('Follow Me sweeps a profile along a two-edge path', fm.groups === 1 && fm.faces === 10 && Math.abs(Math.abs(fm.volume) - 36 * 60) < 0.5 && fm.undo === 'Follow Me', fm);
await settleFrames();
await page.screenshot({ path: `${out}/follow-me.png` });
await page.evaluate(() => window.workbench.doc.undo());
fm = await swept();
check('undo Follow Me brings the profile back', fm.groups === 0 && fm.faces === 1, fm);

// Follow Me around a preselected face
await page.evaluate(() => {
  const wb = window.workbench;
  const V = wb.vp.target.constructor;
  wb.doc.clear();
  const base = wb.doc.transact('Setup', () => {
    const m = wb.doc.root.mesh;
    const f = m.addPolygon([[0, 0, 0], [40, 0, 0], [40, 24, 0], [0, 24, 0]].map((p) => new V(...p)));
    m.addPolygon([[20, 0, 0], [20, -4, 0], [20, -4, 5], [20, 0, 5]].map((p) => new V(...p)));
    return f.id;
  });
  wb.vp.setStandardView('iso', wb.modelBounds());
  wb.setSelection({ faces: [base] });
  wb.setTool('followme');
});
await settleFrames();
await clickAt(20, -2, 3);
fm = await swept();
check('Follow Me goes around a selected face', fm.groups === 1 && Math.abs(Math.abs(fm.volume) - (48 * 32 - 40 * 24) * 5) < 0.5, fm);

// Live dimensions: the label changes during the drag, and Escape puts it back.
await reset();
await makeBox(20, 20, 4);
await page.evaluate(() => {
  const wb = window.workbench;
  const m = wb.doc.root.mesh;
  const V = wb.vp.target.constructor;
  const ref = (x, y, z) => ({ group: 0, vertex: m.findVertex(new V(x, y, z)), local: [x, y, z] });
  wb.doc.transact('Dimension', () => wb.doc.dimensions.push({ id: wb.doc.nextItemId++, a: [20, 0, 0], b: [20, 0, 4], offset: [4, 0, 0], refA: ref(20, 0, 0), refB: ref(20, 0, 4) }));
});
const dimState = () => page.evaluate(() => {
  const d = window.workbench.doc.dimensions[0];
  return { len: +Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1], d.b[2] - d.a[2]).toFixed(4), label: document.querySelector('.dim-label')?.textContent, detached: !!d.detached };
});
const dim0 = await dimState();
await page.keyboard.press('p');
await clickAt(10, 10, 4);
{
  const [x, y] = await proj(10, 10, 4);
  await page.mouse.move(x, y - 70, { steps: 5 });
  await settleFrames();
}
const dim1 = await dimState();
await page.keyboard.press('Escape');
await settleFrames();
const dim2 = await dimState();
check('attached dimension updates while dragging and reverts on Escape',
  dim0.len === 4 && dim1.len > 4.5 && dim1.label !== dim0.label && !dim1.detached && dim2.len === 4 && dim2.label === dim0.label, { dim0, dim1, dim2 });

// A dimension on another copy of a component follows an edit made in the first copy.
const compDim = await page.evaluate(() => {
  const wb = window.workbench;
  const V = wb.vp.target.constructor;
  wb.doc.clear();
  const [A, B] = wb.doc.transact('Setup', () => {
    const part = wb.doc.newGroup('Part');
    const inner = wb.doc.newGroup('Inner');
    part.add(inner);
    inner.mesh.addPolygon([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]].map((p) => new V(...p)));
    wb.doc.root.add(part);
    const id = wb.doc.nextItemId++;
    wb.doc.components.push({ id, name: 'Part' });
    part.componentId = id;
    const copy = wb.doc.duplicateGroup(part);
    copy.matrix.makeTranslation(30, 0, 0);
    return [part, copy];
  });
  const bi = B.children[0];
  const ref = (x) => ({ group: bi.id, vertex: bi.mesh.findVertex(new V(x, 0, 0)), local: [x, 0, 0] });
  wb.doc.transact('Dimension', () => wb.doc.dimensions.push({ id: wb.doc.nextItemId++, a: [30, 0, 0], b: [40, 0, 0], offset: [0, -4, 0], refA: ref(0), refB: ref(10) }));
  wb.enterGroup(A.id);
  wb.enterGroup(A.children[0].id);
  wb.doc.transact('Stretch', () => { for (const p of wb.context.mesh.verts.values()) if (p.x === 10) p.x = 16; });
  const d = wb.doc.dimensions[0];
  return { len: d.b[0] - d.a[0], detached: !!d.detached };
});
check('dimension on a component copy follows edits to the original', compDim.len === 16 && !compDim.detached, compDim);

// Cutting profiles: a real download, at true size, with the hole and the pocket told apart.
await reset();
await page.evaluate(() => {
  const wb = window.workbench;
  const V = wb.vp.target.constructor;
  const ring = (x, r) => Array.from({ length: 24 }, (_, i) => new V(x + r * Math.cos((i * Math.PI) / 12), 6 + r * Math.sin((i * Math.PI) / 12), 0.75));
  wb.doc.transact('Setup', () => {
    const g = wb.doc.newGroup('Panel');
    wb.doc.root.add(g);
    const m = g.mesh;
    m.pushPull(m.addPolygon([[0, 0], [24, 0], [24, 12], [0, 12]].map(([x, y]) => new V(x, y, 0))).id, -0.75);
    m.pushPull(m.addPolygon(ring(6, 2)).id, -0.75);
    m.pushPull(m.addPolygon(ring(16, 3)).id, -0.25);
  });
  window.showSaveFilePicker = undefined; // plain downloads can be read back here
});
const exportProfile = async (format, unit) => {
  await page.evaluate(() => { window.workbench.runCommand('file.exportProfiles'); });
  await page.waitForSelector('.modal form');
  const selects = await page.$$('.modal form select');
  await selects[0].selectOption(format);
  await selects[1].selectOption(unit);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button.primary')]);
  const chunks = [];
  for await (const c of await dl.createReadStream()) chunks.push(c);
  await page.waitForTimeout(200); // a repeated command is ignored for a moment
  return { name: dl.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') };
};
const dxf = await exportProfile('dxf', 'mm');
check('DXF export is in millimetres with cut and pocket layers',
  dxf.name.endsWith('-profiles.dxf') && /\$INSUNITS\r\n 70\r\n4\r\n/.test(dxf.text) && /\r\n609\.6\r\n/.test(dxf.text) && dxf.text.includes('CUT_INNER') && dxf.text.includes('POCKET_6_35MM') && dxf.text.split('\r\nCIRCLE\r\n').length === 3,
  { name: dxf.name, length: dxf.text.length });
const svgFile = await exportProfile('svg', 'in');
const svgSize = await page.evaluate((text) => {
  const d = document.createElement('div');
  d.innerHTML = text.replace(/^<\?xml.*\?>/, '');
  document.body.append(d);
  const r = d.querySelector('svg').getBoundingClientRect();
  const c = d.querySelector('#CUT_INNER circle').getBBox();
  d.remove();
  return { w: r.width / 96, h: r.height / 96, hole: c.width };
}, svgFile.text);
check('SVG export measures 24 x 12 in when the browser draws it', Math.abs(svgSize.w - 24) < 0.01 && Math.abs(svgSize.h - 12) < 0.01 && Math.abs(svgSize.hole - 4) < 0.001, svgSize);

// Custom shortcuts: assign, refuse a collision, move the keys, survive a restart.
const activeTool = () => page.evaluate(() => window.workbench.tool.id);
const row = (id) => `.shortcuts-editor tr[data-id="${id}"]`;
await page.keyboard.press('Escape');
await page.evaluate(() => window.workbench.runCommand('help.shortcuts'));
await page.click(`${row('tool:line')} .shortcut-key`);
await page.keyboard.press('p');
const clash = await page.textContent(`${row('tool:line')} .shortcut-note`);
check('shortcut collision is refused and names the owner', clash.includes('Already used by Push/Pull') && (await page.evaluate(() => window.workbench.tools.get('line').shortcut)) === 'L', clash);
await page.click(`${row('tool:line')} .shortcut-replace`);
const swapped = await page.evaluate(() => ['line', 'pushpull'].map((t) => window.workbench.tools.get(t)?.shortcut ?? null));
check('shortcut can be moved from the other action', swapped[0] === 'P' && swapped[1] === null, swapped);
await page.click(`${row('command:file.import')} .shortcut-key`);
await page.keyboard.press('Escape');
check('Escape cancels recording and keeps the dialog open', !!(await page.$('.shortcuts-editor')) && !(await page.$('.shortcut-key.recording')));
await page.click(`${row('tool:circle')} .shortcut-key`);
await page.keyboard.press('Control+Alt+k');
await page.click('.modal-footer button.primary');
await page.keyboard.press('p');
check('new shortcut works at once', (await activeTool()) === 'line', await activeTool());
await page.evaluate(() => { window.workbench.doc.dirty = false; });
await page.reload();
await page.waitForFunction(() => window.workbench);
await page.keyboard.press('p');
const kept = await activeTool();
await page.keyboard.press('Control+Alt+k');
const kept2 = await activeTool();
const tip = await page.getAttribute('.tool-btn[aria-label="Line"]', 'title');
check('shortcuts survive a restart, on the toolbar too', kept === 'line' && (process.platform === 'darwin' || kept2 === 'circle') && tip === 'Line (P)', { kept, kept2, tip });
await page.evaluate(() => window.workbench.runCommand('help.shortcuts'));
if (process.argv[3]) await page.screenshot({ path: `${out}/shortcuts.png` });
await page.click('.shortcuts-reset-all');
await page.click('.modal-footer button.primary');
await page.keyboard.press('p');
check('Reset All brings the built-in keys back', (await activeTool()) === 'pushpull', await activeTool());

// ---- Sprint 07
const read = async (d) => (await import('node:fs')).promises.readFile(await d.path());
const newModel = () => page.evaluate(() => { const d = window.workbench.doc; d.clear(); });
// WB-022/WB-019: an L-shaped part and a small part that fits its notch, the same in the list, CSV and PDF
await newModel();
await page.evaluate(() => {
  const app = window.workbench;
  app.doc.transact('L parts', () => {
    const add = (name, pts) => {
      const g = app.doc.newGroup(name);
      const V = app.vp.target.constructor;
      const [lo, hi] = [0, 0.75].map((z) => pts.map(([x, y]) => g.mesh.newVertex(new V(x, y, z))));
      g.mesh.addFace([...lo].reverse());
      g.mesh.addFace(hi);
      pts.forEach((_, i) => { const j = (i + 1) % pts.length; g.mesh.addFace([lo[i], lo[j], hi[j], hi[i]]); });
      g.attributes.material = 'Plywood';
      app.doc.root.add(g);
    };
    add('Corner shelf', [[0, 0], [40, 0], [40, 30], [16, 30], [16, 80], [0, 80]]);
    add('Cleat', [[0, 0], [20, 0], [20, 40], [0, 40]]);
  });
});
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('.cutlist-view');
const lRows = await page.$$eval('table.cutlist tbody tr', (r) => r.map((x) => x.textContent));
await page.click('.cutlist-view [data-tab=layout]');
const lSheets = await page.locator('.cut-sheet').count();
const lCorners = await page.$$eval('.cut-sheet polygon', (ps) => ps.map((p) => p.getAttribute('points').split(' ').length));
check('L-shaped part is listed with its notch and the small part nests inside it',
  lRows.some((t) => t.includes('L-shaped') && t.includes(`2' 0" × 4' 2"`)) && lSheets === 1 && lCorners.join() === '6,4', { lRows, lSheets, lCorners });
await page.screenshot({ path: `${out}/cutlist-lshape.png` });
const [lCsv] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button:text("Download CSV")')]);
const lCsvText = (await read(lCsv)).toString();
await page.waitForSelector('.cutlist-view');
const [lPdf] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button:text("Download PDF")')]);
const lPdfText = (await read(lPdf)).toString('latin1');
check('CSV and PDF carry the same notch', lCsvText.includes(',24.0000,50.0000') && lPdfText.includes(`(L-shaped: cut a 2' 0" x 4' 2" notch from one corner)`), lCsvText.split('\n').slice(0, 3));
await page.waitForSelector('.cutlist-view');

// WB-023: values finer than the display precision, and a setting the stock can't take, across a restart
const setCut = async (name, value) => {
  await page.locator(`.cutlist-view input[name=${name}]`).first().fill(value);
  await page.locator(`.cutlist-view input[name=${name}]`).first().dispatchEvent('change');
  await page.waitForTimeout(50);
};
await page.click('.cutlist-view [data-tab=layout]');
await setCut('kerf', '3/32');
await setCut('margin', '40');
const tooWide = await page.locator('.cut-group .error').allInnerTexts();
await setCut('kerf', 'banana');
await page.evaluate(() => { window.workbench.doc.dirty = false; });
await page.reload();
await page.waitForFunction(() => window.workbench);
await page.evaluate(() => {
  const app = window.workbench;
  app.doc.transact('Part', () => { const g = app.doc.newGroup('P'); const V = app.vp.target.constructor;
    g.mesh.addFace([[0, 0], [5, 0], [5, 9], [0, 9]].map(([x, y]) => g.mesh.newVertex(new V(x, y, 0)))); g.attributes.material = 'Plywood'; app.doc.root.add(g); });
});
await page.evaluate(() => window.workbench.doc.clear());
await page.evaluate(() => {
  const app = window.workbench;
  const cmd = [...app.commands.values()].find((c) => /sample cabinet/i.test(c.label));
  return cmd.run();
});
await page.evaluate(() => window.workbench.runCommand('cutlist.show'));
await page.waitForSelector('.cutlist-view');
await page.click('.cutlist-view [data-tab=layout]');
const after = await page.evaluate(() => ['kerf', 'margin'].map((n) => document.querySelector(`.cutlist-view input[name=${n}]`).value));
check('a trim margin too big for the stock is explained, and the dialog still opens after a restart',
  tooWide.some((t) => t.includes('no usable cutting area')) && after[0] === '0.09375"' && after[1] === `3' 4"`, { tooWide, after });
await setCut('margin', '0');
check('correcting the margin lays the parts out again', (await page.locator('.cut-sheet').count()) > 0 && (await page.locator('.cut-group .error').count()) === 0);
await setCut('kerf', '1/8');
await page.keyboard.press('Escape');

// WB-020: the printed views are cut where the active section is, and follow undo
await page.evaluate(() => { delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; }); // headless Chrome has no file picker to answer
const shopViews = async () => {
  await page.waitForTimeout(200);
  const [d] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => window.workbench.runCommand('file.exportDrawing'))]);
  return (await read(d)).toString('latin1');
};
await page.evaluate(() => { const d = window.workbench.doc; d.transact('Section', () => d.sections.push({ id: d.nextItemId++, point: [0, 0, 10], normal: [0, 0, 1], active: true })); });
const cutPdf = await shopViews();
await (await import('node:fs')).promises.writeFile(`${out}/shop-section.pdf`, cutPdf, 'latin1');
await page.evaluate(() => window.workbench.doc.undo());
const wholePdf = await shopViews();
check('printed shop views show the active section, and lose it on undo', cutPdf.includes('(Section cut at Z = 10", +Z side removed') && !wholePdf.includes('Section cut'));

// Sprint 10: sheets, section styles, assembly steps and drilling
const plansOf = () => page.evaluate(() => structuredClone(window.workbench.doc.root.attributes.plans ?? null));
await page.evaluate(() => {
  const d = window.workbench.doc;
  d.dirty = false;
  d.clear();
  const V = window.workbench.vp.target.constructor;
  const box = (name, at, size) => {
    const g = d.newGroup(name);
    g.mesh.pushPull(g.mesh.addPolygon([[0, 0], [size[0], 0], [size[0], size[1]], [0, size[1]]].map(([x, y]) => new V(x, y, 0))).id, -size[2]);
    g.matrix.makeTranslation(...at);
    d.root.add(g);
    return g;
  };
  d.transact('Setup', () => {
    const side = box('Left side', [0, 0, 0], [0.75, 12, 30]);
    side.attributes.machining = { size: [0.75, 12, 30], ops: [{ kind: 'drill', face: 'right face', width: 5 / 25.4, depth: 0.5, length: 0, from: 'front edge', offset: 2, from2: 'bottom edge', offset2: 4, count: 3, spacing: 5, note: 'shelf pins', pos: { at: [0.75, 2, 4], dir: [-1, 0, 0], step: [0, 0, 5] } }] };
    box('Right side', [23.25, 0, 0], [0.75, 12, 30]);
    box('Shelf', [0.75, 0, 15], [22.5, 12, 0.75]);
    d.sections.push({ id: d.nextItemId++, point: [12, 6, 15], normal: [0, -1, 0], active: false });
  });
});
await page.evaluate(() => { window.workbench.runCommand('file.sheets'); });
await page.waitForSelector('.plan-paper svg');
await page.selectOption('.plan-editor select[name=addView]', { index: 8 });
await page.waitForFunction(() => document.querySelectorAll('.plan-paper g#HATCH path').length > 0);
let plans = await plansOf();
check('a section view is added to the sheet, hatched, and saved in the model', plans.sheets[0].views.length === 5 && plans.sheets[0].views[4].dir === 'section');
await page.selectOption('.plan-editor select[name=fill]', 'part');
await page.selectOption('.plan-editor select[name=hidden]', 'dash');
const chosenBox = await page.locator('.plan-chosen').boundingBox();
const paperBox = await page.locator('.plan-paper svg').boundingBox();
await page.mouse.move(chosenBox.x + chosenBox.width / 2, chosenBox.y + chosenBox.height / 2);
await page.mouse.down();
await page.mouse.move(chosenBox.x + chosenBox.width / 2 + paperBox.width / 11, chosenBox.y + chosenBox.height / 2 + 1, { steps: 4 });
await page.mouse.up();
const moved = (await plansOf()).sheets[0].views[4].at[0] - plans.sheets[0].views[4].at[0];
check('dragging a view moves it true to the paper', Math.abs(moved - 1) < 0.05, { moved });
await page.click('.plan-editor button:text-is("Undo")');
check('undo in the sheet window puts the view back', (await plansOf()).sheets[0].views[4].at[0] === plans.sheets[0].views[4].at[0]);
await page.click('.plan-editor button:text-is("Redo")');
await page.screenshot({ path: `${out}/sheets.png` });
const sheetFile = async (label) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click(`.modal-footer button:text("${label}")`)]); await page.waitForSelector('.plan-paper svg'); return { name: d.suggestedFilename(), text: (await read(d)).toString('latin1') }; };
const sheetPdf = await sheetFile('Export PDF');
const sheetSvg = await sheetFile('Export SVG');
const sheetDxf = await sheetFile('Export DXF');
await (await import('node:fs')).promises.writeFile(`${out}/sheets.pdf`, sheetPdf.text, 'latin1');
check('sheets export at paper size as PDF, SVG and DXF',
  sheetPdf.text.includes('/MediaBox [0 0 792 612]') && sheetPdf.text.includes('not a certified fabrication drawing') && sheetSvg.text.includes('width="11in" height="8.5in"') && sheetDxf.text.includes('HATCH') && sheetDxf.name.endsWith('.dxf'),
  { pdf: sheetPdf.name, svg: sheetSvg.name, dxf: sheetDxf.name });
await page.keyboard.press('Escape');
const revisited = await page.evaluate(() => { const d = window.workbench.doc; const t = d.serialize(); d.load(t); return d.root.attributes.plans.sheets[0].views.length; });
check('sheets are still there after saving and opening', revisited === 5);

await page.waitForTimeout(200);
await page.evaluate(() => { window.workbench.runCommand('file.assembly'); });
await page.waitForSelector('.plan-step');
const steps = await page.$$eval('.plan-step', (e) => e.map((s) => s.querySelector('input').value));
await page.fill('.plan-step textarea', 'Glue and clamp');
await page.locator('.plan-step textarea').first().blur();
await page.screenshot({ path: `${out}/assembly.png` });
const [stepsFile] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button:text("Export PDF")')]);
const stepsPdf = (await read(stepsFile)).toString('latin1');
await (await import('node:fs')).promises.writeFile(`${out}/assembly.pdf`, stepsPdf, 'latin1');
check('assembly steps name every part by its ID and print the notes', steps.length === 3 && stepsPdf.includes('(Glue and clamp)') && /\(P\d+ Left side\)/.test(stepsPdf) && stepsPdf.includes('Drill 5 mm'), { steps });
await page.waitForSelector('.plan-step');
await page.keyboard.press('Escape');
await page.evaluate(() => { const d = window.workbench.doc; d.transact('Move', () => d.root.children[2].matrix.elements[14]++); });
await page.waitForTimeout(200);
await page.evaluate(() => { window.workbench.runCommand('file.assembly'); });
await page.waitForSelector('.plan-stale');
check('a moved part marks its step as out of date', (await page.$$('.plan-bad')).length === 1);
await page.click('.plan-stale button');
await page.waitForFunction(() => !document.querySelector('.plan-stale'));
await page.keyboard.press('Escape');

const drillFile = async (format) => {
  await page.waitForTimeout(200);
  await page.evaluate(() => { window.workbench.runCommand('file.exportProfiles'); });
  await page.waitForSelector('.modal form');
  await page.locator('.modal form select').nth(0).selectOption(format);
  await page.locator('.modal form select').nth(1).selectOption('mm');
  await page.locator('.modal form .row.checkbox', { hasText: 'drilling' }).locator('input').check();
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('.modal-footer button.primary')]);
  return (await read(d)).toString('latin1');
};
const drillDxf = await drillFile('dxf');
const drillCsv = await drillFile('csv');
check('drilling exports as circles on a layer with diameter and depth, and as a table with part IDs',
  drillDxf.split('\r\nCIRCLE\r\n').length === 4 && drillDxf.includes('DRILL_D5MM_Z12_7MM') && /P\d+,"Left side",[\d.]+,101\.6,5,12\.7,DRILL_D5MM_Z12_7MM,"shelf pins"/.test(drillCsv) && drillCsv.includes('Units,millimetres'));
await page.evaluate(() => { const d = window.workbench.doc; d.dirty = false; });

// WB-017: undo after a save is unsaved work; a failed save stops; discarded work stays gone; unreadable work is kept
await page.evaluate(() => { const d = window.workbench.doc; d.dirty = false; d.undo(); });
check('undo after a save counts as unsaved work', await page.evaluate(() => window.workbench.doc.dirty));
await page.evaluate(() => window.workbench.doc.redo());
await page.evaluate(() => {
  window.realPicker = window.showSaveFilePicker;
  window.showSaveFilePicker = async () => ({ name: 'x.wb3d', createWritable: async () => ({ write: async () => { throw new Error('disk full'); }, close: async () => {} }) });
  window.workbench.runCommand('file.new');
});
await unsavedPrompt.waitFor();
await unsavedPrompt.locator('.modal-footer button.primary').click();
await page.waitForFunction(() => [...document.querySelectorAll('.toast.error')].some((t) => t.textContent.includes('disk full')));
check('a failed save keeps the model open and unsaved', await page.evaluate(() => window.workbench.doc.dirty && window.workbench.doc.root.children.length > 0));
await page.evaluate(() => { window.showSaveFilePicker = window.realPicker; });
await page.waitForFunction(() => localStorage.getItem('workbench3d.autosave'));
await page.evaluate(() => {
  const app = window.workbench;
  const other = JSON.parse(app.doc.serialize());
  other.root.children = [];
  app.openFileText(JSON.stringify(other), 'other.wb3d');
});
await unsavedPrompt.waitFor();
await unsavedPrompt.locator('.modal-footer button', { hasText: "Don't Save" }).click();
await page.waitForFunction(() => window.workbench.fileName === 'other.wb3d');
check('work given up with Don\'t Save does not come back at the next start', await page.evaluate(() => localStorage.getItem('workbench3d.autosave') === null));
const future = JSON.stringify({ name: 'Future', doc: { format: 'workbench3d', version: 99, root: { children: [{}] } } });
await page.evaluate((v) => localStorage.setItem('workbench3d.autosave', v), future);
await page.reload();
await page.waitForSelector('.modal-head h2:text("Recovered work needs attention")');
await page.click('.modal-footer button:text("Keep for Later")');
await page.evaluate(() => { const d = window.workbench.doc; d.transact('Edit', () => d.root.add(d.newGroup('New work'))); });
await page.waitForFunction(() => localStorage.getItem('workbench3d.autosave'));
const keptWork = await page.evaluate(() => localStorage.getItem('workbench3d.autosave.unreadable'));
check('an autosave this version can\'t open is kept while new work autosaves', keptWork === future, keptWork);
await page.evaluate(() => { window.workbench.doc.dirty = false; localStorage.removeItem('workbench3d.autosave.unreadable'); localStorage.removeItem('workbench3d.autosave'); });

// ---- Sprint 12: editing ergonomics, shaping, locks, isolate, drawing plane and Outliner moves
const wb = (fn, arg) => page.evaluate(fn, arg);
const toScreen = async (p) => {
  const [x, y] = await wb((w) => { const { vp } = window.workbench; const s = vp.project(new vp.target.constructor(...w)); return [s.x, s.y]; }, p);
  const b = await canvas2.boundingBox();
  return [b.x + x, b.y + y];
};
const canvas2 = await page.$('canvas.viewport-canvas');
const glide = async (p) => { const [x, y] = await toScreen(p); await page.mouse.move(x - 5, y - 5); await page.mouse.move(x, y, { steps: 4 }); await page.waitForTimeout(60); return [x, y]; };
const tap = async (p, opts) => { const [x, y] = await glide(p); await page.mouse.click(x, y, opts); await page.waitForTimeout(60); };
const enter = async (text) => { await page.keyboard.type(text); await page.keyboard.press('Enter'); await page.waitForTimeout(60); };
const runCmd = async (id) => { await page.waitForTimeout(170); await wb((c) => window.workbench.runCommand(c), id); };
/** Boxes as groups: [name, x, y, z, w, d, h]. */
const scene12 = (boxes) => wb((list) => {
  const app = window.workbench;
  const V = app.vp.target.constructor;
  app.doc.clear();
  app.resetModes();
  app.setTool('select');
  for (const [name, x, y, z, w, d, h] of list) {
    const g = app.doc.newGroup(name);
    const f = g.mesh.addPolygon([[0, 0], [w, 0], [w, d], [0, d]].map(([a, b]) => new V(a, b, 0)));
    g.mesh.pushPull(f.id, -h);
    g.matrix.makeTranslation(x, y, z);
    app.doc.root.add(g);
  }
  app.doc.load(app.doc.serialize());
  app.clearSelection();
  app.vp.setStandardView('iso', app.modelBounds());
}, boxes);
const rootMesh = () => wb(() => { const m = window.workbench.doc.root.mesh; return { faces: m.faces.size, verts: [...m.verts.values()].map((v) => v.toArray()), lines: m.lines.size }; });
const label12 = () => wb(() => window.workbench.doc.undoLabel());

// drag to draw, in one stroke
await scene12([]);
await wb(() => window.workbench.vp.lookAt(new window.workbench.vp.target.constructor(20, -40, 60), new window.workbench.vp.target.constructor(20, 10, 0)));
const drag12 = async (a, b) => { await glide(a); await page.mouse.down(); await glide(b); await page.mouse.up(); await page.waitForTimeout(60); };
await wb(() => window.workbench.setTool('rect'));
await drag12([0, 0, 0], [20, 12, 0]);
const dragged = await rootMesh();
check('dragging with Rectangle draws one', dragged.faces === 1 && (await label12()) === 'Rectangle', { faces: dragged.faces });
await wb(() => window.workbench.setTool('circle'));
await drag12([34, 6, 0], [39, 6, 0]);
await wb(() => window.workbench.setTool('line'));
await drag12([0, -8, 0], [20, -8, 0]);
const strokes = await rootMesh();
await glide([30, -14, 0]);
check('dragging draws a circle, and a line that does not carry on', strokes.faces === 2 && strokes.lines === 1 && (await wb(() => window.workbench.tool.points.length)) === 0, { faces: strokes.faces, lines: strokes.lines });

// fillet and chamfer with the mouse, retyping, and a size that doesn't fit
await scene12([]);
await wb(() => {
  const app = window.workbench;
  const V = app.vp.target.constructor;
  const f = app.doc.root.mesh.addPolygon([[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0]].map((p) => new V(...p)));
  app.doc.root.mesh.pushPull(f.id, -4);
  app.doc.load(app.doc.serialize());
  app.vp.setStandardView('iso', app.modelBounds());
  app.setTool('select');
});
await tap([13, 0, 4]);
check('an edge running away from the camera can be clicked anywhere along it', (await wb(() => window.workbench.selection.edges.size)) === 1);
await tap([10, 12, 4]);
await wb(() => window.workbench.setTool('fillet'));
await enter('4s');
await tap([10, 12, 4]);
await enter('9');
const tooDeep = await wb(() => [...document.querySelectorAll('.toast.error')].some((t) => t.textContent.includes('doesn’t fit')));
check('a radius that does not fit is explained and changes nothing', tooDeep && (await rootMesh()).faces === 6);
await enter('1');
const roundTop = (await rootMesh()).faces;
await enter('2');
const again12 = await rootMesh();
check('a selected face rounds all its edges, and retyping changes the radius', roundTop === 6 + 16 && again12.faces === 22 && again12.verts.some((v) => Math.abs(v[0] - 2) < 1e-6 && Math.abs(v[1] - 2) < 1e-6 && v[2] === 4) && (await wb(() => window.workbench.doc.undoStack.length)) === 1, { roundTop, faces: again12.faces });
if (process.argv[3]) await page.screenshot({ path: `${out}/fillet.png` });
await page.keyboard.press('Control+z');
check('one undo takes the whole fillet back', (await rootMesh()).faces === 6);

// taper, divide and subdivide through their dialogs
await wb(() => window.workbench.setTool('select'));
await tap([10, 12, 4]);
await runCmd('tools.taper');
await page.waitForSelector('.modal form');
await page.locator('.modal form input').nth(0).fill('2');
await page.locator('.modal form input').nth(1).fill('3');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(80);
const tapered = await rootMesh();
check('Taper narrows the end from a measured length back', tapered.faces === 10 && tapered.verts.some((v) => v.join() === '2,2,4') && tapered.verts.some((v) => v.join() === '0,0,1'), { faces: tapered.faces });
await runCmd('edit.undo');
await wb(() => { const a = window.workbench; const f = [...a.doc.root.mesh.faces.values()].find((x) => a.doc.root.mesh.normal(x).z > 0.9); a.setSelection({ faces: [f.id] }); });
await runCmd('tools.subdivide');
await page.waitForSelector('.modal form');
await page.locator('.modal form input').nth(0).fill('4');
await page.click('.modal-footer button.primary');
await page.waitForTimeout(80);
check('Subdivide makes a 4 × 2 grid as one step', (await rootMesh()).faces === 5 + 8 && (await label12()) === 'Subdivide');

// a plane that is neither ground nor face
await scene12([]);
await wb(() => { const V = window.workbench.vp.target.constructor; window.workbench.vp.lookAt(new V(10, -50, 50), new V(10, 5, 3)); });
await page.click('.toolbar .tool-btn[aria-label="Drawing Plane"]');
await tap([0, 0, 0]);
await tap([20, 0, 0]);
await enter('30');
check('a drawing plane tilted 30° is set and shown', (await wb(() => Math.abs(window.workbench.drawPlane.n.z - Math.cos(Math.PI / 6)) < 1e-9)) && (await page.locator('.mode-chip').count()) === 1);
await tap([2, 0, 0]);
await glide([12, 5 * Math.cos(Math.PI / 6), 2.5]);
await enter('10,8');
const sloped = await rootMesh();
check('a rectangle on it is true size on the slope', sloped.faces === 1 && Math.abs(Math.max(...sloped.verts.map((v) => v[2])) - 4) < 1e-3 && Math.abs(Math.max(...sloped.verts.map((v) => v[1])) - 8 * Math.cos(Math.PI / 6)) < 1e-3, sloped.verts);
if (process.argv[3]) await page.screenshot({ path: `${out}/drawing-plane.png` });
await page.click('.mode-chip button');
check('Clear Plane goes back to the ground', await wb(() => window.workbench.drawPlane === null));

// locked tags
const row12 = (name) => page.locator('.outliner .ol-item', { hasText: name });
await scene12([['Left', 0, 0, 0, 10, 10, 4], ['Right', 30, 0, 0, 10, 10, 4], ['Case', 60, 0, 0, 10, 10, 4]]);
await wb(() => { const d = window.workbench.doc; d.transact('Tag', () => { d.tags.push({ name: 'Frame', visible: true }); d.root.children[0].tag = 'Frame'; }); });
await page.locator('.panel summary', { hasText: 'Tags' }).click();
await page.click('.tags .lock');
await tap([5, 5, 4]);
const lockSays = await wb(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('Frame is locked')));
const lockedText = await wb(() => window.workbench.doc.serialize());
await wb(() => window.workbench.setTool('eraser'));
await tap([5, 5, 4]);
await wb(() => window.workbench.setTool('paint'));
await tap([5, 5, 4]);
await wb(() => window.workbench.setTool('select'));
await runCmd('edit.selectAll');
const allButLocked = await wb(() => window.workbench.selection.groups.size);
check('a locked part can\'t be picked, erased or painted, and says why', lockSays && allButLocked === 2 && (await wb(() => window.workbench.doc.serialize())) === lockedText, { lockSays, allButLocked });
if (process.argv[3]) await page.screenshot({ path: `${out}/locked-tag.png` });
await page.click('.tags .lock');
await tap([5, 5, 4]);
check('unlocking makes it editable again', (await wb(() => window.workbench.selection.groups.size)) === 1);
await page.locator('.panel summary', { hasText: 'Tags' }).click();

// isolate
await tap([35, 5, 4]);
await page.keyboard.press('Shift+I');
await page.waitForTimeout(80);
const alone = await wb(() => { const b = window.workbench.modelBounds(); return [b.min.x, b.max.x]; });
await runCmd('edit.selectAll');
check('Isolate shows and selects only the chosen part', alone.join() === '30,40' && (await wb(() => window.workbench.selection.groups.size)) === 1 && (await wb(() => window.workbench.doc.undoStack.length)) === 3, { alone });
await wb(() => window.workbench.setTool('rect'));
await tap([33, -8, 0]);
await glide([37, -5, 0]);
await enter('4,3');
check('drawing outside the isolated part shows everything again', (await wb(() => !window.workbench.isolated)) && (await page.locator('.mode-chip').count()) === 0 && (await rootMesh()).faces === 1);

// Outliner: move two parts at once, by mouse and by command, without moving them in the model
await scene12([['Left', 0, 0, 0, 10, 10, 4], ['Right', 30, 0, 0, 10, 10, 4], ['Case', 60, 0, 0, 10, 10, 4]]);
await wb(() => { const d = window.workbench.doc; d.root.children[2].matrix.multiply(d.root.children[2].matrix.clone().makeRotationZ(0.5)); });
const placed = () => wb(() => Object.fromEntries([...window.workbench.doc.root.walk()].slice(1).map((g) => [g.name, { in: g.parent.name, at: g.worldMatrix().toArray().map((v) => +v.toFixed(6)) }])));
const was12 = await placed();
await row12('Left').click();
await row12('Right').click({ modifiers: ['Control'] });
await row12('Right').dragTo(row12('Case'));
await page.waitForTimeout(80);
const now12 = await placed();
check('dragging two selected parts into a turned group keeps both where they were', now12.Left.in === 'Case' && now12.Right.in === 'Case' && ['Left', 'Right'].every((n) => now12[n].at.every((v, i) => Math.abs(v - was12[n].at[i]) < 1e-5)) && (await wb(() => window.workbench.doc.undoStack.length)) === 1, now12);
await runCmd('edit.moveTo');
await page.waitForSelector('.modal form');
await page.locator('.modal form select').selectOption({ label: 'Top level of the model' });
await page.click('.modal-footer button.primary');
await page.waitForTimeout(80);
const back12 = await placed();
check('Move to Group… does the same from the keyboard', back12.Left.in === 'Model' && back12.Right.in === 'Model' && back12.Left.at.every((v, i) => Math.abs(v - was12.Left.at[i]) < 1e-5));

// shortcut presets and files
await runCmd('help.shortcuts');
await page.locator('.shortcuts-sets select').selectOption('left');
check('a preset changes the keys in one go', (await wb(() => window.workbench.tools.get('move').shortcut)) === 'W');
await page.click('.shortcuts-undo');
check('and can be undone', (await wb(() => window.workbench.tools.get('move').shortcut)) === 'M');
const keyFile = JSON.stringify({ format: 'workbench3d-shortcuts', version: 1, shortcuts: { 'tool:move': 'L', 'tool:rect': 'Escape', 'tool:nothing': 'K', 'tool:circle': 'Y' } });
await wb((text) => { window.showOpenFilePicker = async () => [{ name: 'keys.json', getFile: async () => new File([text], 'keys.json') }]; }, keyFile);
await page.click('.shortcuts-import');
await page.waitForSelector('.shortcuts-summary li');
const imported12 = await wb(() => ({ keys: ['move', 'circle', 'rect', 'line'].map((t) => window.workbench.tools.get(t).shortcut ?? null), said: [...document.querySelectorAll('.shortcuts-summary li')].map((l) => l.textContent) }));
check('an imported file is used where it can be, and the rest is listed', imported12.keys.join() === 'L,Y,R,' && imported12.said.length === 3, imported12);
if (process.argv[3]) await page.screenshot({ path: `${out}/shortcut-presets.png` });
await page.click('.shortcuts-reset-all');
await page.keyboard.press('Escape');
await wb(() => { window.workbench.doc.dirty = false; localStorage.removeItem('workbench3d.autosave'); });

check('no page errors', errors.length === 0, errors);
await browser.close();
