import { decodeBinary16LE } from "./inference.mjs";

export function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  throw "reason" in signal ? signal.reason : new DOMException("The operation was aborted.", "AbortError");
}

const HEADER_SIZE = 8;
const ITEM_MAGIC = 0x49543136; // ASCII IT16.
const ASSETS = new URL("./assets/", import.meta.url);
const THRESHOLDS = { desc: 0.9067816138267517, context: 0.8614435791969299 };
const PARTY_FIELDS = {
  buyer_id: "buyerId", buyer_name: "buyerName", proc_id: "procId", proc_name: "procName",
};

function isDigest(value) {
  return typeof value === "string" && value.length === 64 && !/[^0-9a-f]/u.test(value);
}

async function checkDigest(bytes, expected, name) {
  if (!globalThis.crypto?.subtle) throw new Error("SHA-256 verification is unavailable in this browser.");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const actual = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  if (actual !== expected) throw new Error(`SHA-256 mismatch for the ${name} asset.`);
}

export async function fetchVerifiedAsset(manifest, name, { signal, baseURL = ASSETS, fetchImpl = fetch } = {}) {
  const entry = manifest?.assets?.[name];
  if (typeof manifest?.version !== "string" || !manifest.version || !entry
    || typeof entry.path !== "string" || !/^[a-z0-9]/iu.test(entry.path) || /[^a-z0-9_.-]/iu.test(entry.path)
    || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0
    || !isDigest(entry.sha256) || !isDigest(entry.decodedSha256)) {
    throw new Error(`Invalid manifest entry for the ${name} asset.`);
  }

  const response = await fetchImpl(new URL(entry.path, baseURL), { signal });
  if (!response.ok) throw new Error(`Could not load the ${name} asset (HTTP ${response.status}).`);
  let bytes = new Uint8Array(await response.arrayBuffer());
  const expectsGzip = entry.path.endsWith(".gz");
  const hasGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (hasGzip || !expectsGzip) {
    if (bytes.length !== entry.bytes) throw new Error(`Byte size mismatch for the ${name} asset.`);
    await checkDigest(bytes, entry.sha256, name);
  }
  if (expectsGzip && hasGzip) {
    if (typeof DecompressionStream !== "function") {
      const error = new Error("This browser does not support gzip decompression for the item models.");
      error.code = "ITEM_GZIP_UNSUPPORTED";
      throw error;
    }
    try {
      const raw = new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"));
      bytes = new Uint8Array(await new Response(raw).arrayBuffer());
    } catch (error) {
      throw new Error(`Could not decompress the ${name} asset.`, { cause: error });
    }
  }
  // Fetch may already have decoded Content-Encoding: gzip before exposing the body.
  await checkDigest(bytes, entry.decodedSha256, `decoded ${name}`);
  throwIfAborted(signal);
  return bytes;
}

function parseItemModel(bytes, route, expectedClasses) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER_SIZE || view.getUint32(0) !== ITEM_MAGIC) {
    throw new Error("The item model header is invalid.");
  }
  const metadataEnd = HEADER_SIZE + view.getUint32(4, true);
  const start = Math.ceil(metadataEnd / 4) * 4;
  if (start > bytes.length || bytes.subarray(metadataEnd, start).some(value => value !== 0)) {
    throw new Error("The item model metadata size or padding is invalid.");
  }
  let model;
  try {
    const metadata = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(HEADER_SIZE, metadataEnd));
    model = JSON.parse(metadata);
  } catch (error) {
    throw new Error("The item model metadata is invalid.", { cause: error });
  }
  const fields = route === "context" ? Object.keys(PARTY_FIELDS) : [];
  if (model?.variant !== route || model.feature_encoding !== "itemfit-crc32-v1"
    || model.confidence !== "normalized-sigmoid" || !Array.isArray(model.classes)
    || model.classes.length !== expectedClasses.length
    || model.classes.some((code, index) => code !== expectedClasses[index])
    || model.desc_dim !== 8192 || model.title_dim !== (route === "context" ? 2048 : 0)
    || model.party_dim !== (route === "context" ? 1024 : 0)
    || model.features !== model.desc_dim + model.title_dim + model.party_dim
    || model.max_tokens !== 80 || model.max_word !== 48 || model.max_count !== 16
    || model.title_weight !== 0.75 || model.party_weight !== 0.35
    || !Array.isArray(model.party_fields) || model.party_fields.length !== fields.length
    || model.party_fields.some((field, index) => field !== fields[index])) {
    throw new Error(`The ${route} item model metadata is inconsistent with the manifest.`);
  }

  const weightCount = model.features * model.classes.length;
  const count = weightCount + model.classes.length;
  if (start + count * 2 !== bytes.length) throw new Error("The item model parameter size is invalid.");
  const parameters = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    const value = decodeBinary16LE(view, start + 2 * index);
    if (!Number.isFinite(value)) throw new Error("The item model contains a non-finite parameter.");
    parameters[index] = value;
  }
  return {
    ...model,
    threshold: THRESHOLDS[route],
    weights: parameters.subarray(0, weightCount),
    bias: parameters.subarray(weightCount),
  };
}

