import { loadModel, suggest } from './inference.mjs';
import { findTenderNotice, loadTenderNotices, noticeTerms } from './tender-notices.mjs';

const translations = {
  "compras-py · Procurement category reviewer": "compras-py · Revisión de categorías",
  "Explore DNCP categories for a Paraguayan public procurement title and make an informed decision.": "Explorá categorías de la DNCP para un título de convocatoria y tomá la decisión con información.",
  "An independent tool for reviewing categories of public tenders in Paraguay.": "Una herramienta independiente para revisar categorías de licitaciones públicas de Paraguay.",
  "compras-py, home": "compras-py, inicio",
  "Main navigation": "Navegación principal",
  "How it works": "Cómo funciona",
  "Scope": "Alcance",
  "PUBLIC PROCUREMENT · PARAGUAY": "COMPRAS PÚBLICAS · PARAGUAY",
  "Find categories to": "Encontrá categorías para",
  "review.": "revisar.",
  "Enter a Spanish-language tender title and explore up to three DNCP categories.": "Ingresá el título de una convocatoria y explorá hasta tres categorías de la DNCP.",
  "What is compras-py?": "¿Qué es compras-py?",
  "It’s a machine learning model that classifies public tenders by their Spanish titles. It learned to associate words with categories from 8,734 tenders published in 2025 on the website of Paraguay’s National Directorate of Public Procurement (DNCP).": "Es un modelo de aprendizaje automático que clasifica licitaciones por su título en español. Aprendió a relacionar palabras con categorías a partir de 8.734 licitaciones de 2025 del portal de la Dirección Nacional de Contrataciones Públicas (DNCP).",
  "When you enter a title, the model suggests up to three of the nine categories it recognizes. If the title is ambiguous, it can flag it for manual review.": "Cuando ingresás un título, sugiere hasta tres de las nueve categorías que reconoce. Si el título es ambiguo, puede marcarlo para revisión manual.",
  "DNCP tender 490249": "Convocatoria DNCP 490249",
  "Purchase of mineral water": "Adquisición de agua mineral",
  "Model’s top suggestion": "Primera sugerencia del modelo",
  "50000000 · Food, beverages and tobacco": "50000000 · Alimentos, bebidas y tabaco",
  "Try this title in the reviewer": "Probar este título en el revisor",
  "THE REVIEWER": "EL REVISOR",
  "Start with a title.": "Empezá con un título.",
  "Review one tender or work with a small file.": "Revisá una convocatoria o trabajá con un archivo pequeño.",
  "Loading model": "Cargando modelo",
  "Review mode": "Modo de revisión",
  "Single title": "Un título",
  "CSV file": "Archivo CSV",
  "up to 100 rows": "hasta 100 filas",
  "ENTER": "INGRESAR",
  "Only the title text is used.": "Solo se usa el texto del título.",
  "Find categories": "Buscar categorías",
  "REVIEW AND DECIDE": "REVISAR Y DECIDIR",
  "Your review starts here": "Tu revisión empieza acá",
  "Enter a title to see up to three possible categories. You can always choose another option.": "Ingresá un título para ver hasta tres categorías posibles. Siempre podés elegir otra opción.",
  "UPLOAD FILE": "CARGAR ARCHIVO",
  "Review multiple titles": "Revisá varios títulos",
  "Upload a UTF-8 CSV with one column named": "Subí un CSV UTF-8 con una columna",
  ". Each row is reviewed separately.": ". Cada fila se revisa por separado.",
  "Choose CSV file": "Elegir archivo CSV",
  "Up to 100 rows · comma-separated columns · quoted fields supported": "Hasta 100 filas · columnas separadas por comas · se admiten comillas",
  "REVIEW EACH ROW": "REVISAR CADA FILA",
  "Download review": "Descargar revisión",
  "Each exported row includes its original CSV record number (the header is 1) and the id column, if present. Other original columns are not exported. Rows without a decision remain pending. Choose “None of these” to record another category or manual review.": "Cada fila exportada incluye el número de registro del CSV original (el encabezado es 1) y la columna id, si existe. Las demás columnas originales no se exportan. Las filas sin decisión quedan pendientes. Elegí «Ninguna de estas» para indicar otra categoría o revisión manual.",
  "Model alternatives": "Alternativas del modelo",
  "Review decision": "Decisión de revisión",
  "Your work stays in your browser.": "Trabajás en tu navegador.",
  "The title and file are not sent to this application’s server. Review the information before sharing the exported CSV.": "El título y el archivo no se envían a un servidor de esta aplicación. Revisá la información antes de compartir el CSV exportado.",
  "THE PROCESS": "EL PROCESO",
  "A tool to support review,": "Una ayuda para revisar,",
  "not an automatic decision.": "no una decisión automática.",
  "A category may depend on details missing from the title. Always consult the tender documents and procurement information.": "Una categoría puede depender de detalles que no están en el título. Consultá siempre el pliego y la información de la convocatoria.",
  "Enter the title": "Ingresá el título",
  "Paste a Spanish-language tender title or upload a small CSV file.": "Pegá una convocatoria en español o cargá un archivo CSV pequeño.",
  "Compare options": "Compará opciones",
  "The model ranks up to three categories it was trained on. Some inputs are flagged for manual review.": "El modelo ordena hasta tres categorías entrenadas. Algunas entradas se marcan para revisión manual.",
  "Confirm or correct": "Confirmá o corregí",
  "Choose an alternative, specify another category, or record that manual review is needed.": "Elegí una alternativa, indicá otra categoría o dejá constancia de que requiere revisión.",
  "SCOPE AND EVIDENCE": "ALCANCE Y EVIDENCIA",
  "A useful starting": "Útil como punto",
  "point.": "de partida.",
  "The model knows nine categories, not the full catalog. Ambiguous titles or titles outside that set can produce incorrect suggestions.": "El modelo conoce nueve categorías, no todo el catálogo. Los títulos ambiguos o fuera de ese conjunto pueden producir sugerencias incorrectas.",
  "View methodology and code": "Ver metodología y código",
  "RETROSPECTIVE TEST · JUL–SEP 2026": "PRUEBA RETROSPECTIVA · JUL–SEP 2026",
  "Across the full workflow, 263 of 289 cases above the threshold matched the archived category. Those 289 represent 10.6% of the 2,726 titles. The result fell short of the 95% target. Human confirmation remains necessary.": "En el flujo completo, 263 de 289 casos que superaron el umbral coincidieron con la categoría archivada. Esos 289 representan el 10,6 % de los 2.726 títulos. El resultado quedó por debajo del objetivo de 95 %. La confirmación humana sigue siendo necesaria.",
  "Independent project. Public data from": "Proyecto independiente. Datos públicos de la",
  "Code and methodology ↗": "Código y metodología ↗",
  "Enter a title to continue.": "Ingresá un título para continuar.",
  "There is not enough recognizable information to suggest categories. Review the tender documents.": "No hay suficiente información reconocible para sugerir categorías. Revisá el pliego.",
  "The model identifies this title as potentially outside its trained categories. Review the tender documents.": "El modelo identifica este título como posible caso fuera de las categorías entrenadas. Revisá el pliego.",
  "The signal is weak. Compare the alternatives with the tender documents.": "La señal es débil. Compará las alternativas con el pliego.",
  "Compare the alternatives with the tender documents before deciding.": "Compará las alternativas con el pliego antes de decidir.",
  "You can specify another category or leave this case for manual review.": "Podés indicar otra categoría o dejar el caso para revisión manual.",
  "Selection recorded on this screen. Review the documents before using it.": "Selección registrada en esta pantalla. Revisá la documentación antes de utilizarla.",
  "You have not selected an option yet.": "Todavía no elegiste una opción.",
  "Options to review": "Opciones para revisar",
  "Manual review": "Revisión manual",
  "Suggestion available": "Sugerencia disponible",
  "Suggestion": "Sugerencia",
  "FIRST ALTERNATIVE · ": "PRIMERA ALTERNATIVA · ",
  "Related DNCP tender": "Convocatoria relacionada de la DNCP",
  "Example DNCP tender": "Ejemplo de convocatoria de la DNCP",
  "Loading DNCP tenders…": "Cargando convocatorias de la DNCP…",
  "No DNCP reference tender available.": "No hay una convocatoria de referencia de la DNCP.",
  "Opens in a new tab": "Abre en una pestaña nueva",
  "OTHER OPTION": "OTRA OPCIÓN",
  "None of these / manual review": "Ninguna de estas / revisión manual",
  "Other category or note (optional)": "Otra categoría o nota (opcional)",
  "e.g. category to confirm": "Ej. categoría a confirmar",
  "Enter a title": "Ingresá un título",
  "Type or paste a Spanish title to find categories.": "Escribí o pegá un título para buscar categorías.",
  "Could not analyze the title": "No pudimos analizar el título",
  "Try again or review the tender manually.": "Intentá de nuevo o revisá la convocatoria manualmente.",
  "The title changed": "El título cambió",
  "Find categories again to review this text.": "Buscá categorías de nuevo para revisar este texto.",
  "There are characters after a closing quote.": "Hay caracteres después de una comilla de cierre.",
  "A quote appears in an invalid position.": "Hay una comilla en una posición no válida.",
  "A quoted field is not closed.": "Falta cerrar una comilla en el archivo.",
  "(Empty title)": "(Título vacío)",
  "No alternatives": "Sin alternativas",
  "Pending": "Pendiente",
  "Your file is queued and will be reviewed when the model is ready.": "Tu archivo está en espera y se revisará cuando el modelo esté listo.",
  "Your file is queued. Retry loading the model to review it.": "Tu archivo está en espera. Reintentá la carga del modelo para revisarlo.",
  "Reading and reviewing the CSV…": "Leyendo y revisando el CSV…",
  "The file exceeds 1 MB. Choose a smaller file.": "El archivo supera 1 MB. Elegí un archivo más pequeño.",
  "Save the file with UTF-8 encoding.": "Guardá el archivo con codificación UTF-8.",
  "The file needs a header row and at least one data row.": "El archivo necesita una fila de encabezados y al menos una fila de datos.",
  "Include exactly one column named titulo, título, or title.": "Incluí una única columna llamada titulo, título o title.",
  "The file exceeds the 100-row limit.": "El archivo supera el límite de 100 filas.",
  "Every row must have the same number of columns as the header.": "Todas las filas deben tener la misma cantidad de columnas que el encabezado.",
  "Empty title: manual review required.": "Título vacío: requiere revisión manual.",
  "Title exceeds 2,000 characters: manual review required.": "Título de más de 2000 caracteres: requiere revisión manual.",
  "Could not read the CSV.": "No se pudo leer el CSV.",
  "The previous review has been preserved.": "Se conserva la revisión anterior.",
  "Model available": "Modelo disponible",
  "Model unavailable": "Modelo no disponible",
  "Could not load the model": "No se pudo cargar el modelo",
  "Retry loading the model": "Reintentar la carga del modelo",
  "Check your connection and retry loading the model.": "Comprobá tu conexión y reintentá la carga del modelo.",
  "Open the reviewer in a browser that supports gzip decompression.": "Abrí el revisor en un navegador compatible con la descompresión gzip.",
  "No categories suggested. Review the title manually.": "No se sugirieron categorías. Revisá el título manualmente.",
  "Tender title": "Título de la convocatoria",
  "Example translation shown; the model evaluates its original Spanish title.": "Se muestra el título original en español, que usa el modelo.",
  "Enter the original Spanish title as published; the model uses Spanish text.": "Ingresá el título original en español tal como fue publicado.",
  "Enter my own Spanish title →": "Ingresar mi propio título en español →",
  "Enter the original Spanish tender title": "Ingresá el título original de la convocatoria en español",
  "Try a translated example:": "Probá un ejemplo:",
  "Fuel and lubricants": "Combustible y lubricantes",
  "General supplies": "Insumos varios",
  "Hospital construction": "Construcción hospitalaria",
  "Enter a Spanish title": "Ingresá un título en español",
  "Type or paste a title to find categories.": "Escribí o pegá un título para buscar categorías.",
  "or": "o",
  "Language": "Idioma",
  "Title": "Título",
  "Source row": "Fila de origen",
  "The CSV must contain at most one id column.": "El CSV debe contener como máximo una columna id.",
  "titles in the nine categories had their archived category among the top three. This measure includes only cases within scope.": "títulos de las nueve categorías tuvieron su categoría archivada entre las tres primeras. Esta medida solo incluye casos dentro del alcance."
};
let language = (() => { try { return localStorage.getItem('compras-py-language') === 'en' ? 'en' : 'es'; } catch { return 'es'; } })();
const t = text => language === 'es' ? (translations[text] ?? text) : text;
const categoryLabel = category => language === 'es' ? (category.label_es ?? category.label) : category.label;
let lastResult = null;
let lastTitle = null;
let singleHint = ['Your review starts here', 'Enter a title to see up to three possible categories. You can always choose another option.'];
const englishFor = text => Object.entries(translations).find(([, value]) => value === text)?.[0] ?? text;
const staticText = [];
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
while (walker.nextNode()) {
  const node = walker.currentNode;
  if (!node.parentElement.closest('script, #single-result, #model-status, #batch-message, #batch-progress, #batch-body, #input-mode-note')) {
    const current = node.nodeValue; const trimmed = current.trim(); if (trimmed) staticText.push([node, current.replace(trimmed, englishFor(trimmed))]);
  }
}
const staticAttributes = [...document.querySelectorAll('[aria-label], [placeholder]')].flatMap(node => ['aria-label', 'placeholder'].filter(attr => node.hasAttribute(attr)).map(attr => [node, attr, englishFor(node.getAttribute(attr))]));
function translateStatic() {
  for (const [node, original] of staticText) {
    const trimmed = original.trim(); const translated = t(trimmed);
    node.nodeValue = original.replace(trimmed, translated);
  }
  for (const [node, attr, original] of staticAttributes) node.setAttribute(attr, t(original));
  document.documentElement.lang = language;
  document.title = t('compras-py · Procurement category reviewer');
  document.querySelector('meta[name="description"]').content = t('An independent tool for reviewing categories of public tenders in Paraguay.');
  document.querySelector('meta[property="og:title"]').content = document.title;
  document.querySelector('meta[property="og:description"]').content = t('Explore DNCP categories for a Paraguayan public procurement title and make an informed decision.');
  document.querySelector('#language-es').setAttribute('aria-pressed', String(language === 'es'));
  document.querySelector('#language-en').setAttribute('aria-pressed', String(language === 'en'));
}

