const PUBLIC_NOTICE_URL = /^https:\/\/www\.contrataciones\.gov\.py\/licitaciones\/convocatoria\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\.html$/;
const GENERIC_TERMS = new Set([
  'adquisicion', 'ano', 'compra', 'con', 'contratacion', 'convocatoria', 'del', 'ejercicio',
  'entrega', 'entre', 'esta', 'este', 'las', 'licitacion', 'llamado', 'los', 'mediante',
  'municipalidad', 'para', 'plurianual', 'por', 'provision', 'que', 'segun', 'servicio',
  'sin', 'sobre', 'suministro', 'sus', 'una', 'uno', 'varia', 'vario', 'vigencia',
]);

export function noticeTerms(title) {
  const words = title.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/\p{L}{3,}/gu) ?? [];
  const singulars = words.map(word => word.length > 4 ? word.replace(/([aeiou])s$/, '$1') : word);
  return new Set(singulars.filter(word => !GENERIC_TERMS.has(word)));
}

export async function loadTenderNotices() {
  const response = await fetch(new URL('./assets/tender-notices.json', import.meta.url));
  if (!response.ok) throw new Error(`Could not load DNCP notices (HTTP ${response.status}).`);
  const payload = await response.json();
  if (payload?.schema_version !== 1 || !Array.isArray(payload.notices)) {
    throw new Error('The DNCP notice index format is unsupported.');
  }

  const byCategory = new Map();
  for (const notice of payload.notices) {
    if (typeof notice?.category_id !== 'string' || !/^\d{8}$/.test(notice.category_id)
      || typeof notice.title !== 'string' || !notice.title.trim()
      || typeof notice.url !== 'string' || !PUBLIC_NOTICE_URL.test(notice.url)) continue;
    const category = byCategory.get(notice.category_id) ?? [];
    category.push({
      id: typeof notice.id === 'string' && /^\d+$/.test(notice.id) ? notice.id : '',
      title: notice.title,
      url: notice.url,
      terms: noticeTerms(notice.title),
      publishedOn: typeof notice.published_on === 'string' ? notice.published_on : '',
    });
    byCategory.set(notice.category_id, category);
  }
  for (const category of byCategory.values()) {
    category.sort((left, right) => right.publishedOn.localeCompare(left.publishedOn));
  }
  return byCategory;
}

export function findTenderNotice(notices, categoryCode, terms) {
  const candidates = notices.get(categoryCode);
  if (!candidates?.length) return null;

  // Use the most recent example when no specific words overlap.
  let best = candidates[0];
  let bestOverlap = 0;
  for (const candidate of candidates) {
    let overlap = 0;
    for (const term of candidate.terms) {
      if (terms.has(term)) overlap += 1;
    }
    if (overlap > bestOverlap
      || (overlap > 0 && overlap === bestOverlap && candidate.terms.size < best.terms.size)) {
      best = candidate;
      bestOverlap = overlap;
    }
  }
  return { id: best.id, title: best.title, url: best.url, related: bestOverlap > 0 };
}
