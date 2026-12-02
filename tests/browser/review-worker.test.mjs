import assert from "node:assert/strict";
import test from "node:test";
import { createReviewWorker } from "../../site/review-worker.mjs";
import { parseItemCsv, parseItemPaste } from "../../site/import-parser.mjs";

const manifest = { version: "test-v1", thresholds: { desc: 0.91, context: 0.86, mixed: 0.59 } };
function harness(overrides = {}) {
  const messages = [];
  const loads = [];
  const api = {
    parseItemCsv, parseItemPaste,
    fetchManifest: async () => manifest,
    loadItemModel: async (_manifest, route) => { loads.push(route); return { route }; },
    prepareItemContext: (_model, ctx) => {
      assert.deepEqual(Object.keys(ctx), ["title", "buyerId", "buyerName", "procId", "procName"]);
      return ctx;
    },
    scorePreparedItem: (model, text) => {
      const code = model.route === "desc" ? "44000000" : "43000000";
      const score = text === "weak" ? 0.7 : 0.93;
      return { usable: text !== "?", index: 0, confidence: score, alternatives: [{ code, score }] };
    },
    loadMixedDetector: async () => { loads.push("mixed"); return {}; },
    loadTitle: async () => { loads.push("title"); return {}; },
    rawTitlePrediction: () => ({ hasFeatures: true, probabilities: [1] }),
    predictMixedBasket: (_model, _title, rows) => {
      assert.ok(rows.every(r => r.alternatives[0].code === "44000000"));
      return { alert: true, score: 0.7 };
    },
    auditCodedBasket: () => ({ status: "available" }),
    yieldTask: async () => {}, ...overrides,
  };
  const run = createReviewWorker(m => messages.push(m), api);
  return { run, messages, loads, last: () => messages.at(-1) };
}

test("worker routes complete/partial input, keeps duplicate lines, and pages the committed job", async () => {
  const h = harness();
  const text = "strong\nstrong\nweak\n?";
  await h.run({ type: "run_paste", requestId: 1, text, mlContext: { title: "basket" } });
  assert.deepEqual(h.loads, ["desc", "mixed", "title"]);
  let job = h.last();
  assert.equal(job.type, "complete");
  assert.deepEqual([job.summary.suggestionCount, job.summary.reviewCount, job.summary.unusableCount], [2, 1, 1]);
  assert.equal(job.baskets[0].contextStatus, "partial_fallback");
  assert.equal(job.baskets[0].mixedAlert.smallBasketCaveat, true);
  assert.equal(job.baskets[0].mixedAlert.contributingSegments[0].count, 3);
  await h.run({ type: "get_page", requestId: 2, jobId: job.jobId, filter: { status: "suggestion" }, page: 2, pageSize: 1 });
  assert.equal(h.last().page.items[0].sourceOrdinal, 2);
  assert.equal(h.last().page.totalPages, 2);
  await h.run({ type: "run_paste", requestId: 3, text, mlContext: {
    title: "basket", buyerId: "b", buyerName: "buyer", procId: "p", procName: "procurer",
    classificationId: "poison" } });
  job = h.last();
  assert.equal(job.firstPage.items[0].route, "context");
  assert.equal(job.baskets[0].predictedSegmentCounts[0].code, "43000000");
  assert.equal(job.baskets[0].mixedAlert.contributingSegments[0].code, "44000000");
  await h.run({ type: "get_page", requestId: "cue", jobId: job.jobId, filter: { mixedSegment: "44000000" } });
  assert.deepEqual(h.last().page.items.map(row => row.sourceOrdinal), [1, 2, 3]);
  assert.ok(h.last().page.items.every(row => row.alternatives[0].code === "43000000"));
  await h.run({ type: "get_page", requestId: "other", jobId: job.jobId, filter: { mixedSegment: "43000000" } });
  assert.equal(h.last().page.total, 0);
  assert.deepEqual(h.loads, ["desc", "mixed", "title", "context"]);
  await h.run({ type: "get_export_data", requestId: 4, jobId: job.jobId });
  assert.deepEqual(h.last().items.map(row => row.sourceOrdinal), [1, 2, 3, 4]);
});
test("invalid and cancelled replacements retain successful jobs and emit no stale completion", async () => {
  const h = harness();
  await h.run({ type: "run_paste", requestId: 1, text: "strong" });
  const jobId = h.last().jobId;
  await h.run({ type: "run_paste", requestId: 2, text: "" });
  assert.equal(h.last().code, "EMPTY_PASTE");
  const pending = h.run({ type: "run_paste", requestId: 3, text: "weak" });
  await h.run({ type: "cancel", requestId: 3 });
  await pending;
  assert.equal(h.last().type, "cancelled");
  await h.run({ type: "get_page", requestId: 4, jobId, page: 1 });
  assert.equal(h.last().page.items[0].description, "strong");
  const first = h.run({ type: "run_paste", requestId: 5, text: "strong" });
  const last = h.run({ type: "run_paste", requestId: 6, text: "weak" });
  await Promise.all([first, last]);
  assert.equal(h.last().requestId, 6);
  assert.equal(h.messages.filter(m => m.type === "complete" && m.requestId === 5).length, 0);
});
test("audit touches only audit payloads and runs offline without model loading", async () => {
  const h = harness({
    fetchManifest: () => assert.fail("Audit loaded an ML asset"),
    parseOcdsJson: () => ({ ok: true, warnings: [], baskets: [{
      basketKey: "r", sourceKind: "ocds", sourceOrdinal: 1, sourceLabel: "fixture",
      auditHeader: { archiveCode: "43000000" }, itemCount: 1 }],
      items: [{ rowKey: "r:1", basketKey: "r", sourceOrdinal: 1, audit: { quantity: "2" },
        get ml() { throw Error("Audit accessed an ML payload"); } }] }),
    auditCodedBasket: (header, lines) => {
      assert.deepEqual(header, { archiveCode: "43000000" });
      assert.deepEqual(lines, [{ quantity: "2" }]);
      return { status: "available" };
    }
  });
  await h.run({ type: "run_file", requestId: "a", fileKind: "ocds", buffer: "{}", options: { mode: "audit" } });
  assert.equal(h.last().summary.auditedBasketCount, 1);
  assert.equal(h.last().firstPage.total, 0);
  assert.deepEqual(h.loads, []);
});

