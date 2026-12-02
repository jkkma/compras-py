import { fetchVerifiedAsset } from "./item-inference.mjs";
import { parseModel } from "./inference.mjs";

const TITLE_CLASSES = [
  "15000000", "25000000", "43000000", "44000000", "50000000",
  "73000000", "76000000", "78000000", "90000000", "MANUAL_REVIEW",
];
const SUPPORTED = TITLE_CLASSES.slice(0, -1);
const TITLE_POLICY_SHA256 = "96ce158a4d80f55b00d0e245c10c5dbadb5a80bd3e8cb70c957831aa31d54e36";
const TITLE_PYTHON_SHA256 = "f2c3fd49726db0282f0aa5fa2442822b9faea9b874454ea8bc41badf27136bfe";
const TITLE_BYTES_SHA256 = "d2b06655733657199b10421da0db3412a7e84dfcb5fc852b8cc6f6a88060583e";
const TITLE_DECODED_SHA256 = "725d4f315d7351cce73c66088a536062204747dc8a386c2c72096ceb4df7d865";
const THRESHOLD = 0.59;
const MINIMUM_USABLE = 2;
const FEATURE_ORDER = [
  "logit_p1", "p1", "p1_minus_p2", "p1_minus_p_other", "entropy",
  ...SUPPORTED.map(code => `title_top_${code}`),
  "log_total_items", "log_usable_items", "usable_share", "log_predicted_distinct",
  "modal_share", "runner_up_share", "modal_margin", "predicted_entropy",
  "same_segment_probability", "mean_item_confidence", "mean_modal_item_confidence",
  "title_best_share", "title_second_share", "title_matches_mode",
  "title_agrees_with_mode_probability", "title_eligible",
  ...SUPPORTED.map(code => `modal_class_${code}`),
];

function matchesList(values, expected) {
  return Array.isArray(values) && Array.isArray(expected) && values.length === expected.length
    && expected.every((value, index) => values[index] === value);
}

function validTree(tree) {
  if (!Array.isArray(tree) || tree.length < 1 || tree.length > 29) return false;
  const children = new Set();
  for (const [index, node] of tree.entries()) {
    if (!Array.isArray(node)) return false;
    if (node.length === 1 && Number.isFinite(node[0])) continue;
    const [feature, threshold, left, right, missingGoesLeft] = node;
    if (node.length !== 5 || !Number.isInteger(feature) || feature < 0 || feature >= FEATURE_ORDER.length
      || !Number.isFinite(threshold) || typeof missingGoesLeft !== "boolean"
      || !Number.isInteger(left) || !Number.isInteger(right) || left <= index || right <= index
      || left >= tree.length || right >= tree.length || left === right || children.has(left) || children.has(right)) {
      return false;
    }
    children.add(left);
    children.add(right);
  }
  return children.size === tree.length - 1;
}

export async function loadMixedTitleModel(manifest, options) {
  const title = manifest?.provenance?.titleBrowserAsset;
  if (title?.sha256 !== TITLE_BYTES_SHA256 || title.decodedSha256 !== TITLE_DECODED_SHA256
    || title.bytes !== 763686 || title.path !== "model.f16.bin.gz"
    || manifest.provenance.titlePythonSha256 !== TITLE_PYTHON_SHA256) {
    throw new Error("The mixed detector title dependency differs from the frozen manifest.");
  }
  const bytes = await fetchVerifiedAsset({ ...manifest, assets: { title } }, "title", options);
  const model = parseModel(bytes.buffer);
  if (model.schema !== 3 || model.policy_sha256 !== TITLE_POLICY_SHA256
    || !matchesList(model.classes, TITLE_CLASSES) || model.version !== manifest.provenance.titleVersion) {
    throw new Error("The mixed detector title model differs from the frozen policy.");
  }
  return model;
}

export async function loadMixedDetector(manifest, options) {
  if (manifest?.thresholds?.mixed !== THRESHOLD) throw new Error("The mixed detector policy is invalid.");
  const bytes = await fetchVerifiedAsset(manifest, "mixed", options);
  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw new Error("The mixed detector metadata is invalid.", { cause: error });
  }
  if (data?.format !== "phase2-mixed-hgb-v1" || !matchesList(data.title_classes, TITLE_CLASSES)
    || !matchesList(data.item_classes, manifest.classes) || data.item_classes.length !== 56
    || new Set(data.item_classes).size !== data.item_classes.length
    || data.item_classes.some(code => typeof code !== "string" || code.length !== 8 || /[^0-9]/u.test(code))
    || !SUPPORTED.every(code => data.item_classes.includes(code))
    || !matchesList(data.feature_order, FEATURE_ORDER) || data.minimum_usable_items !== MINIMUM_USABLE
    || data.threshold !== THRESHOLD || !Number.isFinite(data.baseline_logit)
    || !matchesList(data.tree_node_format?.leaf, ["value"])
    || !matchesList(data.tree_node_format?.split,
      ["feature_index", "threshold_inclusive_left", "left_index", "right_index", "missing_goes_left"])
    || data.source_sha256?.["repository/data/model.json.gz"] !== TITLE_PYTHON_SHA256
    || !manifest.assets.desc?.sha256
    || data.source_sha256?.["phase2_itemfit/item_desc.f16.bin.gz"] !== manifest.assets.desc.sha256
    || !Array.isArray(data.trees) || data.trees.length !== 120 || !data.trees.every(validTree)) {
    throw new Error("The mixed detector metadata is inconsistent with the manifest.");
  }
  const itemOrder = data.item_classes.map((_code, index) => index)
    .sort((left, right) => data.item_classes[left] < data.item_classes[right] ? -1 : 1);
  return {
    trees: data.trees,
    baselineLogit: data.baseline_logit,
    featureOrder: data.feature_order,
    threshold: data.threshold,
    itemClasses: data.item_classes,
    itemOrder,
    itemIndexByCode: new Map(data.item_classes.map((code, index) => [code, index])),
  };
}

