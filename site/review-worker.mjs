// The worker retains one completed review while a replacement file is processed.
import { parseItemCsv, parseItemPaste, parseOcdsJson, DEFAULT_MAX_FILE_BYTES, DEFAULT_MAX_ITEMS } from "./import-parser.mjs";
import { loadItemModel, prepareItemContext, scorePreparedItem, throwIfAborted } from "./item-inference.mjs";
import { loadMixedDetector, loadMixedTitleModel, predictMixedBasket } from "./mixed-detector.mjs";
import { rawTitlePrediction } from "./inference.mjs";
import { auditCodedBasket } from "./coded-audit.mjs";

const ASSETS = new URL("./assets/", import.meta.url);
const PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const CHUNK = 256;

async function fetchManifest(signal) {
  const response = await fetch(new URL("item-manifest.json", ASSETS), { signal });
  if (!response.ok) throw new Error("Could not fetch the item manifest.");
  const manifest = await response.json();
  if (!manifest.version || !Array.isArray(manifest.classes) || manifest.classes.length !== 56 ||
      !manifest.thresholds || !manifest.assets) throw new Error("Invalid item manifest.");
  return manifest;
}

const runtime = {
  parseItemPaste, parseItemCsv, parseOcdsJson, loadItemModel, prepareItemContext,
  scorePreparedItem, loadMixedDetector, predictMixedBasket, rawTitlePrediction, auditCodedBasket,
  fetchManifest, loadTitle: loadMixedTitleModel,
  yieldTask: () => new Promise(resolve => setTimeout(resolve, 0)),
};

function fail(code, detail) {
  const error = new Error(detail);
  error.code = code;
  return error;
}

function routeFor(input) {
  // Copy only fields available to the precoding ML path.
  const context = {};
  for (const key of ["title", "buyerId", "buyerName", "procId", "procName"]) {
    context[key] = String(input?.[key] ?? "").trim();
  }
  const count = Object.values(context).filter(Boolean).length;
  return { context, route: count === 5 ? "context" : "desc",
    contextStatus: count === 5 ? "complete" : count ? "partial_fallback" : "none" };
}