test("interactive imports preserve the evidence for choosing a release or resolving a CSV conflict", async () => {
  const h = harness({
    parseOcdsJson: () => ({ ok: false, selectionRequired: {
      kind: "ocds_releases", allowAll: false, hasDuplicateOcid: true,
      choices: [{ index: 0 }, { index: 1 }],
    } }),
  });
  await h.run({ type: "run_file", requestId: 1, fileKind: "ocds", buffer: "{}" });
  assert.deepEqual(h.last(), {
    type: "needs_selection", requestId: 1, kind: "ocds_releases",
    allowAll: false, hasDuplicateOcid: true, choices: [{ index: 0 }, { index: 1 }],
  });
  const csv = "tender_id,description,buyer_id\n100,papel,01\n100,carton,09";
  await h.run({ type: "run_file", requestId: 2, fileKind: "csv", buffer: csv });
  assert.deepEqual(h.last(), { ...parseItemCsv(csv).conflict, type: "needs_selection", requestId: 2 });
  assert.equal(h.last().totalConflicts, 1);
  assert.equal(h.last().conflicts[0].conflictingValue, "09");
});

test("a discarded completion cannot evict the job displayed by the UI", async () => {
  const h = harness();
  await h.run({ type: "run_paste", requestId: 1, text: "strong" });
  const displayed = h.last().jobId;
  await h.run({ type: "activate_job", requestId: 1, jobId: displayed });
  await h.run({ type: "run_paste", requestId: 2, text: "intermediate" });
  await h.run({ type: "run_paste", requestId: 3, text: "" });
  assert.equal(h.last().type, "error");
  await h.run({ type: "get_export_data", requestId: 4, jobId: displayed });
  assert.equal(h.last().items[0].description, "strong");
  await h.run({ type: "run_paste", requestId: 5, text: "final" });
  await h.run({ type: "activate_job", requestId: 5, jobId: h.last().jobId });
  await h.run({ type: "get_page", requestId: 6, jobId: displayed });
  assert.equal(h.last().code, "UNKNOWN_JOB");
});
