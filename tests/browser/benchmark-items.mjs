// Run against a local Pages tree. Timings include worker messaging and delivery of the first page.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = new URL(process.env.DEMO_URL ?? "http://127.0.0.1:8000/compras-py/");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const page = await browser.newPage();
  // Isolate the item workspace and its lazy loads from the title demo.
  await page.route("**/benchmark-fixture", route => route.fulfill({ contentType: "text/html", body: "<title>Item worker benchmark</title>" }));
  await page.goto(new URL("benchmark-fixture", base).href);
  const timings = await page.evaluate(async workerURL => {
    const worker = new Worker(workerURL, { type: "module" });
    const descriptions = ["Papel blanco tamaño oficio", "Servicio de transporte para equipos",
      "Bomba hidráulica para tractor", "Mantenimiento de equipos informáticos", "Tóner negro de impresora"];
    const mlContext = { title: "Suministros para oficina de prueba", buyerId: "test-01", buyerName: "Entidad de muestra",
      procId: "test-02", procName: "Unidad de muestra" };
    let id = 0;
    async function run(type, data, expected = "complete", onProgress) {
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Worker benchmark timed out")), 120_000);
        worker.onmessage = ({ data: message }) => {
          if (message.requestId !== requestId) return;
          if (message.type === "progress") {
            onProgress?.(message);
            return;
          }
          clearTimeout(timer);
          if (message.type === expected) resolve(message);
          else reject(Error(message.detail || message.type));
        };
        worker.onerror = e => { clearTimeout(timer); reject(Error(e.message)); };
        worker.postMessage({ type, requestId, ...data });
      });
    }
    const observations = [];
    try {
      for (const [label, count] of [["cold", 1000], ["warm", 1000], ["large", 10776]]) {
        const text = Array.from({ length: count }, (_, i) => descriptions[i % descriptions.length] + " serie " + i).join("\n");
        const start = performance.now();
        const result = await run("run_paste", { text, mlContext, runMixedAlert: true });
        const firstPageMs = performance.now() - start;
        const exportBegin = performance.now();
        const exported = await run("get_export_data", { jobId: result.jobId }, "export_data");
        observations.push({ label, count, firstPageMs, exportTransferMs: performance.now() - exportBegin,
          scored: result.summary.usableItemCount, pageRows: result.firstPage.items.length,
          exported: exported.items.length, evaluatedAlert: result.baskets[0].mixedAlert?.eligible });
      }
      const text = Array.from({ length: 10776 }, (_, i) => descriptions[i % descriptions.length]).join("\n");
      let cancelledAt;
      await run("run_paste", { text, mlContext, runMixedAlert: true }, "cancelled", progress => {
        if (cancelledAt === undefined && progress.stage === "scoring" && progress.done > 0) {
          cancelledAt = performance.now();
          worker.postMessage({ type: "cancel", requestId: progress.requestId });
        }
      });
      return { observations, scoringCancelMs: performance.now() - cancelledAt };
    } finally {
      worker.terminate();
    }
  }, new URL("review-worker.mjs", base).href);
  for (const sample of timings.observations) {
    assert.equal(sample.count, sample.scored);
    assert.equal(sample.count, sample.exported);
    assert.equal(sample.pageRows, 50);
    assert.equal(sample.evaluatedAlert, true);
  }
  console.log(JSON.stringify({ browser: browser.version(), workload: "synthetic complete context with basket alert",
    hardwareProfile: process.env.BENCH_PROFILE || "native", timings: timings.observations,
    scoringCancelMs: timings.scoringCancelMs }, null, 2));
} finally {
  await browser.close();
}