function sortedSegments(counts) {
  return [...counts.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

function pageOf(job, { basketKey, filter = {}, page = 1, pageSize = PAGE_SIZE }) {
  const size = Math.min(MAX_PAGE_SIZE, Math.max(1, Number.isSafeInteger(pageSize) ? pageSize : PAGE_SIZE));
  const query = String(filter?.search ?? "").trim().toLowerCase();
  const source = basketKey == null ? job.items : job.byBasket.get(basketKey) ?? [];
  const filtered = source.filter(row =>
    (!filter?.status || filter.status === "all" || filter.status === row.status) &&
    (!filter?.segment || filter.segment === "all" || filter.segment === row.alternatives[0]?.code) &&
    (!filter?.mixedSegment || filter.mixedSegment === "all" || filter.mixedSegment === job.mixedSegmentByRow.get(row.rowKey)) &&
    (!query || row.description.toLowerCase().includes(query) || String(row.sourceId).toLowerCase().includes(query)));
  const pages = Math.ceil(filtered.length / size);
  const number = Math.max(1, Math.min(pages || 1, Number.isSafeInteger(page) ? page : 1));
  return { page: number, pageSize: size, total: filtered.length, totalPages: pages,
    items: filtered.slice((number - 1) * size, number * size) };
}

function readImport(message, api) {
  const paste = message.type === "run_paste";
  if (!paste && !["csv", "ocds"].includes(message.fileKind)) throw fail("INVALID_FILE_KIND", "Expected CSV or OCDS.");
  const input = paste ? message.text : message.buffer;
  const bytes = typeof input === "string" ? new TextEncoder().encode(input).length : input?.byteLength;
  if (!Number.isSafeInteger(bytes) || bytes > DEFAULT_MAX_FILE_BYTES) throw fail("FILE_SIZE", "Maximum input size is 25 MiB.");
  if (paste) return api.parseItemPaste(input, message.mlContext);
  const parse = message.fileKind === "csv" ? api.parseItemCsv : api.parseOcdsJson;
  return parse(input, { ...message.options, fileName: message.fileName });
}

function describeLine(item, model, prediction, routing, manifest) {
  const usable = prediction.usable;
  const alternatives = usable ? prediction.alternatives : [];
  const accepted = usable && prediction.confidence >= manifest.thresholds[routing.route];
  return { rowKey: item.rowKey, basketKey: item.basketKey, sourceOrdinal: item.sourceOrdinal,
    sourceId: item.sourceId, description: item.ml.description, usable,
    status: !usable ? "unusable" : accepted ? "suggestion" : "review",
    reason: !usable ? "no_usable_description" : accepted ? "above_cutoff" : "below_cutoff",
    route: routing.route, contextStatus: routing.contextStatus, modelVersion: model.version ?? manifest.version,
    policyId: "q1-equal-tender-match-exact-" + routing.route, suggestion: accepted ? alternatives[0] : null,
    alternatives };
}

export function createReviewWorker(send, api = runtime) {
  const assets = new Map();
  let active = null;
  let committed = null;
  // A replacement may finish while the UI is reading a newer file and discard
  // its completion. Keep the displayed review until the UI activates its successor.
  let displayed = null;
  let sequence = 0;

  async function asset(key, load, signal) {
    if (assets.has(key)) return assets.get(key);
    const result = await load();
    throwIfAborted(signal);
    assets.set(key, result);
    return result;
  }

  function cancelActive() {
    if (!active) return;
    const run = active;
    active = null;
    run.controller.abort();
    send({ type: "cancelled", requestId: run.requestId });
  }

  async function processRun(message, run) {
    const { requestId } = message;
    const { signal } = run.controller;
    function progress(stage, done, total) {
      throwIfAborted(signal);
      run.stage = stage;
      send({ type: "progress", requestId, stage, done, total });
    }
    async function giveControl() {
      await api.yieldTask();
      throwIfAborted(signal);
    }
    const mode = message.options?.mode ?? "review";
    if (!["review", "audit"].includes(mode)) throw fail("INVALID_MODE", "Unsupported review mode.");
    const mixedEnabled = (message.runMixedAlert ?? message.options?.runMixedAlert) !== false;
    progress("parsing", 0, 1);
    await giveControl();
    const parsed = await readImport(message, api);
    await giveControl();
    if (parsed.selectionRequired || parsed.conflict) {
      // The parser owns the choice metadata, including release-version restrictions
      // and the conflicting column values needed for an informed CSV decision.
      const prompt = parsed.selectionRequired ?? parsed.conflict;
      send({ ...prompt, type: "needs_selection", requestId });
      return;
    }
    if (!parsed.ok) {
      const e = parsed.error;
      const error = fail(e?.code ?? "IMPORT_ERROR", e?.detail ?? e?.message ?? e?.messageKey ?? "Invalid input.");
      error.messageKey = e?.messageKey ?? error.code;
      throw error;
    }
    if (parsed.items.length > DEFAULT_MAX_ITEMS) throw fail("ITEM_LIMIT", "Maximum of 25,000 item rows.");
    const groups = new Map(parsed.baskets.map(basket => [basket.basketKey, []]));
    if (groups.size !== parsed.baskets.length) throw fail("BASKET_KEY", "Duplicate basket key.");
    const seen = new Set();
    for (const item of parsed.items) {
      if (seen.has(item.rowKey) || !groups.has(item.basketKey)) throw fail("ROW_KEY", "Invalid item identity.");
      seen.add(item.rowKey);
      groups.get(item.basketKey).push(item);
    }
    const itemResults = new Map();
    const byBasket = new Map();
    // A cue always uses description-only ranks, even for a context-routed line.
    const mixedSegmentByRow = new Map();
    const baskets = [];
    const total = parsed.items.length;
    const summary = { basketCount: groups.size, itemCount: total, usableItemCount: 0, suggestionCount: 0,
      reviewCount: 0, unusableCount: 0, mixedAlertCount: 0, auditedBasketCount: 0 };
    let manifest;
    let done = 0;
    if (mode === "review") {
      progress("loading_models", 0, 1);
      manifest = await asset("manifest", () => api.fetchManifest(signal), signal);
    }
    const modelFor = route => asset(route, () => api.loadItemModel(manifest, route, { signal, baseURL: ASSETS }), signal);

    for (const basket of parsed.baskets) {
      throwIfAborted(signal);
      const rows = groups.get(basket.basketKey);
      if (basket.itemCount !== rows.length) throw fail("BASKET_SIZE", "Basket item count differs from its rows.");
      const routing = routeFor(basket.mlContext);
      const c = routing.context;
      const result = { basketKey: basket.basketKey, sourceKind: basket.sourceKind, sourceLabel: basket.sourceLabel,
        sourceOrdinal: basket.sourceOrdinal, itemCount: rows.length, usableItemCount: 0,
        route: mode === "audit" ? null : routing.route, contextStatus: routing.contextStatus,
        title: c.title, buyerName: c.buyerName, procName: c.procName,
        predictedSegmentCounts: [], mixedAlert: null, audit: null };
      baskets.push(result);
      if (mode === "audit") {
        run.stage = "auditing";
        result.auditHeader = basket.auditHeader;
        result.audit = api.auditCodedBasket(basket.auditHeader, rows.map(row => row.audit));
        if (result.audit.status === "available") summary.auditedBasketCount++;
        done += rows.length;
        if (baskets.length % 32 === 0) { progress("auditing", done, total); await giveControl(); }
        continue;
      }

      const counts = new Map();
      const sources = new Map();
      const descScores = [];
      const basketItems = [];
      byBasket.set(basket.basketKey, basketItems);
      const considerAlert = mixedEnabled && c.title !== "" && rows.length >= 2;
      if (rows.length && !assets.has(routing.route)) progress("loading_models", done, total);
      const model = rows.length ? await modelFor(routing.route) : null;
      const prepared = model ? api.prepareItemContext(model, c) : [];
      const descModel = considerAlert && routing.route === "context" ? await modelFor("desc") : model;
      run.stage = "scoring";
      for (const item of rows) {
        const description = item.ml.description;
        const prediction = api.scorePreparedItem(model, description, prepared);
        const line = describeLine(item, model, prediction, routing, manifest);
        itemResults.set(line.rowKey, line);
        basketItems.push(line);
        if (line.usable) {
          result.usableItemCount++;
          summary.usableItemCount++;
          const code = line.alternatives[0].code;
          const bucket = counts.get(code) ?? { code, count: 0, topSuggestedCount: 0 };
          bucket.count++;
          if (line.suggestion) bucket.topSuggestedCount++;
          counts.set(code, bucket);
        }
        if (line.status === "suggestion") summary.suggestionCount++;
        else if (line.status === "review") summary.reviewCount++;
        else summary.unusableCount++;
        if (considerAlert) {
          const desc = routing.route === "desc" ? prediction : api.scorePreparedItem(descModel, description, []);
          descScores.push(desc);
          if (desc.usable) {
            const code = desc.alternatives[0].code;
            mixedSegmentByRow.set(line.rowKey, code);
            const bucket = sources.get(code) ?? { code, count: 0, sampleRowKeys: [] };
            bucket.count++;
            if (bucket.sampleRowKeys.length < 3) bucket.sampleRowKeys.push(line.rowKey);
            sources.set(code, bucket);
          }
        }
        if (++done % CHUNK === 0) { progress("scoring", done, total); await giveControl(); }
      }
      result.predictedSegmentCounts = sortedSegments(counts);
      if (considerAlert && descScores.filter(row => row.usable).length >= 2) {
        run.stage = "loading_models";
        const detector = await asset("mixed", () => api.loadMixedDetector(manifest, { signal, baseURL: ASSETS }), signal);
        const title = await asset("title", () => api.loadTitle(manifest, { signal, baseURL: ASSETS }), signal);
        const cue = api.predictMixedBasket(detector, api.rawTitlePrediction(title, c.title), descScores);
        result.mixedAlert = { eligible: true, alert: cue.alert, score: cue.score, threshold: manifest.thresholds.mixed,
          smallBasketCaveat: rows.length <= 5, contributingSegments: sortedSegments(sources) };
        if (cue.alert) summary.mixedAlertCount++;
      }
    }
    progress(mode === "audit" ? "auditing" : "scoring", total, total);
    await giveControl();
    const items = mode === "audit" ? [] : parsed.items.map(row => itemResults.get(row.rowKey));
    const job = { jobId: "job-" + (++sequence), baskets, items, byBasket, mixedSegmentByRow };
    committed = job;
    send({ type: "complete", requestId, jobId: job.jobId, mode,
      manifestVersion: manifest?.version ?? "coded-audit-v1", summary, baskets,
      firstPage: pageOf(job, {}), warnings: parsed.warnings ?? [] });
  }

  return async function handle(message) {
    const { requestId, type } = message ?? {};
    if (type === "activate_job") {
      if (committed && message.jobId === committed.jobId) displayed = committed;
      return;
    }
    if (type === "cancel") {
      if (active?.requestId === requestId) cancelActive();
      return;
    }
    if (type === "get_page" || type === "get_export_data") {
      const job = [committed, displayed].find(candidate => candidate && candidate.jobId === message.jobId);
      if (!job) {
        send({ type: "error", requestId, stage: "results", code: "UNKNOWN_JOB",
          messageKey: "UNKNOWN_JOB", detail: "The requested review is no longer available." });
      } else if (type === "get_page") {
        send({ type: "page", requestId, jobId: job.jobId, page: pageOf(job, message) });
      } else {
        send({ type: "export_data", requestId, jobId: job.jobId, baskets: job.baskets, items: job.items });
      }
      return;
    }
    if (type !== "run_file" && type !== "run_paste") return;
    cancelActive();
    const run = { requestId, controller: new AbortController(), stage: "parsing" };
    active = run;
    try {
      await processRun(message, run);
    } catch (error) {
      if (active === run) {
        const code = error.code || "REVIEW_FAILED";
        send({ type: "error", requestId, stage: run.stage, code, messageKey: error.messageKey ?? code, detail: error.message });
      }
    } finally {
      if (active === run) active = null;
    }
  };
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  const handle = createReviewWorker(message => self.postMessage(message));
  self.addEventListener("message", event => { void handle(event.data); });
}