const $ = (selector) => document.querySelector(selector);
const titleInput = $('#title-input');
const resultBox = $('#single-result');
const status = $('#model-status');
const analyzeButton = $('#analyze');
const retryButton = $('#retry-model');
const announcement = $('#single-announcement');
let model;
let modelState;
let queuedFile;
let batch = [];
let sampleSource = 'Adquisición de combustibles y lubricantes para vehículos';
const sampleEnglish = 'Purchase of fuel and lubricants for vehicles';
let tenderNotices;
let noticesLoaded;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = t(text);
  if (className) node.className = className;
  return node;
}
function tenderSource(categoryCode, terms) {
  const source = element('div', undefined, 'tender-source');
  const update = () => {
    const notice = findTenderNotice(tenderNotices, categoryCode, terms);
    if (!notice) {
      source.textContent = t('No DNCP reference tender available.');
      return;
    }

    const link = element('a');
    link.href = notice.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-description', t('Opens in a new tab'));
    const title = element('span');
    title.lang = 'es';
    title.textContent = notice.title;
    const arrow = element('span', ' ↗');
    arrow.setAttribute('aria-hidden', 'true');
    link.append(title, arrow);
    const caption = element('div');
    caption.append(element('span', notice.related ? 'Related DNCP tender' : 'Example DNCP tender'));
    if (notice.id) caption.append(document.createTextNode(` · ID ${notice.id}`));
    source.replaceChildren(caption, link);
  };

  if (tenderNotices) update();
  else {
    source.textContent = t('Loading DNCP tenders…');
    noticesLoaded ??= loadTenderNotices().catch(() => new Map()).then(index => { tenderNotices = index; });
    noticesLoaded.then(() => { if (source.isConnected) update(); });
  }
  return source;
}
function updateCount() { const number = new Intl.NumberFormat(language === 'es' ? 'es-PY' : 'en-US'); $('#char-count').textContent = `${number.format(titleInput.value.length)} / ${number.format(2000)}`; }
function describe(result) {
  if (result.reason === 'empty') return 'Enter a title to continue.';
  if (result.reason === 'unknown_text') return 'There is not enough recognizable information to suggest categories. Review the tender documents.';
  if (result.reason === 'other') return 'The model identifies this title as potentially outside its trained categories. Review the tender documents.';
  if (result.reason === 'low_score') return 'The signal is weak. Compare the alternatives with the tender documents.';
  return 'Compare the alternatives with the tender documents before deciding.';
}
function updateSingleDecision() {
  const selected = resultBox.querySelector('input[name="decision"]:checked');
  const detail = $('#single-other');
  if (detail) detail.hidden = selected?.value !== 'other';
  const message = $('#single-decision-status');
  if (message) message.textContent = t(selected ? (selected.value === 'other' ? 'You can specify another category or leave this case for manual review.' : 'Selection recorded on this screen. Review the documents before using it.') : 'You have not selected an option yet.');
}
function renderSingle(result) {
  lastResult = result;
  resultBox.className = 'result-content';
  resultBox.replaceChildren();
  const heading = element('div', undefined, 'result-heading');
  const headingText = element('div');
  const title = element('h3', 'Options to review');
  title.tabIndex = -1;
  headingText.append(title, element('p', describe(result)));
  heading.append(headingText, element('span', result.status === 'review' ? 'Manual review' : 'Suggestion', `review-badge${result.status === 'review' ? ' caution' : ''}`));
  resultBox.append(heading);
  const options = element('div', undefined, 'options');
  const terms = noticeTerms(sampleSource ?? titleInput.value);
  result.alternatives.forEach((category, index) => {
    const option = element('div', undefined, 'option');
    option.dataset.categoryCode = category.code;
    const label = element('label', undefined, 'option-choice');
    const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'decision'; radio.value = category.code;
    const copy = element('span'); copy.append(element('strong', `${index === 0 ? t('FIRST ALTERNATIVE · ') : ''}${category.code}`), document.createTextNode(categoryLabel(category)));
    label.append(radio, copy);
    option.append(label, tenderSource(category.code, terms));
    options.append(option);
  });
  const other = element('label', undefined, 'option option-choice');
  const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'decision'; radio.value = 'other';
  const copy = element('span'); copy.append(element('strong', 'OTHER OPTION'), document.createTextNode(t('None of these / manual review')));
  other.append(radio, copy); options.append(other); resultBox.append(options);
  const detail = element('div', undefined, 'decision-detail'); detail.id = 'single-other'; detail.hidden = true;
  const detailLabel = element('label', 'Other category or note (optional)'); detailLabel.htmlFor = 'single-other-text';
  const detailInput = document.createElement('input'); detailInput.id = 'single-other-text'; detailInput.className = 'other-input'; detailInput.maxLength = 500; detailInput.placeholder = t('e.g. category to confirm');
  detail.append(detailLabel, detailInput); resultBox.append(detail);
  const decisionStatus = element('p', 'You have not selected an option yet.', 'decision-status'); decisionStatus.id = 'single-decision-status'; resultBox.append(decisionStatus);
  options.addEventListener('change', updateSingleDecision);
}
function singleMessage(heading, message) {
  singleHint = [heading, message];
  lastResult = null;
  resultBox.className = 'empty-state';
  resultBox.replaceChildren(element('h3', heading), element('p', message));
}
function runSingle(reveal = false) {
  const title = sampleSource ?? titleInput.value.trim();
  if (!title) {
    singleMessage('Enter a title', 'Type or paste a Spanish title to find categories.');
    announcement.textContent = t('Enter a title to continue.');
    titleInput.focus();
    return;
  }
  try {
    if (!lastResult || lastTitle !== title) {
      renderSingle(suggest(model, title));
      lastTitle = title;
    }
    if (reveal) {
      const heading = resultBox.querySelector('h3');
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const count = lastResult.alternatives.length;
      announcement.textContent = count === 0 ? t('No categories suggested. Review the title manually.')
        : language === 'es' ? `Tenés ${count} categorías para revisar.` : `${count} categories to review.`;
    }
  } catch {
    singleMessage('Could not analyze the title', 'Try again or review the tender manually.');
    announcement.textContent = t('Could not analyze the title');
  }
}
for (const tab of document.querySelectorAll('[role="tab"]')) {
  tab.addEventListener('click', () => {
    for (const candidate of document.querySelectorAll('[role="tab"]')) {
      const active = candidate === tab;
      candidate.setAttribute('aria-selected', String(active)); candidate.tabIndex = active ? 0 : -1;
      document.getElementById(candidate.getAttribute('aria-controls')).hidden = !active;
    }
    if (tab.id === 'tab-batch') renderBatchIfNeeded();
  });
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const tabs = [...document.querySelectorAll('[role="tab"]')];
    const target = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[(tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    target.click(); target.focus();
  });
}
titleInput.value = language === 'es' ? sampleSource : sampleEnglish; translateStatic(); updateCount();
$('#input-mode-note').textContent = t('Example translation shown; the model evaluates its original Spanish title.');
$('#batch-message').textContent = t('Up to 100 rows · comma-separated columns · quoted fields supported');
$('#custom-title').addEventListener('click', () => {
  sampleSource = null; lastResult = null; titleInput.readOnly = false; titleInput.value = '';
  titleInput.lang = 'es';
  announcement.textContent = '';
  $('#input-mode-note').textContent = t('Enter the original Spanish title as published; the model uses Spanish text.');
  $('#custom-title').hidden = true; updateCount(); titleInput.focus();
  singleMessage('Enter a Spanish title', 'Type or paste a title to find categories.');
});
titleInput.addEventListener('input', () => {
  updateCount();
  if (lastResult) {
    singleMessage('The title changed', 'Find categories again to review this text.');
    announcement.textContent = t('Find categories again to review this text.');
  } else if (singleHint[0] === 'Enter a title' && titleInput.value.trim()) {
    singleMessage('Enter a Spanish title', 'Type or paste a title to find categories.');
    announcement.textContent = '';
  }
});
analyzeButton.addEventListener('click', () => runSingle(true));
document.querySelectorAll('[data-example]').forEach(button => button.addEventListener('click', event => {
  if ($('#panel-single').hidden) $('#tab-single').click();
  sampleSource = button.dataset.example; titleInput.value = language === 'es' ? sampleSource : button.dataset.english; titleInput.readOnly = true;
  titleInput.lang = language;
  $('#input-mode-note').textContent = t('Example translation shown; the model evaluates its original Spanish title.');
  $('#custom-title').hidden = false; updateCount();
  if (model) {
    event.preventDefault();
    runSingle(true);
  }
}));

