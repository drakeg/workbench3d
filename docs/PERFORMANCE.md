# Performance on large models

`npm run bench` opens the built app in headless Chrome, makes models of 50, 300 and 1000 parts (a third of them component copies) and times what people wait for. CI runs it on every pull request, shows the table in the job summary and keeps `bench.json` with the screenshots.

```bash
npm run build && npx vite preview --port 4173 &
CHROME_PATH=/path/to/chrome npm run bench
```

A step fails when, at 1000 parts, its median time is over budget, or when it takes more than 7 times as long as at 300 parts (the model is 3.3 times bigger, and work that grows with the square of the model would take 11 times as long). Steps under 40 ms are too short to judge by growth. Budgets are about 3 to 10 times the baseline, because shared CI machines vary: they catch large regressions, not small ones.

## Baseline

December 24, 2026. Chrome 159, 2 cores of a 2.1 GHz Xeon, no graphics card (SwiftShader draws in software). Median times.

| Step | What it times | 50 parts | 300 parts | 1000 parts | Budget at 1000 |
|---|---|---:|---:|---:|---:|
| redraw | Rebuild the view and draw it | 84 ms | 167 ms | 321 ms | 1500 ms |
| edit | Move one part, as one undo step | 4 ms | 22 ms | 92 ms | 600 ms |
| drag | One mouse move while dragging a part | 7 ms | 43 ms | 183 ms | 900 ms |
| undo | One Undo | 5 ms | 27 ms | 113 ms | 700 ms |
| save | Turn the model into file text | 0.2 ms | 2 ms | 5 ms | 60 ms |
| open | Read file text and show the model | 3 ms | 30 ms | 105 ms | 500 ms |
| cutList | Open the Cut List, nesting included (remeasured December 25: earlier runs also counted a PDF download) | 5 ms | 17 ms | 40 ms | 500 ms |
| sheet | Open Drawing Sheets: four hidden-line views from scratch (added December 25) | 42 ms | 138 ms | 688 ms | 2500 ms |
| file size | | 26 KB | 154 KB | 514 KB | |

## Known limits

- **Dragging at 1000 parts is about 5 updates a second on this machine.** Every mouse move restores the whole model and rebuilds the whole view. Rebuilding only the parts that changed is the next improvement.
- **Undo keeps up to 200 full copies of the model as text.** At 1000 parts that can reach about 100 MB. Memory use is worked out from the file size here, not measured.
- Redraw is software-drawn here. Computers with a graphics card should be faster, but have not been measured.
- The packaged Windows and Linux apps and the native Mac app are not benchmarked.
- The parts are plain boxes in a limited set of sizes. Curved parts and cut lists where every part is different will be slower.
