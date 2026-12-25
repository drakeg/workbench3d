// Times the work people wait for on 50, 300 and 1000 part models, in the real app, and fails when a
// step goes over budget or grows much faster than the model (WB-033). See docs/PERFORMANCE.md.
// Usage: CHROME_PATH=... node scripts/bench.mjs [url] [--json file] [--no-budget]
import { chromium } from 'playwright-core';
import { appendFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';

const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const jsonFile = jsonAt >= 0 ? args.splice(jsonAt, 2)[1] : null;
const enforce = !args.includes('--no-budget');
const url = args.find((a) => !a.startsWith('--')) ?? 'http://localhost:4173/';

const SIZES = [50, 300, 1000];
/** Most milliseconds (median) each step may take at 1000 parts. */
const BUDGET = {
  redraw: 1500, edit: 600, drag: 900, undo: 700, save: 60, open: 500, cutList: 500, sheet: 2500,
};
/** 300 -> 1000 parts is 3.3x the model. Time may grow this much more; n² work would be 11x. */
const MAX_GROWTH = 7;
/** Steps quicker than this at 1000 parts are too short to judge growth by. */
const GROWTH_FLOOR_MS = 40;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

/** Runs in the page: a shop model of plywood and lumber parts, a third of them component copies. */
async function measure(n) {
  const app = window.workbench;
  const { doc } = app;
  const V = app.vp.target.constructor;
  const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const time = (fn, runs = 7) => {
    fn(); // warm up
    const t = [];
    for (let i = 0; i < runs; i++) {
      const s = performance.now();
      fn();
      t.push(performance.now() - s);
    }
    return median(t);
  };
  doc.clear();
  doc.transact('Bench model', () => {
    let twin = null;
    for (let i = 0; i < n; i++) {
      const at = [(i % 25) * 30, Math.floor(i / 25) * 30, 0];
      let g;
      if (i % 3 === 2) g = doc.duplicateGroup(twin);
      else {
        g = doc.newGroup(`Part ${i % 40}`);
        const [w, d, h] = [6 + (i % 20), 10 + (i % 13), i % 2 ? 0.75 : 1.5];
        const f = g.mesh.addPolygon([new V(0, 0, 0), new V(w, 0, 0), new V(w, d, 0), new V(0, d, 0)]);
        g.mesh.pushPull(f.id, -h);
        g.attributes = { material: i % 2 ? 'Plywood' : 'Pine' };
        doc.root.add(g);
        if (i % 3 === 1) {
          doc.groupToComponent(g);
          twin = g;
        }
      }
      g.matrix.makeTranslation(...at);
    }
  });
  const parts = doc.root.children.length;
  const first = doc.root.children[0].id;
  app.vp.zoomExtents(app.modelBounds());
  const out = {};
  out.redraw = time(() => {
    app.refresh();
    app.vp.screenshot(); // renders now, so the GPU work is counted too
  });
  let dx = 1;
  out.edit = time(() => doc.transact('Move', () => (doc.findGroup(first).matrix.elements[12] += dx)));
  out.drag = time(() => {
    const live = app.live('Drag');
    live.apply(() => (doc.findGroup(first).matrix.elements[12] += dx));
    live.cancel();
  });
  const edits = [];
  for (let i = 0; i < 5; i++) {
    const s = performance.now();
    doc.undo();
    edits.push(performance.now() - s);
  }
  out.undo = median(edits);
  let text;
  out.save = time(() => (text = doc.serialize()));
  out.open = time(() => doc.load(text));
  const cut = [];
  for (let i = 0; i < 3; i++) {
    const s = performance.now();
    app.runCommand('cutlist.show');
    while (!document.querySelector('.cut-group')) await new Promise((r) => setTimeout(r, 1));
    cut.push(performance.now() - s);
    document.querySelector('.modal-footer button').click(); // Close: the last button downloads and comes back
    while (document.querySelector('.modal')) await new Promise((r) => setTimeout(r, 1));
    await new Promise((r) => setTimeout(r, 250)); // a repeated command is ignored for a moment
  }
  out.cutList = median(cut);
  const sheets = [];
  for (let i = 0; i < 3; i++) {
    const s = performance.now();
    app.runCommand('file.sheets'); // four hidden-line views, worked out from scratch each time
    while (!document.querySelector('.plan-paper svg')) await new Promise((r) => setTimeout(r, 1));
    sheets.push(performance.now() - s);
    document.querySelector('.modal-footer button').click();
    while (document.querySelector('.modal')) await new Promise((r) => setTimeout(r, 1));
    await new Promise((r) => setTimeout(r, 250));
  }
  out.sheet = median(sheets);
  return { parts, fileKB: Math.round(text.length / 1024), ms: out };
}

const results = [];
for (const n of SIZES) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  await page.goto(url);
  await page.waitForFunction(() => window.workbench);
  await page.evaluate(() => localStorage.setItem('workbench3d.welcomed', '1'));
  await page.reload();
  await page.waitForFunction(() => window.workbench);
  const r = await page.evaluate(measure, n);
  if (r.parts !== n) throw new Error(`Bench model has ${r.parts} parts, expected ${n}`);
  results.push(r);
  console.error(`${n} parts: ${JSON.stringify(r.ms)}`);
  await page.close();
}
const chrome = browser.version();
await browser.close();

const [, mid, big] = results;
const rows = Object.keys(BUDGET).map((step) => {
  const growth = big.ms[step] / Math.max(mid.ms[step], 0.1);
  const over = big.ms[step] > BUDGET[step];
  const steep = big.ms[step] > GROWTH_FLOOR_MS && growth > MAX_GROWTH;
  return { step, ms: results.map((r) => r.ms[step]), growth, budget: BUDGET[step], ok: !over && !steep, why: over ? 'over budget' : steep ? 'grows too fast' : '' };
});
const table = [
  `| Step | ${SIZES.map((n) => `${n} parts`).join(' | ')} | Growth 300→1000 | Budget at 1000 | |`,
  `|---|${SIZES.map(() => '---:').join('|')}|---:|---:|---|`,
  ...rows.map((r) => `| ${r.step} | ${r.ms.map((v) => `${v.toFixed(1)} ms`).join(' | ')} | ${r.growth.toFixed(1)}x | ${r.budget} ms | ${r.ok ? 'ok' : `**${r.why}**`} |`),
  `| file size | ${results.map((r) => `${r.fileKB} KB`).join(' | ')} | | | |`,
].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Large-model benchmarks\n\n${table}\n`);
if (jsonFile) writeFileSync(jsonFile, JSON.stringify({ date: new Date().toISOString(), chrome, cpu: cpus()[0]?.model, cores: cpus().length, results }, null, 2) + '\n');
for (const r of rows) if (!r.ok) console.log(`FAIL ${r.step}: ${r.why}`);
if (enforce && rows.some((r) => !r.ok)) process.exitCode = 1;