export async function loadItemModel(manifest, route, options) {
  if (!Object.prototype.hasOwnProperty.call(THRESHOLDS, route)) throw new Error("Unknown item model route.");
  const classes = manifest?.classes;
  if (manifest?.thresholds?.[route] !== THRESHOLDS[route]
    || !Array.isArray(classes) || classes.length !== 56 || new Set(classes).size !== classes.length
    || classes.some(code => typeof code !== "string" || code.length !== 8 || /[^0-9]/u.test(code))) {
    throw new Error("The item model policy or classes are invalid.");
  }
  return parseItemModel(await fetchVerifiedAsset(manifest, route, options), route, classes);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return value;
});

function crc32(text) {
  let value = 0xffffffff;
  for (let index = 0; index < text.length; index += 1) {
    value = (value >>> 8) ^ crcTable[(value ^ text.charCodeAt(index)) & 255];
  }
  return (value ^ 0xffffffff) >>> 0;
}

function words(value, model) {
  const normalized = (value ?? "").normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");
  return (normalized.match(/[a-z0-9]+/gu) ?? [])
    .slice(0, model.max_tokens)
    .map(word => word.slice(0, model.max_word));
}

function addFeature(counts, text, dimension) {
  const digest = crc32(text);
  const index = digest & (dimension - 1);
  counts.set(index, (counts.get(index) ?? 0) + (digest >>> 31 ? -1 : 1));
}

function addWords(counts, tokens, dimension, prefix, useChars) {
  for (let index = 0; index < tokens.length; index += 1) {
    const word = tokens[index];
    addFeature(counts, `${prefix}w:${word}`, dimension);
    if (index > 0) addFeature(counts, `${prefix}b:${tokens[index - 1]} ${word}`, dimension);
    if (useChars) {
      const padded = `^${word}$`;
      for (const width of [3, 4]) {
        for (let start = 0; start <= padded.length - width; start += 1) {
          addFeature(counts, `${prefix}c:${padded.slice(start, start + width)}`, dimension);
        }
      }
    }
  }
}

function normalize(counts, model, weight, offset) {
  const entries = [...counts.entries()].filter(([, count]) => count).sort((a, b) => a[0] - b[0]);
  const indices = new Uint32Array(entries.length);
  const values = new Float64Array(entries.length);
  let squared = 0;
  for (let position = 0; position < entries.length; position += 1) {
    const [index, count] = entries[position];
    indices[position] = offset + index;
    values[position] = Math.sign(count) * (1 + Math.log(Math.min(Math.abs(count), model.max_count)));
    squared += values[position] * values[position];
  }
  const norm = Math.sqrt(squared);
  return [indices, Float32Array.from(values, value => weight * value / norm)];
}

function textVector(model, value, dimension, weight = 1, offset = 0) {
  const counts = new Map();
  addWords(counts, words(value, model), dimension, "", true);
  return normalize(counts, model, weight, offset);
}

export function prepareItemContext(model, tender = {}) {
  if (!model.title_dim) return [];
  const title = textVector(model, tender.title, model.title_dim, model.title_weight, model.desc_dim);
  const party = new Map();
  for (const field of model.party_fields) {
    const tokens = words(tender[PARTY_FIELDS[field]], model);
    if (field.endsWith("_id")) {
      if (tokens.length) addFeature(party, `${field}:${tokens.join(" ")}`, model.party_dim);
    } else {
      addWords(party, tokens, model.party_dim, `${field}:`, false);
    }
  }
  return [title, normalize(party, model, model.party_weight, model.desc_dim + model.title_dim)];
}

function addVector(margins, model, [indices, values]) {
  for (let index = 0; index < indices.length; index += 1) {
    const offset = indices[index] * margins.length;
    const value = values[index];
    for (let code = 0; code < margins.length; code += 1) {
      margins[code] += Math.fround(value * model.weights[offset + code]);
    }
  }
}

function sumFloat32(probabilities) {
  // NumPy sums a contiguous 56-class row using eight Float32 accumulators.
  const sums = probabilities.slice(0, 8);
  const round = Math.fround;
  for (let index = 8; index < probabilities.length; index += 1) {
    sums[index % 8] += probabilities[index];
  }
  const left = round(round(sums[0] + sums[1]) + round(sums[2] + sums[3]));
  const right = round(round(sums[4] + sums[5]) + round(sums[6] + sums[7]));
  return round(left + right);
}

export function scorePreparedItem(model, description, context = []) {
  const desc = textVector(model, description, model.desc_dim);
  const margins = new Float32Array(model.classes.length);
  addVector(margins, model, desc);
  for (const branch of context) addVector(margins, model, branch);

  const best = [];
  const probabilities = new Float32Array(margins.length);
  const round = Math.fround;
  for (let index = 0; index < margins.length; index += 1) {
    margins[index] += model.bias[index];
    probabilities[index] = 1 / round(1 + round(Math.exp(-margins[index])));
    // Insertion uses strict comparisons so ties retain the lower class index.
    const position = best.findIndex(other => margins[index] > margins[other]);
    if (position >= 0) best.splice(position, 0, index);
    else if (best.length < 3) best.push(index);
    if (best.length > 3) best.pop();
  }
  const denominator = sumFloat32(probabilities);
  if (!(denominator > 0)) throw new Error("The item model produced an invalid score.");
  const alternatives = best.map(index => ({
    code: model.classes[index], score: round(probabilities[index] / denominator),
  }));
  return { usable: desc[0].length > 0, index: best[0], confidence: alternatives[0].score, alternatives };
}