// RFC 4180-style comma-separated input, including quoted commas and newlines.
function parseCSV(text) {
  const rows = []; let row = [], field = '', quoted = false, closed = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; closed = true; } }
      else field += c;
    } else if (closed) {
      if (c === ',') { row.push(field); field = ''; closed = false; }
      else if (c === '\n' || c === '\r') { row.push(field); rows.push(row); row = []; field = ''; closed = false; if (c === '\r' && text[i + 1] === '\n') i++; }
      else throw new Error('There are characters after a closing quote.');
    } else if (c === '"') {
      if (field !== '') throw new Error('A quote appears in an invalid position.');
      quoted = true;
    } else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { row.push(field); rows.push(row); row = []; field = ''; if (c === '\r' && text[i + 1] === '\n') i++; }
    else field += c;
  }
  if (quoted) throw new Error('A quoted field is not closed.');
  if (field !== '' || row.length || closed) { row.push(field); rows.push(row); }
  return rows;
}
let batchNotice = () => t('Up to 100 rows · comma-separated columns · quoted fields supported');
let batchNoticeError = false;
function batchMessage(message, error = false) { batchNotice = typeof message === 'function' ? message : () => t(message); batchNoticeError = error; showBatchMessage(); }
function showBatchMessage() { const box = $('#batch-message'); box.textContent = batchNotice(); box.classList.toggle('error', batchNoticeError); }
function progress() {
  const decided = batch.filter(row => row.decision).length;
  $('#batch-progress').textContent = language === 'es' ? `${decided} de ${batch.length} filas con decisión` : `${decided} of ${batch.length} rows have a decision`;
}
function makeOption(value, text) { const option = document.createElement('option'); option.value = value; option.textContent = t(text); return option; }
// Give input, paint and newer uploads a turn during large reviews.
async function forEachInSlices(items, isCurrent, visit, { paintRows = false } = {}) {
  let deadline = performance.now() + 8;
  for (let index = 0; index < items.length; index++) {
    if (!isCurrent()) return false;
    visit(items[index], index);
    // Inserting rows also costs layout and paint time after JavaScript yields.
    const frameFull = paintRows && (index + 1) % 10 === 0;
    if (index + 1 < items.length && (performance.now() >= deadline || frameFull)) {
      if (paintRows && !document.hidden) await new Promise(requestAnimationFrame);
      else if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve, 0));
      deadline = performance.now() + 8;
    }
  }
  return true;
}

