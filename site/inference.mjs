const OTHER = "MANUAL_REVIEW";
const SUPPORTED_CODES = [
  "15000000", "25000000", "43000000", "44000000", "50000000",
  "73000000", "76000000", "78000000", "90000000",
];
const CLASSES = [...SUPPORTED_CODES, OTHER];
const SUPPORTED_COUNT = SUPPORTED_CODES.length;
const PREPROCESSING = "nfc_lower_accent_year_v1";
const ACCEPTANCE_FEATURES = ["logit_p1", "p1", "p1_minus_p2", "p1_minus_p_other", "entropy"];
const SEPARATORS = /[\p{Z}\u0009-\u000d\u001c-\u001f\u0085]+/u;
const WORDS = /[\p{L}\p{N}_]{2,}/gu;
const WORD_OR_NUMBER = /[\p{L}\p{N}_]+/gu;
const YEAR = /^20[0-9]{2}$/u;
const ACCENT_FOLD = {
  á: "a", à: "a", â: "a", ä: "a", é: "e", è: "e", ê: "e", ë: "e",
  í: "i", ì: "i", î: "i", ï: "i", ó: "o", ò: "o", ô: "o", ö: "o",
  ú: "u", ù: "u", û: "u", ü: "u",
};
const ACCENTS = /[áàâäéèêëíìîïóòôöúùûü]/gu;
const BROWSER_MAGIC_V1 = 0x43504d31; // ASCII CPM1.
const BROWSER_MAGIC_V2 = 0x43504d32; // ASCII CPM2.
const HEADER_SIZE = 8;
const FLOAT_WIDTH = { f16: 2, f32: 4, f64: 8 };
const LITTLE_ENDIAN = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

export function decodeBinary16LE(view, offset) {
  const bits = view.getUint16(offset, true);
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 31;
  const fraction = bits & 1023;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * (1024 + fraction) * 2 ** (exponent - 25);
}

function readFloatArray(view, offset, count, dtype) {
  const width = FLOAT_WIDTH[dtype];
  const byteLength = count * width;
  if (!Number.isSafeInteger(byteLength) || byteLength > view.byteLength - offset) {
    throw new Error("The model has an invalid numeric array size.");
  }
  const ArrayType = dtype === "f64" ? Float64Array : Float32Array;
  const start = view.byteOffset + offset;
  if (dtype !== "f16" && LITTLE_ENDIAN && start % width === 0) {
    return new ArrayType(view.buffer, start, count);
  }
  const values = new ArrayType(count);
  for (let index = 0; index < count; index += 1) {
    const position = offset + index * width;
    if (dtype === "f16") values[index] = decodeBinary16LE(view, position);
    else if (dtype === "f32") values[index] = view.getFloat32(position, true);
    else values[index] = view.getFloat64(position, true);
  }
  return values;
}

