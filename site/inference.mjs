const OTHER = "MANUAL_REVIEW";
const SUPPORTED_CODES = [
  "15000000", "25000000", "43000000", "44000000", "50000000",
  "73000000", "76000000", "78000000", "90000000",
];
const CLASSES = [...SUPPORTED_CODES, OTHER];
const CLASS_COUNT = CLASSES.length;
const SEPARATORS = /[\p{Z}\u0009-\u000d\u001c-\u001f\u0085]+/u;
const WORDS = /[\p{L}\p{N}_]{2,}/gu;

function decodeFloats(encoded, count) {
  const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
  if (bytes.byteLength !== count * 8) {
    throw new Error("The model has an invalid numeric array size.");
  }
  const view = new DataView(bytes.buffer);
  const values = new Float64Array(count);
  for (let index = 0; index < count; index += 1) {
    values[index] = view.getFloat64(index * 8, true);
    if (!Number.isFinite(values[index])) {
      throw new Error("The model contains an invalid numeric value.");
    }
  }
  return values;
}

export function prepareModel(payload) {
  if (
    ![1, 2].includes(payload.schema) || payload.threshold !== 0.78
    || typeof payload.version !== "string"
    || payload.classes?.join() !== CLASSES.join()
    || payload.categories?.map(category => category.code).join() !== SUPPORTED_CODES.join()
    || payload.categories.some(category => typeof category.label !== "string" || !category.label)
    || payload.categories.some(category => Object.hasOwn(category, "label_es")
      && (typeof category.label_es !== "string" || !category.label_es))
    || payload.vocabularies?.map(entry => entry.kind).join() !== "word,char"
    || payload.intercept?.length !== CLASS_COUNT
    || !payload.intercept.every(Number.isFinite)
  ) {
    throw new Error("The model format is unsupported.");
  }

  let featureCount = 0;
  const vocabularies = payload.vocabularies.map(entry => {
    const lookup = new Map(entry.terms.map((term, index) => [term, index]));
    if (lookup.size === 0 || lookup.size !== entry.terms.length) {
      throw new Error("The model vocabulary is invalid.");
    }
    const vocabulary = {
      kind: entry.kind,
      lookup,
      idf: decodeFloats(entry.idf, lookup.size),
      offset: featureCount,
    };
    featureCount += lookup.size;
    return vocabulary;
  });
  return {
    schema: payload.schema,
    version: payload.version,
    threshold: payload.threshold,
    categories: payload.categories,
    intercept: payload.intercept,
    vocabularies,
    coefficients: decodeFloats(payload.coefficients, featureCount * CLASS_COUNT),
  };
}

export async function loadModel(url = new URL("./assets/model.json.gz", import.meta.url)) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not load the model (HTTP ${response.status}).`);
  }
  const body = await response.arrayBuffer();
  const signature = new Uint8Array(body, 0, Math.min(body.byteLength, 2));
  if (signature[0] === 0x1f && signature[1] === 0x8b) {
    const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream("gzip"));
    return prepareModel(await new Response(stream).json());
  }
  return prepareModel(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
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
  const text = (model.schema >= 2 ? title.normalize("NFC") : title).toLowerCase();
  let hasFeatures = false;
  for (const vocabulary of model.vocabularies) {
    const [active, length] = weights(vocabulary, text);
    for (const [index, weight] of active) {
      hasFeatures = true;
      const start = (vocabulary.offset + index) * CLASS_COUNT;
      for (let position = 0; position < CLASS_COUNT; position += 1) {
        logits[position] += (weight / length) * model.coefficients[start + position];
      }
    }
  }
  const maximum = Math.max(...logits);
  const exponentials = logits.map(value => Math.exp(value - maximum));
  const denominator = exponentials.reduce((sum, value) => sum + value, 0);
  return [exponentials.map(value => value / denominator), hasFeatures];
}

export function suggest(model, title) {
  if (typeof title !== "string") {
    throw new TypeError("The title must be a string.");
  }
  const result = {
    status: "review",
    reason: "empty",
    suggestion: null,
    alternatives: [],
    model_version: model.version,
  };
  if (title.split(SEPARATORS).every(token => token.length === 0)) return result;

  const [scores, hasFeatures] = scoresFor(model, title);
  if (!hasFeatures) return { ...result, reason: "unknown_text" };

  const indices = model.categories
    .map((_category, index) => index)
    .sort((left, right) => scores[right] - scores[left] || right - left);
  result.alternatives = indices.slice(0, 3).map(index => ({
    ...model.categories[index],
    score: scores[index],
  }));
  const best = indices[0];
  if (scores[CLASS_COUNT - 1] > scores[best]) {
    result.reason = "other";
  } else if (scores[best] < model.threshold) {
    result.reason = "low_score";
  } else {
    result.status = "suggestion";
    result.reason = "above_threshold";
    result.suggestion = result.alternatives[0];
  }
  return result;
}