function batchCell(label) {
  const cell = element('td');
  cell.setAttribute('role', 'cell');
  const caption = element('span', label, 'mobile-cell-label');
  caption.setAttribute('aria-hidden', 'true');
  cell.append(caption);
  return cell;
}
function batchRow(row) {
  const tr = element('tr');
  tr.setAttribute('role', 'row');
  const title = batchCell('Title');
  const titleText = element('span');
  titleText.textContent = row.title || t('(Empty title)');
  if (row.title) titleText.lang = 'es';
  title.append(titleText);
  const identity = element('span', undefined, 'row-identity');
  identity.textContent = `${t('Source row')} ${row.sourceRow}${row.sourceId ? ` · ID ${row.sourceId}` : ''}`;
  title.append(identity);
  if (row.error) title.append(element('span', row.error, 'row-warning'));
  const alternatives = batchCell('Model alternatives');
  if (row.result) {
    const summary = element('span', row.result.status === 'review' ? 'Manual review' : 'Suggestion available', 'row-warning'); alternatives.append(summary);
    const terms = noticeTerms(row.title);
    row.result.alternatives.forEach(category => {
      const alternative = element('div', undefined, 'batch-alternative');
      alternative.dataset.categoryCode = category.code;
      alternative.append(element('div', `${category.code} · ${categoryLabel(category)}`), tenderSource(category.code, terms));
      alternatives.append(alternative);
    });
    if (!row.result.alternatives.length) alternatives.append(element('div', 'No alternatives'));
  } else alternatives.append(element('div', 'No alternatives'));
  const decision = batchCell('Review decision');
  const select = document.createElement('select');
  select.setAttribute('aria-label', language === 'es' ? `Decisión para la fila ${row.sourceRow}` : `Decision for row ${row.sourceRow}`);
  select.append(makeOption('', 'Pending'));
  row.result?.alternatives.forEach(category => select.append(makeOption(category.code, `${category.code} · ${categoryLabel(category)}`)));
  select.append(makeOption('other', 'None of these / manual review'));
  const other = document.createElement('input');
  other.className = 'other-input';
  other.placeholder = t('Other category or note (optional)');
  other.maxLength = 500;
  other.setAttribute('aria-label', language === 'es' ? `Otra categoría o nota para la fila ${row.sourceRow}` : `Other category or note for row ${row.sourceRow}`);
  select.value = row.decision;
  other.value = row.note;
  other.hidden = row.decision !== 'other';
  select.addEventListener('change', () => {
    row.decision = select.value;
    other.hidden = select.value !== 'other';
    progress();
  });
  other.addEventListener('input', () => { row.note = other.value; });
  decision.append(select, other);
  tr.append(title, alternatives, decision);
  return tr;
}