function entropyTerm(probability) {
  return probability * Math.log(Math.max(probability, 1e-12));
}

export function mixedBasketFeatures(detector, title, items) {
  const { probabilities, hasFeatures, classes, policySha256 } = title;
  if (policySha256 !== TITLE_POLICY_SHA256 || !matchesList(classes, TITLE_CLASSES)
    || !Array.isArray(probabilities) || probabilities.length !== TITLE_CLASSES.length
    || probabilities.findIndex(value => !Number.isFinite(value) || value < 0 || value > 1) !== -1
    || typeof hasFeatures !== "boolean") {
    throw new Error("The mixed detector requires the frozen v3 title probabilities.");
  }
  const [best, second] = SUPPORTED.map((_code, index) => index)
    .sort((left, right) => probabilities[right] - probabilities[left] || right - left);
  const p1 = probabilities[best];
  const p2 = probabilities[second];
  const pOther = probabilities[SUPPORTED.length];
  const clipped = Math.min(Math.max(p1, 1e-6), 1 - 1e-6);
  const titleEntropy = -probabilities.reduce((sum, value) => sum + entropyTerm(value), 0);

  const { itemClasses, itemOrder, itemIndexByCode } = detector;
  const votes = new Uint32Array(itemClasses.length);
  const confidences = new Float64Array(itemClasses.length);
  let used = 0;
  for (const { index, confidence, usable } of items) {
    if (usable === false) continue;
    if (usable !== true || !Number.isInteger(index) || index < 0 || index >= votes.length
      || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      throw new Error("Invalid description-model prediction for the mixed detector.");
    }
    votes[index] += 1;
    confidences[index] += Math.fround(confidence);
    used += 1;
  }

  const denominator = Math.max(1, used);
  let modeIndex = -1;
  let modeCount = -1;
  let runnerCount = -1;
  let distinct = 0;
  let basketEntropy = 0;
  let sameSegment = 0;
  let confidenceSum = 0;
  // The frozen runtime sums in ascending segment order and gives the first code each tie.
  for (const index of itemOrder) {
    const count = votes[index];
    if (count === 0) continue;
    distinct += 1;
    if (count > modeCount) {
      runnerCount = modeCount;
      modeCount = count;
      modeIndex = index;
    } else if (count > runnerCount) {
      runnerCount = count;
    }
    const share = count / denominator;
    basketEntropy -= entropyTerm(share);
    sameSegment += share * share;
    confidenceSum += confidences[index];
  }
  const observed = items.length;
  const mode = itemClasses[modeIndex];
  const modalShare = Math.max(0, modeCount) / denominator;
  const runnerShare = Math.max(0, runnerCount) / denominator;
  const titleTop = SUPPORTED[best];
  const titleRunner = SUPPORTED[second];
  const titleModeIndex = SUPPORTED.indexOf(mode);
  // For integer counts Math.log(1 + count) matches the frozen tree's threshold side,
  // including 13 items, where Math.log1p(13) can round above an inclusive split.
  const features = [
    Math.log(clipped / (1 - clipped)), p1, p1 - p2, p1 - pOther, titleEntropy,
    ...SUPPORTED.map((_code, index) => Number(index === best)),
    Math.log(1 + observed), Math.log(1 + used), used / Math.max(1, observed), Math.log(1 + distinct),
    modalShare, runnerShare, modalShare - runnerShare, basketEntropy, sameSegment,
    confidenceSum / denominator, modeIndex >= 0 ? confidences[modeIndex] / modeCount : 0,
    hasFeatures ? votes[itemIndexByCode.get(titleTop)] / denominator : 0,
    hasFeatures ? votes[itemIndexByCode.get(titleRunner)] / denominator : 0,
    Number(hasFeatures && titleTop === mode),
    titleModeIndex >= 0 ? probabilities[titleModeIndex] : 0,
    Number(hasFeatures && p1 >= pOther),
    ...SUPPORTED.map(code => Number(code === mode)),
  ];
  return { features, usableItems: used };
}

export function predictMixedBasket(detector, title, items) {
  const { features, usableItems } = mixedBasketFeatures(detector, title, items);
  if (usableItems < MINIMUM_USABLE) return { score: 0, alert: false, usableItems };
  let logit = detector.baselineLogit;
  for (const tree of detector.trees) {
    let node = tree[0];
    while (node.length > 1) {
      const [feature, threshold, left, right, missingGoesLeft] = node;
      const value = features[feature];
      const goLeft = Number.isNaN(value) ? missingGoesLeft : value <= threshold;
      node = tree[goLeft ? left : right];
    }
    logit += node[0];
  }
  const score = 1 / (1 + Math.exp(-logit));
  return { score, alert: score >= detector.threshold, usableItems };
}
