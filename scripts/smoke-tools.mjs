// Tool regression (WB-024): works every modelling tool with real keys and mouse moves in headless Chrome.
// For each tool: it starts from its key (or toolbar button), Escape in mid-gesture leaves the model alone,
// the finished edit matches the stored model and picture, and Undo and Redo are exact.
// Usage: CHROME_PATH=... node scripts/smoke-tools.mjs [url] [screenshot-dir] [--update]
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync } from 'node:fs';

const update = process.argv.includes('--update');
const [base = 'http://localhost:4173/', out = '.'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const SNAP = new URL('../tests/snapshots/tools.json', import.meta.url);
const stored = update ? {} : JSON.parse(readFileSync(SNAP, 'utf8'));
const taken = {};

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const url = `${base}?platform=linux&theme=light`; // the same keys and colours wherever this runs
await page.goto(url);
await page.waitForFunction(() => window.workbench);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem('workbench3d.welcomed', '1');
});
await page.reload();
await page.waitForFunction(() => window.workbench);

let failed = 0;
const check = (label, cond, info) => {
  if (!cond) failed++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}`, cond || info === undefined ? '' : JSON.stringify(info));
};

const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const canvas = await (await page.$('canvas.viewport-canvas')).boundingBox();
const at = async (p) => {
  const [x, y] = await page.evaluate((w) => {
    const { vp } = window.workbench;
    const s = vp.project(new vp.target.constructor(...w));
    return [s.x, s.y];
  }, p);
  return [canvas.x + x, canvas.y + y];
};
const hover = async (p) => {
  const [x, y] = await at(p);
  await page.mouse.move(x - 5, y - 5);
  await page.mouse.move(x, y, { steps: 4 }); // like a hand, so inference settles
  await frames();
};
const click = async (p) => {
  await hover(p);
  const [x, y] = await at(p);
  await page.mouse.click(x, y);
  await frames();
};
const type = async (text) => {
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await frames();
};
const key = (k) => page.keyboard.press(k);

/** Start models, made directly so each case tests one tool. */
const setups = {
  empty: () => {},
  box: () =>
    page.evaluate(() => {
      const { doc, vp } = window.workbench;
      const V = vp.target.constructor;
      const f = doc.root.mesh.addPolygon([[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0]].map((p) => new V(...p)));
      doc.root.mesh.pushPull(f.id, -4);
    }),
  part: async () => {
    await setups.box();
    await page.evaluate(() => {
      const { doc } = window.workbench;
      doc.makeGroup(doc.root, [...doc.root.mesh.faces.keys()], [], [], 'Part');
    });
  },
  path: () =>
    page.evaluate(() => {
      const { doc, vp } = window.workbench;
      const V = vp.target.constructor;
      const m = doc.root.mesh;
      const ids = [[0, 0, 0], [0, 30, 0], [30, 30, 0]].map((p) => m.vertexAt(new V(...p)));
      m.addLine(ids[0], ids[1]);
      m.addLine(ids[1], ids[2]);
      m.addPolygon([[-3, 0, 0], [3, 0, 0], [3, 0, 6], [-3, 0, 6]].map((p) => new V(...p)));
    }),
};
const selectPart = () => page.evaluate(() => window.workbench.setSelection({ groups: [window.workbench.doc.root.children[0].id] }));

/** start: the gesture's first half (Escape is tried after it). finish: the rest. */
const CASES = [
  { id: 'select', from: 'box', start: () => hover([10, 10, 4]), finish: async () => { await click([10, 10, 4]); await key('Delete'); }, undo: null },
  { id: 'eraser', from: 'part', start: () => hover([10, 10, 4]), finish: () => click([10, 10, 4]), undo: 'Erase' },
  { id: 'paint', from: 'box', start: () => hover([10, 10, 4]), finish: () => click([10, 10, 4]), undo: 'Paint' },
  { id: 'line', from: 'empty', start: async () => { await click([0, 0, 0]); await hover([8, 0, 0]); }, finish: () => type('10'), undo: 'Line' },
  { id: 'rect', from: 'empty', start: async () => { await click([0, 0, 0]); await hover([15, 10, 0]); }, finish: () => type('24,12'), undo: 'Rectangle' },
  { id: 'arc', from: 'empty', start: async () => { await click([0, 0, 0]); await hover([10, 0, 0]); await type('10'); await hover([5, 3, 0]); }, finish: () => type('5'), undo: 'Arc' },
  { id: 'arc3', from: 'empty', start: async () => { await click([0, 0, 0]); await hover([6, 0, 0]); await type('6'); await hover([9, 4, 0]); }, finish: () => type('5r'), undo: '3-Point Arc' },
  { id: 'circle', from: 'empty', start: async () => { await click([0, 0, 0]); await hover([5, 0, 0]); }, finish: () => type('6'), undo: 'Circle' },
  { id: 'polygon', from: 'empty', start: async () => { await click([0, 0, 0]); await hover([5, 0, 0]); }, finish: () => type('6'), undo: 'Polygon' },
  { id: 'pushpull', from: 'box', start: async () => { await click([10, 10, 4]); await hover([10, 10, 9]); }, finish: () => type('6'), undo: 'Push/Pull' },
  { id: 'followme', from: 'path', start: async () => { await click([1, 0, 4]); await hover([22, 30, 0]); }, finish: () => click([22, 30, 0]), undo: 'Follow Me' },
  { id: 'offset', from: 'box', start: async () => { await click([10, 0.5, 4]); await hover([10, 6, 4]); }, finish: () => type('2'), undo: 'Offset' },
  { id: 'fillet', from: 'box', start: async () => { await click([10, 0, 4]); await hover([10, 3, 4]); }, finish: () => type('3'), undo: 'Fillet' },
  { id: 'chamfer', from: 'box', start: async () => { await click([10, 0, 4]); await hover([10, 3, 4]); }, finish: () => type('2'), undo: 'Chamfer' },
  { id: 'move', from: 'part', before: selectPart, start: async () => { await click([0, 0, 0]); await hover([12, 0, 0]); }, finish: () => type('15'), undo: 'Move' },
  { id: 'rotate', from: 'part', before: selectPart, start: async () => { await click([0, 0, 0]); await click([10, 0, 0]); await hover([0, 10, 0]); }, finish: () => type('90'), undo: 'Rotate' },
  { id: 'scale', from: 'part', before: selectPart, start: async () => { await click([20, 10, 2]); await hover([26, 10, 2]); }, finish: () => type('30"'), undo: 'Scale' },
  { id: 'tape', from: 'box', start: async () => { await click([10, 0, 4]); await hover([10, 2, 4]); }, finish: () => type('3'), undo: 'Guide' },
  { id: 'dimension', from: 'box', start: async () => { await click([6, 0, 0]); await hover([6, -6, 0]); }, finish: () => click([6, -6, 0]), undo: 'Dimension' },
  { id: 'section', from: 'box', start: async () => { await click([10, 0, 2]); await hover([10, 5, 2]); }, finish: () => type('10'), undo: 'Section Plane' },
];
const CAMERA = ['orbit', 'pan', 'zoom'];

const text = () => page.evaluate(() => window.workbench.doc.serialize());
const steps = () => page.evaluate(() => window.workbench.doc.undoStack.length);
const selected = (id) => page.waitForFunction((t) => window.workbench.tool?.id === t, id, { timeout: 1500 }).then(() => true, () => false);

/** What the model is, in numbers that don't depend on ids. */
const model = () =>
  page.evaluate(() => {
    const { doc } = window.workbench;
    const r = (v) => +v.toFixed(2) || 0;
    const d = { faces: 0, edges: 0, lines: 0, groups: 0, area: 0, volume: 0, colors: [] };
    for (const g of doc.root.walk()) {
      if (g !== doc.root) d.groups++;
      const W = g.worldMatrix();
      d.lines += g.mesh.lines.size;
      d.edges += [...g.mesh.allEdges()].length;
      for (const f of g.mesh.faces.values()) {
        d.faces++;
        if (f.color) d.colors.push(f.color);
        for (const t of g.mesh.triangulateFace(f)) {
          const [a, b, c] = t.map((id) => g.mesh.v(id).clone().applyMatrix4(W));
          d.volume += a.dot(b.clone().cross(c)) / 6;
          d.area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
        }
      }
    }
    const b = doc.bounds();
    const len = (x) => r(Math.hypot(...x.a.map((v, i) => v - x.b[i])));
    return {
      ...d, area: r(d.area), volume: r(d.volume),
      min: b.isEmpty() ? null : b.min.toArray().map(r), max: b.isEmpty() ? null : b.max.toArray().map(r),
      guides: doc.guides.map((g) => ({ point: g.point.map(r), dir: (g.dir ?? []).map((v) => Math.abs(r(v))) })),
      dimensions: doc.dimensions.map(len),
      sections: doc.sections.map((s) => ({ point: r(s.point.reduce((t, v, i) => t + v * s.normal[i], 0)), normal: s.normal.map(r) })),
    };
  });

// The picture is stored as a small grid of brightness averages: a missing face, wrong colour or lost
// cut shows, while antialiasing differences between Chrome builds do not.
const GRID = [48, 30];
const picture = async (flat) => {
  await page.evaluate((close) => {
    const wb = window.workbench;
    wb.clearSelection();
    wb.setTool('orbit'); // no grips or hover left in the picture
    const box = wb.modelBounds();
    // fixed views, so a part in the wrong place shows; drawn outlines are thin, so look closer
    box.min.set(...(close ? [-7, -7, 0] : [-20, -10, 0]));
    box.max.set(...(close ? [16, 13, 0] : [40, 35, 10]));
    wb.vp.setStandardView(close ? 'top' : 'iso', box);
  }, flat);
  await frames();
  return page.evaluate(async ([gw, gh]) => {
    const img = new Image();
    img.src = window.workbench.vp.screenshot();
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    const sum = new Float64Array(gw * gh);
    const count = new Float64Array(gw * gh);
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        const cell = Math.floor((y * gh) / c.height) * gw + Math.floor((x * gw) / c.width);
        const i = (y * c.width + x) * 4;
        sum[cell] += 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2];
        count[cell]++;
      }
    return btoa(String.fromCharCode(...sum.map((v, i) => Math.round(v / count[i]))));
  }, GRID);
};
const pictureDiff = (a, b) => {
  const [x, y] = [Buffer.from(a, 'base64'), Buffer.from(b, 'base64')];
  if (x.length !== y.length) return { max: 255, mean: 255 };
  let max = 0;
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    const d = Math.abs(x[i] - y[i]);
    max = Math.max(max, d);
    sum += d;
  }
  return { max, mean: +(sum / x.length).toFixed(3) };
};
// max catches a lost, moved or repainted part; mean allows the faint ground grid to be drawn a little
// differently (0.5 between two Chrome builds) but not a change of shade across the view.
const LIMIT = { max: 9, mean: 1 };
const same = (d) => d.max <= LIMIT.max && d.mean <= LIMIT.mean;

async function open(from) {
  await page.evaluate(() => {
    const wb = window.workbench;
    wb.doc.clear();
    wb.setTool('select');
  });
  await setups[from]();
  await page.evaluate(() => {
    const wb = window.workbench;
    wb.doc.load(wb.doc.serialize()); // a clean start: no history, tidy ids
    wb.clearSelection();
    wb.vp.setStandardView('iso', wb.modelBounds());
  });
  await frames();
}

/** The tool's own key, or its toolbar button when it has none. */
async function pick(id) {
  const how = await page.evaluate((t) => {
    const wb = window.workbench;
    const tool = wb.tools.get(t);
    return { shortcut: tool.shortcut, name: tool.name };
  }, id);
  if (how.shortcut) await key(how.shortcut);
  else await page.click(`.toolbar .tool-btn[aria-label="${how.name}"]`);
  return { ok: await selected(id), how: how.shortcut || 'toolbar' };
}

const known = await page.evaluate(() => [...window.workbench.tools.keys()]);
const covered = new Set([...CASES.map((c) => c.id), ...CAMERA]);
const DIALOG_TOOLS = new Set(['lumber', 'steel', 'cutlist', 'cabinet-builder', 'plane']); // open a dialog, or don't change the model; smoke.mjs covers them
check('every tool has a case here', known.every((id) => covered.has(id) || DIALOG_TOOLS.has(id)), known.filter((id) => !covered.has(id)));

for (const c of CASES) {
  await open(c.from);
  if (c.before) await c.before();
  const picked = await pick(c.id);
  check(`${c.id}: starts from ${picked.how}`, picked.ok);
  const before = await text();

  await c.start();
  await key('Escape');
  await frames();
  check(`${c.id}: Escape leaves the model as it was`, (await text()) === before && (await steps()) === 0);

  await open(c.from);
  if (c.before) await c.before();
  await pick(c.id);
  const plain = await text();
  await c.start();
  await c.finish();
  await frames();
  const after = await text();
  const label = await page.evaluate(() => window.workbench.doc.undoLabel());
  const m = await model();
  check(`${c.id}: one undo step${c.undo ? ` named "${c.undo}"` : ''}`, (await steps()) === 1 && after !== plain && (!c.undo || label === c.undo), { steps: await steps(), label });

  await key('Control+z');
  await frames();
  check(`${c.id}: Undo is exact`, (await text()) === plain);
  await key('Control+y');
  await frames();
  check(`${c.id}: Redo is exact`, (await text()) === after);

  const image = await picture(c.from === 'empty');
  taken[c.id] = { model: m, image };
  if (update) continue;
  const want = stored[c.id];
  check(`${c.id}: model matches its snapshot`, JSON.stringify(m) === JSON.stringify(want?.model), { got: m, want: want?.model });
  const d = want ? pictureDiff(image, want.image) : { max: 255, mean: 255 };
  check(`${c.id}: picture matches its snapshot`, same(d), d);
  if (!same(d)) await page.screenshot({ path: `${out}/tool-${c.id}-mismatch.png` });
}

// The picture check must be able to fail: different tools' results have to look different to it.
const shots = Object.entries(taken);
const closest = shots.slice(1).map(([id, t], i) => ({ id, ...pictureDiff(t.image, shots[i][1].image) })).sort((a, b) => a.max - b.max)[0];
const blind = shots.filter(([id, t], i) => i && same(pictureDiff(t.image, shots[i - 1][1].image))).map(([id]) => id);
check('picture snapshots tell the results apart', blind.length === 0, blind);
console.log('closest pair', JSON.stringify(closest), 'limit', JSON.stringify(LIMIT));

for (const id of CAMERA) {
  await open('box');
  const picked = await pick(id);
  const before = await text();
  const cam = () => page.evaluate(() => JSON.stringify([window.workbench.vp.persp.position, window.workbench.vp.target]));
  const was = await cam();
  const [x, y] = await at([10, 10, 4]);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 40, { steps: 6 });
  await page.mouse.up();
  await frames();
  check(`${id}: from ${picked.how}, a drag moves the camera and not the model`, picked.ok && (await cam()) !== was && (await text()) === before && (await steps()) === 0);
}

check('no page errors', errors.length === 0, errors);
await browser.close();
if (update) {
  writeFileSync(SNAP, JSON.stringify(taken, null, 1) + '\n');
  console.log(`wrote ${SNAP.pathname}`);
}
console.log(failed ? `${failed} failed` : 'all passed');
if (failed) process.exitCode = 1;