let batchNeedsRender = false;
let renderVersion = 0;
function invalidateBatch() {
  renderVersion++;
  batchNeedsRender = true;
  renderBatchIfNeeded();
}
async function renderBatchIfNeeded() {
  const panel = $('#panel-batch');
  if (!batchNeedsRender || panel.hidden || !batch.length) return;
  const version = renderVersion;
  batchNeedsRender = false;
  const body = $('#batch-body');
  body.replaceChildren();
  $('#batch-results').hidden = false;
  progress();
  const complete = await forEachInSlices(batch,
    () => version === renderVersion && !panel.hidden,
    row => body.append(batchRow(row)), { paintRows: true });
  if (!complete && version === renderVersion) batchNeedsRender = true;
}
let latestUpload = 0;
function showQueuedFile() {
  if (modelState === 'failed') {
    batchMessage('Your file is queued. Retry loading the model to review it.', true);
  } else {
    batchMessage('Your file is queued and will be reviewed when the model is ready.');
  }
}

$('#csv-file').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  latestUpload++;
  queuedFile = null;
  if (file.size > 1024 * 1024) {
    batchMessage('The file exceeds 1 MB. Choose a smaller file.', true);
    return;
  }
  queuedFile = file;
  if (model) reviewQueuedFile();
  else showQueuedFile();
});