function decodeFloats(encoded, count, dtype) {
  const byteLength = count * FLOAT_WIDTH[dtype];
  if (typeof encoded !== "string" || encoded.length !== Math.ceil(byteLength / 3) * 4
    || /[^A-Za-z0-9+/=]/u.test(encoded)) {
    throw new Error("The model has an invalid numeric array encoding.");
  }
  const binary = atob(encoded);
  if (binary.length !== byteLength) {
    throw new Error("The model has an invalid numeric array size.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return readFloatArray(new DataView(bytes.buffer), 0, count, dtype);
}

function finiteFloats(values, count, positive = false) {
  if (values.length !== count) throw new Error("The model has an invalid numeric array size.");
  for (const value of values) {
    if (!Number.isFinite(value) || (positive && value <= 0)) {
      throw new Error("The model contains an invalid numeric value.");
    }
  }
  return values;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonemptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function matchesList(values, expected) {
  return Array.isArray(values) && values.length === expected.length
    && expected.every((value, index) => values[index] === value);
}

function finiteList(values, length) {
  return Array.isArray(values) && values.length === length
    && values.findIndex(value => !Number.isFinite(value)) === -1;
}

function parseAcceptance(acceptance) {
  if (!isRecord(acceptance)) throw new Error("The model acceptance policy is invalid.");
  const { features, logit_clip, entropy_clip, hard_other_veto, intercept, coef, class_bias } = acceptance;
  if (
    !matchesList(features, ACCEPTANCE_FEATURES)
    || !Number.isFinite(logit_clip) || logit_clip <= 0 || logit_clip >= 0.5
    || !Number.isFinite(entropy_clip) || entropy_clip <= 0 || entropy_clip >= 1
    || typeof hard_other_veto !== "boolean"
    || !Number.isFinite(intercept)
    || !finiteList(coef, ACCEPTANCE_FEATURES.length)
    || !finiteList(class_bias, SUPPORTED_COUNT)
  ) {
    throw new Error("The model acceptance policy is invalid.");
  }
  return acceptance;
}

export function prepareModel(payload, readFloats = decodeFloats) {
  if (!isRecord(payload) || ![1, 2, 3].includes(payload.schema)) {
    throw new Error("The model format is unsupported.");
  }
  const { schema, version, threshold, classes, categories, intercept } = payload;
  const v3 = schema === 3;
  const validClasses = v3
    ? Array.isArray(classes) && classes.length > SUPPORTED_COUNT
      && classes.findIndex(value => !nonemptyString(value)) === -1
      && new Set(classes).size === classes.length
      && SUPPORTED_CODES.every((code, index) => classes[index] === code)
      && classes.includes(OTHER, SUPPORTED_COUNT)
    : matchesList(classes, CLASSES);
  const validThreshold = v3
    ? Number.isFinite(threshold) && threshold >= 0 && threshold <= 1
    : threshold === 0.78;
  if (
    !validClasses || !validThreshold || !nonemptyString(version) || !nonemptyString(payload.training_sha256)
    || !finiteList(intercept, classes.length)
  ) {
    throw new Error("The model format is unsupported.");
  }

  if (!Array.isArray(categories) || categories.length !== SUPPORTED_COUNT
    || SUPPORTED_CODES.some((code, index) => {
      const category = categories[index];
      return !isRecord(category) || category.code !== code || !nonemptyString(category.label)
        || (Object.prototype.hasOwnProperty.call(category, "label_es") && !nonemptyString(category.label_es));
    })) {
    throw new Error("The model categories are invalid.");
  }

  let preprocessing = schema === 2 ? "nfc_lower" : "lower";
  let coefDtype = "f64";
  let policySha256 = null;
  let acceptance = null;
  if (v3) {
    preprocessing = payload.preprocessing;
    coefDtype = payload.coef_dtype;
    policySha256 = payload.policy_sha256;
    if (preprocessing !== PREPROCESSING || typeof coefDtype !== "string" || !Object.prototype.hasOwnProperty.call(FLOAT_WIDTH, coefDtype)
      || typeof policySha256 !== "string" || policySha256.length !== 64 || /[^0-9a-f]/u.test(policySha256)) {
      throw new Error("The model v3 metadata is invalid.");
    }
    acceptance = parseAcceptance(payload.acceptance);
  }

  const entries = payload.vocabularies;
  if (!Array.isArray(entries) || entries.length !== 2
    || entries[0]?.kind !== "word" || entries[1]?.kind !== "char") {
    throw new Error("The model vectorizers are invalid.");
  }
  let featureCount = 0;
  const vocabularies = entries.map(entry => {
    if (!Array.isArray(entry.terms) || entry.terms.length === 0
      || entry.terms.findIndex(term => !nonemptyString(term)) !== -1) {
      throw new Error("The model vocabulary is invalid.");
    }
    const lookup = new Map(entry.terms.map((term, index) => [term, index]));
    if (lookup.size !== entry.terms.length) {
      throw new Error("The model vocabulary is invalid.");
    }
    const vocabulary = {
      kind: entry.kind,
      lookup,
      idf: finiteFloats(readFloats(entry.idf, lookup.size, "f64"), lookup.size, true),
      offset: featureCount,
    };
    featureCount += lookup.size;
    return vocabulary;
  });
  const coefficientCount = featureCount * classes.length;
  return {
    schema,
    version,
    threshold,
    classes,
    categories,
    intercept,
    preprocessing,
    coef_dtype: coefDtype,
    policy_sha256: policySha256,
    acceptance,
    vocabularies,
    coefficients: finiteFloats(readFloats(payload.coefficients, coefficientCount, coefDtype), coefficientCount),
  };
}

export function parseModel(buffer) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const view = new DataView(buffer);
  const magic = buffer.byteLength >= 4 ? view.getUint32(0) : 0;
  if (magic !== BROWSER_MAGIC_V1 && magic !== BROWSER_MAGIC_V2) {
    return prepareModel(JSON.parse(decoder.decode(buffer)));
  }
  const compactV2 = magic === BROWSER_MAGIC_V2;
  if (buffer.byteLength < HEADER_SIZE) {
    throw new Error(compactV2
      ? "The model has an invalid numeric array size (incomplete header)."
      : "The model header is incomplete.");
  }

  const alignment = compactV2 ? 8 : 4;
  const metadataLength = view.getUint32(4, true);
  const metadataEnd = HEADER_SIZE + metadataLength;
  let offset = Math.ceil(metadataEnd / alignment) * alignment;
  if (offset > buffer.byteLength) {
    throw new Error(compactV2
      ? "The model has an invalid numeric array size (incomplete metadata or padding)."
      : "The model metadata is incomplete.");
  }
  if (compactV2 && new Uint8Array(buffer, metadataEnd, offset - metadataEnd).some(value => value !== 0)) {
    throw new Error("The model metadata padding is invalid.");
  }

  const metadata = JSON.parse(decoder.decode(new Uint8Array(buffer, HEADER_SIZE, metadataLength)));
  if (!isRecord(metadata) || (compactV2 ? metadata.schema !== 3 : ![1, 2].includes(metadata.schema))) {
    throw new Error("The model format is unsupported.");
  }
  const model = prepareModel(metadata, (_encoded, count, dtype) => {
    const storedDtype = compactV2 ? dtype : "f32";
    const values = readFloatArray(view, offset, count, storedDtype);
    offset += count * FLOAT_WIDTH[storedDtype];
    return values;
  });
  if (offset !== buffer.byteLength) throw new Error("The model contains unexpected data.");
  return model;
}

async function hasGzipHeader(stream) {
  const reader = stream.getReader();
  const signature = [];
  try {
    while (signature.length < 2) {
      const { value, done } = await reader.read();
      if (done) break;
      for (let index = 0; index < value.length && signature.length < 2; index += 1) {
        signature.push(value[index]);
      }
    }
  } finally {
    // Cancellation completes when the other branch has finished reading.
    void reader.cancel().catch(() => {});
  }
  return signature[0] === 0x1f && signature[1] === 0x8b;
}

export async function loadModel(
  url = new URL("./assets/model.f16.bin.gz", import.meta.url),
  { signal } = {},
) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Could not load the model (HTTP ${response.status}).`);
  }
  if (!response.body) throw new Error("The model response is empty.");
  const [probe, body] = response.body.tee();
  let bytes = body;
  if (await hasGzipHeader(probe)) {
    if (typeof DecompressionStream !== "function") {
      void body.cancel().catch(() => {});
      const error = new Error("This browser does not support gzip decompression.");
      error.code = "MODEL_GZIP_UNSUPPORTED";
      throw error;
    }
    bytes = body.pipeThrough(new DecompressionStream("gzip"));
  }
  return parseModel(await new Response(bytes).arrayBuffer());
}

function preprocessTitle(title, preprocessing) {
  if (preprocessing === "lower") return title.toLowerCase();
  const text = title.normalize("NFC").toLowerCase();
  if (preprocessing === "nfc_lower") return text;
  return text.replace(ACCENTS, accent => ACCENT_FOLD[accent])
    .replace(WORD_OR_NUMBER, token => YEAR.test(token) ? " " : token)
    .split(SEPARATORS).filter(Boolean).join(" ");
}

function* wordTerms(text) {
  const words = text.match(WORDS) ?? [];
  yield* words;
  for (let index = 1; index < words.length; index += 1) {
    yield `${words[index - 1]} ${words[index]}`;
  }
}

function* charTerms(text) {
  for (const token of text.split(SEPARATORS)) {
    if (!token) continue;
    const chars = Array.from(` ${token} `);
    for (let length = 3; length <= 5; length += 1) {
      const offsets = Math.max(1, chars.length - length + 1);
      for (let offset = 0; offset < offsets; offset += 1) {
        yield chars.slice(offset, offset + length).join("");
      }
      if (length >= chars.length) break;
    }
  }
}

function weights(vocabulary, text) {
  const active = new Map();
  const terms = vocabulary.kind === "word" ? wordTerms(text) : charTerms(text);
  for (const term of terms) {
    const index = vocabulary.lookup.get(term);
    if (index !== undefined) active.set(index, (active.get(index) ?? 0) + 1);
  }
  let sumSquares = 0;
  for (const [index, count] of active) {
    const weight = (1 + Math.log(count)) * vocabulary.idf[index];
    sumSquares += weight * weight;
    active.set(index, weight);
  }
  return [active, Math.sqrt(sumSquares)];
}

function scoresFor(model, title) {
  const logits = [...model.intercept];
  const text = preprocessTitle(title, model.preprocessing);
  const classCount = model.classes.length;
  let hasFeatures = false;
  for (const vocabulary of model.vocabularies) {
    const [active, length] = weights(vocabulary, text);
    if (length === 0) continue;
    for (const [index, weight] of active) {
      hasFeatures = true;
      const start = (vocabulary.offset + index) * classCount;
      const normalized = weight / length;
      for (let position = 0; position < classCount; position += 1) {
        logits[position] += normalized * model.coefficients[start + position];
      }
    }
  }
  const maximum = logits.reduce((highest, value) => Math.max(highest, value), -Infinity);
  if (!Number.isFinite(maximum)) throw new Error("The model produced an invalid score.");
  const exponentials = logits.map(value => Math.exp(value - maximum));
  const denominator = exponentials.reduce((sum, value) => sum + value, 0);
  return [exponentials.map(value => value / denominator), hasFeatures];
}

export function rawTitlePrediction(model, title) {
  if (model.schema !== 3) throw new Error("Raw title probabilities require a v3 model.");
  if (typeof title !== "string") throw new TypeError("The title must be a string.");
  const [probabilities, hasFeatures] = scoresFor(model, title);
  return {
    probabilities,
    hasFeatures: hasFeatures && !title.split(SEPARATORS).every(token => token.length === 0),
    classes: model.classes,
    policySha256: model.policy_sha256,
  };
}

function preciseSum(values) {
  // Compensate accumulation for the Python acceptance head's math.fsum.
  let sum = 0;
  let correction = 0;
  for (const value of values) {
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum;
    sum = next;
  }
  return sum + correction;
}

function scoreAcceptance(acceptance, supported, pOther, best, second) {
  const p1 = supported[best];
  const p2 = supported[second];
  const clipped = Math.min(Math.max(p1, acceptance.logit_clip), 1 - acceptance.logit_clip);
  const entropy = -preciseSum([...supported, pOther].map(probability =>
    probability * Math.log(Math.min(Math.max(probability, acceptance.entropy_clip), 1))));
  const features = [Math.log(clipped / (1 - clipped)), p1, p1 - p2, p1 - pOther, entropy];
  const logit = acceptance.intercept
    + preciseSum(acceptance.coef.map((weight, index) => weight * features[index]))
    + acceptance.class_bias[best];
  if (Number.isNaN(logit)) throw new Error("The model produced an invalid acceptance score.");
  const expLogit = Math.exp(-Math.abs(logit));
  return logit >= 0 ? 1 / (1 + expLogit) : expLogit / (1 + expLogit);
}

export function scoreDecision(model, title) {
  if (typeof title !== "string") {
    throw new TypeError("The title must be a string.");
  }
  const result = {
    status: "review",
    reason: "empty",
    suggestion: null,
    alternatives: [],
    model_version: model.version,
    acceptance_score: null,
  };
  if (title.split(SEPARATORS).every(token => token.length === 0)) return result;

  const [scores, hasFeatures] = scoresFor(model, title);
  if (!hasFeatures) return { ...result, reason: "unknown_text" };

  const supported = scores.slice(0, SUPPORTED_COUNT);
  const pOther = preciseSum(scores.slice(SUPPORTED_COUNT));
  const indices = model.categories
    .map((_category, index) => index)
    .sort((left, right) => supported[right] - supported[left] || right - left);
  result.alternatives = indices.slice(0, 3).map(index => ({
    ...model.categories[index],
    score: supported[index],
  }));
  const [best, second] = indices;
  const { acceptance } = model;
  result.acceptance_score = acceptance ? scoreAcceptance(acceptance, supported, pOther, best, second) : supported[best];
  if ((acceptance?.hard_other_veto ?? true) && pOther > supported[best]) {
    result.reason = "other";
  } else if (result.acceptance_score < model.threshold) {
    result.reason = "low_score";
  } else {
    result.status = "suggestion";
    result.reason = "above_threshold";
    result.suggestion = result.alternatives[0];
  }
  return result;
}

export function suggest(model, title) {
  const { status, reason, suggestion, alternatives, model_version } = scoreDecision(model, title);
  return { status, reason, suggestion, alternatives, model_version };
}