async function reviewQueuedFile() {
  const file = queuedFile;
  queuedFile = null;
  const uploadId = latestUpload;
  batchMessage('Reading and reviewing the CSV…');
  try {
    const bytes = await file.arrayBuffer();
    if (uploadId !== latestUpload) return;
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('Save the file with UTF-8 encoding.'); }
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error('The file needs a header row and at least one data row.');
    const header = rows.shift();
    const normalizedHeader = header.map(value => value.normalize('NFC').trim().toLowerCase());
    const indexes = normalizedHeader.map((value, i) => ['titulo', 'título', 'title'].includes(value) ? i : -1).filter(i => i >= 0);
    if (indexes.length !== 1) throw new Error('Include exactly one column named titulo, título, or title.');
    const idIndexes = normalizedHeader.map((value, i) => value === 'id' ? i : -1).filter(i => i >= 0);
    if (idIndexes.length > 1) throw new Error('The CSV must contain at most one id column.');
    if (rows.length > 100) throw new Error('The file exceeds the 100-row limit.');
    if (rows.some(row => row.length !== header.length)) throw new Error('Every row must have the same number of columns as the header.');
    const reviewed = [];
    const complete = await forEachInSlices(rows, () => uploadId === latestUpload, (row, index) => {
      const title = row[indexes[0]].trim();
      const error = !title ? 'Empty title: manual review required.' : title.length > 2000 ? 'Title exceeds 2,000 characters: manual review required.' : '';
      reviewed.push({
        title, sourceRow: index + 2, sourceId: idIndexes.length ? row[idIndexes[0]] : '',
        error, result: error ? null : suggest(model, title), decision: '', note: '',
      });
    });
    if (!complete || uploadId !== latestUpload) return;
    batch = reviewed;
    batchMessage(() => language === 'es' ? `${batch.length} ${batch.length === 1 ? 'fila cargada' : 'filas cargadas'}. Ninguna decisión está seleccionada por defecto.` : `${batch.length} ${batch.length === 1 ? 'row loaded' : 'rows loaded'}. No decision is selected by default.`);
    invalidateBatch();
  } catch (error) {
    if (uploadId === latestUpload) batchMessage(() =>
      `${t('Could not read the CSV.')} ${t(error.message)} ${t('The previous review has been preserved.')}`, true);
  }
}
function csvCell(value) {
  // Protect spreadsheet users from formula injection, while preserving displayed text.
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
$('#export-csv').addEventListener('click', () => {
  const rows = [['title','model_status','alternative_codes','decision','category_code','category_or_note','model_version','source_row','source_id']];
  for (const row of batch) {
    const category = row.result?.alternatives.find(item => item.code === row.decision);
    rows.push([row.title, row.error ? 'invalid_input' : row.result?.status, row.result?.alternatives.map(item => item.code).join(' | ') ?? '', !row.decision ? 'pending' : row.decision === 'other' ? 'none_manual_review' : 'category_selected', category?.code ?? '', row.decision === 'other' ? row.note : category?.label ?? '', row.result?.model_version ?? model.version, row.sourceRow, row.sourceId]);
  }
  const csv = '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a'); link.href = url; link.download = 'compras-py-review.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('#language-es').addEventListener('click', () => switchLanguage('es'));
$('#language-en').addEventListener('click', () => switchLanguage('en'));
function updateModelStatus() {
  const failed = modelState === 'failed' || modelState === 'unsupported';
  const label = failed ? 'Model unavailable' : modelState === 'ready' ? 'Model available' : 'Loading model';
  status.classList.toggle('error', failed);
  status.replaceChildren(element('span', undefined, 'status-dot'), document.createTextNode(t(label)));
  retryButton.hidden = modelState !== 'failed';
  retryButton.textContent = t('Retry loading the model');
  analyzeButton.disabled = modelState !== 'ready';
}

async function startModel() {
  if (modelState === 'loading' || modelState === 'ready') return;
  if (modelState === 'failed') {
    singleMessage('Your review starts here', 'Enter a title to see up to three possible categories. You can always choose another option.');
    if (document.activeElement === retryButton) {
      status.tabIndex = -1;
      status.focus();
    }
  }
  modelState = 'loading';
  updateModelStatus();
  if (queuedFile) showQueuedFile();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);
  try {
    model = await loadModel(undefined, { signal: controller.signal });
  } catch (error) {
    modelState = error.code === 'MODEL_GZIP_UNSUPPORTED' ? 'unsupported' : 'failed';
    updateModelStatus();
    singleMessage('Could not load the model', modelState === 'unsupported'
      ? 'Open the reviewer in a browser that supports gzip decompression.'
      : 'Check your connection and retry loading the model.');
    if (modelState === 'unsupported') {
      queuedFile = null;
      $('#csv-file').disabled = true;
      batchMessage('Open the reviewer in a browser that supports gzip decompression.', true);
    } else if (queuedFile) {
      showQueuedFile();
    }
    return;
  } finally {
    clearTimeout(timeout);
  }
  modelState = 'ready';
  updateModelStatus();
  if (sampleSource !== null) runSingle();
  else singleMessage('Enter a Spanish title', 'Type or paste a title to find categories.');
  if (queuedFile) reviewQueuedFile();
}
retryButton.addEventListener('click', startModel);
startModel();

function switchLanguage(next) {
  if (language === next) return;
  const selected = resultBox.querySelector('input[name="decision"]:checked')?.value;
  const note = $('#single-other-text')?.value ?? '';
  language = next;
  try { localStorage.setItem('compras-py-language', language); } catch { /* Preference is optional. */ }
  translateStatic();
  announcement.textContent = '';
  if (sampleSource !== null) {
    const sampleButton = [...document.querySelectorAll('[data-example]')].find(button => button.dataset.example === sampleSource);
    titleInput.value = language === 'es' ? sampleSource : sampleButton.dataset.english;
    titleInput.lang = language;
  }
  $('#input-mode-note').textContent = t(sampleSource !== null ? 'Example translation shown; the model evaluates its original Spanish title.' : 'Enter the original Spanish title as published; the model uses Spanish text.');
  updateCount();
  updateModelStatus();
  if (lastResult) {
    renderSingle(lastResult);
    if (selected) { const input = [...resultBox.querySelectorAll('input[name="decision"]')].find(item => item.value === selected); if (input) input.checked = true; updateSingleDecision(); }
    if ($('#single-other-text')) $('#single-other-text').value = note;
  } else {
    singleMessage(...singleHint);
  }
  if (batch.length) invalidateBatch();
  showBatchMessage();
}
