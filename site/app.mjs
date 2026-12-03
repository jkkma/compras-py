import { replaceContents } from './dom.mjs';
import { loadModel, suggest } from './inference.mjs';
import { findTenderNotice, loadTenderNotices, noticeTerms } from './tender-notices.mjs';

const translations = {
  "compras-py · Procurement category reviewer": "compras-py · Revisión de categorías",
  "Review Paraguayan public tenders by title, by item, or by checking catalog codes.": "Revisá compras públicas de Paraguay por título, por ítems o verificando códigos de catálogo.",
  "An independent tool for reviewing categories of public tenders in Paraguay.": "Una herramienta independiente para revisar categorías de licitaciones públicas de Paraguay.",
  "compras-py, home": "compras-py, inicio",
  "Main navigation": "Navegación principal",
  "How it works": "Cómo funciona",
  "Scope": "Alcance",
  "PUBLIC PROCUREMENT · PARAGUAY": "COMPRAS PÚBLICAS · PARAGUAY",
  "Explore public procurement categories.": "Explorá categorías de compras públicas.",
  "Review DNCP titles, items, or codes in your browser.": "Revisá títulos, ítems o códigos de la DNCP desde tu navegador.",
  "Review public tenders": "Revisar convocatorias",
  "By title": "Por título",
  "By item": "Por ítems",
  "Check codes": "Verificar códigos",
  "Number of titles": "Cantidad de títulos",
  "Multiple titles": "Varios títulos",
  "Multiple titles (CSV)": "Varios títulos (CSV)",
  "Paste the original title in Spanish": "Pegá el título original en español",
  "Try “Purchase of mineral water”": "Probar con «Adquisición de agua mineral»",
  "More examples": "Más ejemplos",
  "See all 9 categories in this mode": "Ver las 9 categorías de este modo",
  "Fuel and lubricants · 15000000": "Combustibles y lubricantes · 15000000",
  "Vehicles and accessories · 25000000": "Vehículos y accesorios · 25000000",
  "Information technology and telecommunications · 43000000": "Tecnologías de información y telecomunicaciones · 43000000",
  "Office equipment and supplies · 44000000": "Equipos y suministros de oficina · 44000000",
  "Food, beverages and tobacco · 50000000": "Alimentos, bebidas y tabaco · 50000000",
  "Production and machinery maintenance · 73000000": "Producción y mantenimiento de maquinaria · 73000000",
  "Industrial cleaning · 76000000": "Limpieza industrial · 76000000",
  "Transportation, storage and mail · 78000000": "Transporte, almacenaje y correo · 78000000",
  "Travel, catering, lodging and entertainment · 90000000": "Viajes, alimentación, alojamiento y entretenimiento · 90000000",
  "Other categories may fall outside this mode. Check the tender documents before deciding.": "Otros rubros pueden quedar fuera de este modo. Revisá el pliego antes de decidir.",
  "Download a sample CSV": "Descargar CSV de ejemplo",
  "· Your browser processes the file.": "· El archivo se procesa en tu navegador.",
  "Your browser processes the file.": "El archivo se procesa en tu navegador.",
  "Add tender details (optional)": "Agregar datos de la convocatoria (opcional)",
  "Upload a CSV with a": "Cargá un CSV con una columna",
  ", or an OCDS JSON file from DNCP. Each item is reviewed separately.": ", o un archivo JSON OCDS de la DNCP. Cada ítem se revisa por separado.",
  "DNCP tender data ↗": "Datos de convocatorias de la DNCP ↗",
  "Results from large files appear in pages.": "Los resultados de archivos grandes se muestran por páginas.",
  "Upload an OCDS JSON or CSV file with the tender category and catalog codes for its items. The check runs in your browser using fixed rules.": "Subí un JSON OCDS o un CSV con la categoría del llamado y los códigos de catálogo de los ítems. El control usa reglas fijas en tu navegador.",
  "An independent tool for reviewing public procurement in Paraguay. Explore categories by title or by item and check the consistency of assigned codes.": "Es una herramienta independiente para revisar compras públicas de Paraguay. Podés explorar categorías por título o por ítems y verificar la coherencia de códigos ya asignados.",
  "The title model learned from 8,734 tenders published in 2025 on the website of Paraguay’s National Directorate of Public Procurement (DNCP). It suggests up to three of its nine categories and may flag a title for manual review.": "El modelo de títulos aprendió de 8.734 licitaciones de 2025 del portal de la Dirección Nacional de Contrataciones Públicas (DNCP). Sugiere hasta tres de las nueve categorías que reconoce y puede pedir revisión manual.",
  "Enter a Spanish title or upload a CSV with up to 100 titles. This mode recognizes nine categories.": "Ingresá un título en español o cargá un CSV de hasta 100 títulos. Este modo reconoce nueve categorías.",
  "Paste descriptions or upload a file. For each item, you can review up to three suggestions from 56 categories.": "Pegá descripciones o cargá un archivo. Para cada ítem, podés revisar hasta tres sugerencias entre 56 categorías.",
  "Check consistency between a tender code and the assigned item codes.": "Revisá la coherencia entre el código del llamado y los códigos de ítems ya asignados.",
  "The title model recognizes nine categories. The item model covers 56 segments. Either model can make mistakes and flag cases for review. The code check uses fixed rules.": "El modelo de títulos reconoce nueve categorías. El de ítems explora 56 segmentos. Ambos pueden equivocarse y señalar casos para revisión manual. El control de códigos usa reglas fijas.",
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
  "This title may fall outside the 9 categories we review.": "Este título podría quedar fuera de las 9 categorías que revisamos.",
  "Check the tender documents before choosing a category.": "Revisá el pliego antes de elegir una categoría.",
  "Show closest categories (they may not apply)": "Ver las categorías más cercanas (pueden no aplicar)",
  "Review items if you have their descriptions": "Revisar por ítems si tenés las descripciones",
  "We added this title to the optional tender details. Paste the item descriptions below.": "Agregamos este título a los datos opcionales de la convocatoria. Pegá las descripciones de los ítems abajo.",
  "The form already has item or tender details. Check them before reviewing a different tender.": "El formulario ya tiene una lista de ítems o datos de una convocatoria. Revisalos antes de trabajar con otro llamado.",
  "Copy code and category": "Copiar código y categoría",
  "Code and category copied.": "Código y categoría copiados.",
  "Could not copy. You can select and copy the category name and code.": "No pudimos copiar la categoría. Podés seleccionar y copiar el nombre y el código.",
  "DNCP code": "Código DNCP",
  "Categories to review": "Categorías para revisar",
  "Paste the title or try the example to see possible categories.": "Pegá el título o probá el ejemplo para ver posibles categorías.",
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
  "titles in the nine categories had their archived category among the top three. This measure includes only cases within scope.": "títulos de las nueve categorías tuvieron su categoría archivada entre las tres primeras. Esta medida solo incluye casos dentro del alcance.",
  "Items / OCDS": "Ítems / OCDS",
  "56 segments": "56 segmentos",
  "OCDS Audit": "Auditoría OCDS",
  "rules": "reglas",
  "PASTE ITEMS": "PEGAR ÍTEMS",
  "Item descriptions (one per line)": "Descripciones de ítems (una por línea)",
  "Each non-empty line is evaluated separately. Duplicates and original line numbers are preserved.": "Cada línea no vacía se evalúa por separado. Se conservan duplicados y el número de línea original.",
  "e.g. Regular diesel\nSuper gasoline\n15W40 lubricant": "Ej. Gasoil común\nNafta súper\nLubricante 15W40",
  "Optional tender context": "Contexto opcional de la convocatoria",
  "The contextual model runs only when the title and complete buyer and procuring entity details are provided. With partial context, the description-only model is used and the applied route is shown.": "El modelo contextual se activa solo con título y los datos completos de comprador y entidad convocante. Con contexto parcial se usa el modelo por descripción y se indica la ruta aplicada.",
  "Tender title (optional)": "Título de la convocatoria (opcional)",
  "e.g. Purchase of fuels and lubricants": "Ej. Adquisición de combustibles y lubricantes",
  "Search known buyer (optional)": "Buscar comprador conocido (opcional)",
  "Type to filter 2025 entities": "Escribí para filtrar entidades de 2025",
  "Buyer ID": "ID de comprador",
  "e.g. DNCP-SICP-CODE-21": "Ej. DNCP-SICP-CODE-21",
  "Buyer name": "Nombre de comprador",
  "e.g. Corte Suprema de Justicia (CSJ)": "Ej. Corte Suprema de Justicia (CSJ)",
  "Use the same buyer as procuring entity (UOC)": "Usar el mismo comprador como entidad convocante (UOC)",
  "Search known procuring entity (optional)": "Buscar entidad convocante conocida (opcional)",
  "Type to filter 2025 UOCs": "Escribí para filtrar UOC de 2025",
  "Procuring entity ID": "ID de entidad convocante",
  "Procuring entity name": "Nombre de entidad convocante",
  "Run mixed-basket review cue when a title and at least two items are present": "Calcular alerta de canasta mixta cuando haya título y al menos dos ítems",
  "Review items": "Revisar ítems",
  "Cancel processing": "Cancelar proceso",
  "Try an example basket:": "Probá una canasta de ejemplo:",
  "Homogeneous basket (fuel)": "Canasta homogénea (combustible)",
  "Mixed basket (IT and power)": "Canasta mixta (TI y energía)",
  "UPLOAD LOCAL FILE": "CARGAR ARCHIVO LOCAL",
  "Item CSV or OCDS JSON": "CSV de ítems o JSON OCDS",
  "Upload a UTF-8 CSV with a": "Cargá un CSV UTF-8 con una columna",
  "(or": "(o",
  ") column and optional tender columns, or an OCDS JSON file (release, release package, or record package with": ") y columnas opcionales de licitación, o un archivo JSON OCDS (release, release package o record package con",
  "). Catalog codes never enter the ML model.": "). Los códigos del catálogo nunca ingresan al modelo de IA.",
  "Choose item CSV or OCDS JSON": "Elegir CSV de ítems o JSON OCDS",
  "Treat a CSV without a tender ID column as a single basket": "Tratar un CSV sin columna de licitación como una sola canasta",
  "Large files run in a local Web Worker with paginated results.": "Si cargás un archivo grande, el procesamiento corre en un Worker local con resultados paginados.",
  "Load or paste items to suggest UNSPSC segments. Item models download only when you use this tab.": "Cargá o pegá ítems para sugerir segmentos UNSPSC. Los modelos de ítems se descargan solo al usar esta pestaña.",
  "REVIEW ITEM SEGMENTS": "REVISAR SEGMENTOS POR ÍTEM",
  "Download item review": "Descargar revisión de ítems",
  "Filter reviewed items": "Filtrar ítems revisados",
  "Basket": "Canasta",
  "All baskets": "Todas las canastas",
  "Status": "Estado",
  "All": "Todos",
  "Unusable input": "Sin señal utilizable",
  "Suggested segment": "Segmento sugerido",
  "All segments": "Todos los segmentos",
  "Search text": "Buscar texto",
  "Filter by description or ID": "Filtrar por descripción o ID",
  "Per page": "Por página",
  "Reviewed items table": "Tabla de ítems revisados",
  "DNCP segment suggestions by item": "Sugerencias de segmentos DNCP por ítem",
  "Item": "Ítem",
  "Segment alternatives": "Alternativas de segmento",
  "← Previous": "← Anterior",
  "Next →": "Siguiente →",
  "AUDIT CODED FILE": "AUDITAR ARCHIVO CODIFICADO",
  "Check consistency between header and coded items": "Verificá coherencia entre encabezado e ítems codificados",
  "Upload an OCDS JSON or coded CSV containing the tender header code and item catalog codes (": "Subí un archivo JSON OCDS o un CSV codificado con el código de encabezado y los códigos de catálogo de los ítems (",
  "). This audit applies local deterministic rules, downloads no ML models, and does not modify your file.": "). Esta auditoría aplica reglas determinísticas locales, no descarga modelos de aprendizaje automático y no modifica tu archivo.",
  "Choose OCDS JSON or coded CSV": "Elegir JSON OCDS o CSV codificado",
  "Try OCDS sample": "Probar ejemplo OCDS",
  "Cancel audit": "Cancelar auditoría",
  "Audit flags identify cases for human review; they do not automatically replace the tender header category.": "Las banderas de auditoría identifican casos para revisión humana; no reemplazan automáticamente la categoría del encabezado.",
  "AUDIT RESULTS": "RESULTADOS DE AUDITORÍA",
  "Download audit report": "Descargar reporte de auditoría",
  "Coded file audit table": "Tabla de auditoría de archivos codificados",
  "Deterministic coded file audit results": "Resultados determinísticos de auditoría de archivos codificados",
  "Tender": "Convocatoria",
  "Header vs. items": "Encabezado vs. ítems",
  "Flags and review note": "Banderas y nota de revisión",
  "Parsing input…": "Analizando entrada…",
  "Loading item models…": "Cargando modelos de ítems…",
  "Scoring line items…": "Evaluando ítems…",
  "Running coded-file audit…": "Ejecutando auditoría de archivo codificado…",
  "Processing…": "Procesando…",
  "Analyzing pasted line items locally…": "Analizando ítems pegados localmente…",
  "Reading and reviewing file locally…": "Leyendo y revisando archivo localmente…",
  "Running local coded-file audit…": "Ejecutando auditoría local del archivo codificado…",
  "Selection required before reviewing the file.": "Se requiere elegir una opción antes de revisar el archivo.",
  "Selection required before auditing the file.": "Se requiere elegir una opción antes de auditar el archivo.",
  "Choose which OCDS release to load": "Elegí qué entrega OCDS cargar",
  "This file contains multiple release versions sharing the same OCID. Select one specific release; versions are never merged silently.": "Este archivo contiene varias versiones de entregas con el mismo OCID. Elegí una entrega específica; nunca se combinan versiones silenciosamente.",
  "This file contains multiple OCDS releases. Select one release or load each distinct release as a separate basket.": "Este archivo contiene varias entregas OCDS. Elegí una entrega o cargá cada entrega distinta como una canasta separada.",
  "Conflicting tender metadata in CSV": "Metadatos de licitación contradictorios en el CSV",
  "Rows sharing the same tender ID have different metadata values. Choose how to proceed before running the review.": "Filas con el mismo identificador de licitación tienen distintos metadatos. Elegí cómo continuar antes de ejecutar la revisión.",
  "Keep first tender metadata per group": "Conservar los primeros metadatos de licitación por grupo",
  "Review each CSV row independently": "Revisar cada fila del CSV por separado",
  "Dismiss": "Cerrar",
  "Background worker restarted": "El proceso local en segundo plano se reinició",
  "Your recorded decisions and visible page are still on screen, but the worker’s stored rows for pagination and full export were cleared. Reload the previous input to restore pagination and full CSV export while keeping your decisions.": "Tus decisiones registradas y la página visible siguen en pantalla, pero las filas en memoria del proceso local para paginación y exportación completa se perdieron. Recargá la entrada anterior para recuperar la paginación y la exportación completa conservando tus decisiones.",
  "Reload previous input and keep decisions": "Recargar entrada anterior y conservar decisiones",
  "Processing cancelled.": "Procesamiento cancelado.",
  "Audit cancelled.": "Auditoría cancelada.",
  "Context model": "Modelo contextual",
  "Description model": "Modelo por descripción",
  "Description model (partial context)": "Modelo por descripción (contexto parcial)",
  "Complete tender context": "Contexto completo de convocatoria",
  "Partial context → description model used": "Contexto parcial → modelo por descripción",
  "No tender context": "Sin contexto de convocatoria",
  "Mixed-basket review cue": "Alerta de posible canasta mixta",
  "Line-item descriptions point to more than one UNSPSC segment. Review individual lines before choosing a single tender header category; this cue does not override the header automatically.": "Las descripciones de ítems apuntan a más de un segmento UNSPSC. Revisá las líneas individuales antes de definir una sola categoría de encabezado; esta alerta no reemplaza el encabezado automáticamente.",
  "Segments driving this cue (description-only model):": "Segmentos que activaron esta alerta (modelo por descripción):",
  "Show all items": "Mostrar todos los ítems",
  "Small-basket note (2–5 items): recall of the mixed-basket cue is lower on very small baskets; inspect items directly.": "Nota para canastas pequeñas (2–5 ítems): la sensibilidad de la alerta es menor en canastas muy pequeñas; inspeccioná los ítems directamente.",
  "No mixed-basket cue triggered. Small-basket note (2–5 items): recall is lower on very small baskets; inspect items directly.": "No se activó la alerta de canasta mixta. Nota para canastas pequeñas (2–5 ítems): la sensibilidad es menor en canastas muy pequeñas; inspeccioná los ítems directamente.",
  "Mixed-basket cue was turned off for this run.": "La alerta de canasta mixta fue desactivada para esta ejecución.",
  "Mixed-basket cue requires a tender title and at least two usable line items.": "La alerta de canasta mixta requiere un título de convocatoria y al menos dos ítems utilizables.",
  "No line items match the current filters.": "Ningún ítem coincide con los filtros actuales.",
  "(Empty description)": "(Descripción vacía)",
  "Not enough recognizable text for segment suggestions.": "No hay suficiente texto reconocible para sugerir segmentos.",
  "Top alternative": "Primera alternativa",
  "Other segment or note (optional)": "Otro segmento o nota (opcional)",
  "Reviewer note (optional)": "Nota de revisión (opcional)",
  "Audited tenders": "Convocatorias auditadas",
  "Confirmed mixed baskets": "Canastas mixtas confirmadas",
  "Homogeneous disagreement": "Desacuerdo homogéneo",
  "Mixed header outside modes": "Encabezado fuera de las modas",
  "Header absent from items": "Encabezado ausente en ítems",
  "Tenders with missing quantity": "Convocatorias sin cantidad",
  "Value winners differ from count": "Ganadores por valor difieren",
  "Audit unavailable: missing required catalog or header codes.": "Auditoría no disponible: faltan códigos de catálogo o encabezado.",
  "Archive header": "Encabezado archivado",
  "Archive position": "Posición del encabezado",
  "Item-count mode(s)": "Moda(s) por cantidad de ítems",
  "Item segments": "Segmentos de ítems",
  "Value check": "Verificación por valor",
  "Not specified": "No especificado",
  "Ineligible": "No elegible",
  "differs from item-count mode": "difiere de la moda por cantidad",
  "matches item-count mode": "coincide con la moda por cantidad",
  "Mixed basket (confirmed)": "Canasta mixta (confirmada)",
  "Incomplete item classification": "Clasificación de ítems incompleta",
  "Missing item quantity": "Cantidad faltante en ítems",
  "Value winners differ": "Ganadores por valor difieren",
  "Positive-qty value differs": "Valor con cantidad positiva difiere",
  "No discrepancy flag": "Sin bandera de discrepancia",
  "Strict majority of items": "Mayoría estricta de ítems",
  "Unique plurality of items": "Pluralidad única de ítems",
  "Tied plurality of items": "Pluralidad empatada de ítems",
  "Below top item-count mode": "Por debajo de la moda de ítems",
  "Absent from item segments": "Ausente entre los segmentos de ítems",
  "Legacy or non-standard archive code": "Código archivado heredado o no estándar",
  "Missing or unmapped archive header code": "Código de encabezado faltante o no mapeado",
  "Incomplete item classifications or no items": "Clasificación de ítems incompleta o sin ítems",
  "no items": "sin ítems",
  "unclassified items present": "hay ítems sin clasificar",
  "missing item quantity": "falta cantidad en ítems",
  "invalid or unverified quantity": "cantidad inválida o sin precisión exacta",
  "missing unit price": "falta precio unitario",
  "invalid or unverified unit price": "precio unitario inválido o sin precisión exacta",
  "missing currency": "falta moneda",
  "mixed currencies": "monedas mezcladas",
  "The local worker encountered an error.": "El proceso local en segundo plano encontró un error.",
  "Could not read the file.": "No se pudo leer el archivo.",
  "Could not review the input.": "No se pudo revisar la entrada.",
  "Could not audit the file.": "No se pudo auditar el archivo.",
  "Could not export the review.": "No se pudo exportar la revisión.",
  "Unsupported input payload.": "Tipo de entrada no admitido.",
  "Expected a CSV or OCDS JSON file.": "Se esperaba un archivo CSV o JSON OCDS.",
  "Unsupported review mode.": "Modo de revisión no admitido.",
  "The previous background review is no longer available.": "La revisión anterior en segundo plano ya no está disponible.",
  "The file exceeds the maximum supported size.": "El archivo supera el tamaño máximo admitido (25 MiB).",
  "Enter at least one line item description.": "Ingresá al menos una descripción de ítem.",
  "The input exceeds the maximum supported number of line items.": "La entrada supera el límite máximo admitido de ítems.",
  "The file exceeds the maximum supported number of line items.": "El archivo supera el límite máximo admitido de ítems.",
  "Include one column named description, descripcion, descripción, or item.": "Incluí una columna llamada description, descripcion, descripción o item.",
  "Include coded audit columns (archive_code or archive_detail, and classification_id).": "Incluí columnas de auditoría codificada (archive_code o archive_detail, y classification_id).",
  "The file is not valid JSON.": "El archivo no es un JSON válido.",
  "Unsupported OCDS JSON structure.": "Estructura JSON OCDS no admitida.",
  "Expected an OCDS release, release package, or record package with compiledRelease.": "Se esperaba un release OCDS, un release package o un record package con compiledRelease.",
  "No usable OCDS release or compiledRelease was found in the file.": "No se encontró ningún release o compiledRelease utilizable en el archivo.",
  "Multiple release versions share the same OCID; select one specific release.": "Varias versiones de entrega comparten el mismo OCID; elegí una entrega específica.",
  "The selected OCDS release index is invalid.": "El índice de entrega OCDS seleccionado no es válido.",
  "Unsupported numeric identifier precision in this browser; convert large numeric IDs to JSON strings.": "Este navegador no conserva la precisión exacta de identificadores numéricos grandes; convertí los ID numéricos grandes a texto en el JSON.",
  "Loading local review module…": "Cargando módulo local de revisión…",
  "Could not load the local review module. Check your connection and retry.": "No se pudo cargar el módulo local de revisión. Comprobá tu conexión y volvé a intentarlo.",
  "Retry loading module": "Reintentar carga del módulo"
};
let language = (() => { try { return localStorage.getItem('compras-py-language') === 'en' ? 'en' : 'es'; } catch { return 'es'; } })();
const t = text => language === 'es' ? (translations[text] ?? text) : text;
const categoryLabel = category => language === 'es' ? (category.label_es ?? category.label) : category.label;
let lastResult = null;
let lastTitle = null;
const singleIdleHint = ['Categories to review', 'Paste the title or try the example to see possible categories.'];
let singleHint = singleIdleHint;
const englishStrings = new Map(Object.entries(translations).map(([english, spanish]) => [spanish, english]));
const englishFor = text => englishStrings.get(text) ?? text;
const staticText = [];
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
while (walker.nextNode()) {
  const node = walker.currentNode;
  if (!node.parentElement.closest('script, #single-result, #model-status, #batch-message, #batch-progress, #batch-body, #input-mode-note, #items-message, #items-progress, #items-progress-wrap, #items-selection-box, #items-baskets-summary, #items-basket-filter, #items-filter-segment, #items-body, #items-page-info, #audit-message, #audit-selection-box, #audit-summary-text, #audit-cards, #audit-body, #audit-page-info')) {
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
  document.querySelector('meta[property="og:description"]').content = t('Review Paraguayan public tenders by title, by item, or by checking catalog codes.');
  document.querySelector('#language-es').setAttribute('aria-pressed', String(language === 'es'));
  document.querySelector('#language-en').setAttribute('aria-pressed', String(language === 'en'));
}

const $ = (selector) => document.querySelector(selector);
const titleInput = $('#title-input');
const inputModeNote = $('#input-mode-note');
const resultBox = $('#single-result');
const status = $('#model-status');
const analyzeButton = $('#analyze');
const retryButton = $('#retry-model');
const announcement = $('#single-announcement');
let model;
let modelState;
let queuedFile;
let batch = [];
let exampleEnglish = '';
let pendingExample;
let tenderNotices;
let noticesLoaded;
let itemUi = null;
let itemUiPromise = null;
let itemUiLoadState = 'idle'; // 'idle' | 'loading' | 'ready' | 'failed'
let lastItemUiTab = 'tab-items';
let pendingEarlyAction = null;

function renderItemUiLoaderState() {
  if (itemUi || itemUiLoadState === 'idle' || itemUiLoadState === 'ready') return;
  for (const [msgSel, boxSel] of [['#items-message', '#items-selection-box'], ['#audit-message', '#audit-selection-box']]) {
    const msgEl = $(msgSel);
    const boxEl = $(boxSel);
    if (itemUiLoadState === 'loading') {
      if (msgEl) {
        msgEl.textContent = t('Loading local review module…');
        msgEl.classList.remove('error');
      }
      if (boxEl) {
        boxEl.hidden = true;
        replaceContents(boxEl);
      }
    } else if (itemUiLoadState === 'failed') {
      if (msgEl) {
        msgEl.textContent = t('Could not load the local review module. Check your connection and retry.');
        msgEl.classList.add('error');
      }
      if (boxEl) {
        boxEl.hidden = false;
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'button secondary';
        retryBtn.dataset.retryItemUi = 'true';
        retryBtn.textContent = t('Retry loading module');
        retryBtn.addEventListener('click', () => { activateItemUi(lastItemUiTab); });
        replaceContents(boxEl, retryBtn);
      }
    }
  }
}

function ensureItemUiLoaded(tabId) {
  if (tabId) lastItemUiTab = tabId;
  if (itemUi) {
    return Promise.resolve(itemUi);
  }
  if (!itemUiPromise) {
    itemUiLoadState = 'loading';
    renderItemUiLoaderState();
    itemUiPromise = import('./item-ui.mjs')
      .then(({ createItemUi }) => {
        itemUiLoadState = 'ready';
        itemUi = createItemUi({ getLanguage: () => language, t });
        for (const boxSel of ['#items-selection-box', '#audit-selection-box']) {
          const boxEl = $(boxSel);
          if (boxEl?.querySelector('[data-retry-item-ui]')) {
            boxEl.hidden = true;
            replaceContents(boxEl);
          }
        }
        itemUi.onActivate(lastItemUiTab);
        const queued = pendingEarlyAction;
        pendingEarlyAction = null;
        if (queued) queued(itemUi);
        return itemUi;
      })
      .catch(() => {
        itemUiPromise = null;
        itemUiLoadState = 'failed';
        renderItemUiLoaderState();
        return null;
      });
  }
  return itemUiPromise;
}

function activateItemUi(tabId) {
  lastItemUiTab = tabId;
  if (itemUi) {
    itemUi.onActivate(tabId);
    return;
  }
  ensureItemUiLoaded(tabId);
}

// Queue and replay immediate user actions during the brief dynamic-import window when opening Items/Audit tabs.
for (const [selector, panel, tabId] of [['#items-file', 'items', 'tab-items'], ['#audit-file', 'audit', 'tab-audit']]) {
  $(selector)?.addEventListener('change', (event) => {
    if (itemUi) return;
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    pendingEarlyAction = (ui) => ui.handleEarlyFile(panel, file);
    ensureItemUiLoaded(tabId);
  });
}
$('#items-analyze')?.addEventListener('click', () => {
  if (itemUi) return;
  pendingEarlyAction = (ui) => ui.triggerAnalyze();
  ensureItemUiLoaded('tab-items');
});
$('#audit-sample-btn')?.addEventListener('click', () => {
  if (itemUi) return;
  pendingEarlyAction = (ui) => ui.triggerAuditSample();
  ensureItemUiLoaded('tab-audit');
});
document.querySelectorAll('[data-item-example]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (itemUi) return;
    const key = btn.dataset.itemExample;
    pendingEarlyAction = (ui) => ui.triggerItemExample(key);
    ensureItemUiLoaded('tab-items');
  });
});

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
    replaceContents(source, caption, link);
  };

  if (tenderNotices) update();
  else {
    source.textContent = t('Loading DNCP tenders…');
    if (!noticesLoaded) {
      noticesLoaded = loadTenderNotices().catch(() => new Map()).then(index => { tenderNotices = index; });
    }
    noticesLoaded.then(() => { if (source.isConnected) update(); });
  }
  return source;
}
function updateCount() { const number = new Intl.NumberFormat(language === 'es' ? 'es-PY' : 'en-US'); $('#char-count').textContent = `${number.format(titleInput.value.length)} / ${number.format(2000)}`; }
function describe(result) {
  if (result.reason === 'empty') return 'Enter a title to continue.';
  if (result.reason === 'unknown_text') return 'There is not enough recognizable information to suggest categories. Review the tender documents.';
  if (result.reason === 'other') return 'Check the tender documents before choosing a category.';
  if (result.reason === 'low_score') return 'The signal is weak. Compare the alternatives with the tender documents.';
  return 'Compare the alternatives with the tender documents before deciding.';
}
function updateSingleDecision() {
  const selected = resultBox.querySelector('input[name="decision"]:checked');
  const isOther = selected?.value === 'other';
  $('#single-other').hidden = !isOther;
  $('#single-copy').hidden = !selected || isOther;
  $('#single-decision-status').textContent = t(selected
    ? (isOther ? 'You can specify another category or leave this case for manual review.' : 'Selection recorded on this screen. Review the documents before using it.')
    : 'You have not selected an option yet.');
}
function categoryText(category) {
  const text = element('span');
  text.append(element('strong', categoryLabel(category), 'category-name'),
    element('small', `${t('DNCP code')} ${category.code}`, 'category-code'));
  return text;
}
function collapseAlternatives(options, open = false) {
  const disclosure = element('details', undefined, 'uncertain-options');
  disclosure.open = open;
  disclosure.append(element('summary', 'Show closest categories (they may not apply)'), options);
  return disclosure;
}
function handoffToItems() {
  $('#tab-items').click();
  const contextTitle = $('#items-context-title');
  const itemsInput = $('#items-textarea');
  const contextFields = [...document.querySelectorAll('#items-context-fieldset input[type="text"]')];
  const existingDraft = [itemsInput, ...contextFields].some(input => input.value.trim());
  let note = $('#items-handoff-note');
  if (!note) {
    note = element('p', undefined, 'field-hint');
    note.id = 'items-handoff-note';
    itemsInput.before(note);
    const description = itemsInput.getAttribute('aria-describedby');
    itemsInput.setAttribute('aria-describedby', [description, note.id].filter(Boolean).join(' '));
  }
  if (!existingDraft) contextTitle.value = lastTitle;
  note.dataset.message = existingDraft
    ? 'The form already has item or tender details. Check them before reviewing a different tender.'
    : 'We added this title to the optional tender details. Paste the item descriptions below.';
  note.textContent = t(note.dataset.message);
  itemsInput.focus();
}
async function copySelectedCategory() {
  const button = $('#single-copy');
  const selected = resultBox.querySelector('input[name="decision"]:checked');
  const category = lastResult?.alternatives.find(item => item.code === selected?.value);
  if (!category) return;
  let message;
  try {
    await navigator.clipboard.writeText(`${categoryLabel(category)} · ${category.code}`);
    message = 'Code and category copied.';
  } catch {
    message = 'Could not copy. You can select and copy the category name and code.';
  }
  if (button.isConnected && selected.checked) $('#single-decision-status').textContent = t(message);
}
function renderSingle(result, { expanded = false } = {}) {
  lastResult = result;
  const outsideScope = result.reason === 'other';
  resultBox.className = 'result-content';
  replaceContents(resultBox);
  const heading = element('div', undefined, 'result-heading');
  const headingText = element('div');
  const title = element('h3', outsideScope ? 'This title may fall outside the 9 categories we review.' : 'Options to review');
  title.tabIndex = -1;
  headingText.append(title, element('p', describe(result)));
  heading.append(headingText, element('span', result.status === 'review' ? 'Manual review' : 'Suggestion', `review-badge${result.status === 'review' ? ' caution' : ''}`));
  resultBox.append(heading);
  if (outsideScope) {
    const handoff = element('button', 'Review items if you have their descriptions', 'button secondary item-handoff');
    handoff.type = 'button';
    handoff.addEventListener('click', handoffToItems);
    resultBox.append(handoff);
  }

  const options = element('div', undefined, 'options');
  const terms = noticeTerms(lastTitle);
  for (const category of result.alternatives) {
    const option = element('div', undefined, 'option');
    option.dataset.categoryCode = category.code;
    const label = element('label', undefined, 'option-choice');
    const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'decision'; radio.value = category.code;
    label.append(radio, categoryText(category));
    option.append(label, tenderSource(category.code, terms));
    options.append(option);
  }
  if (result.alternatives.length) resultBox.append(outsideScope ? collapseAlternatives(options, expanded) : options);

  const other = element('label', undefined, 'option option-choice');
  const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'decision'; radio.value = 'other';
  other.append(radio, element('strong', 'None of these / manual review', 'category-name'));
  resultBox.append(other);
  const detail = element('div', undefined, 'decision-detail'); detail.id = 'single-other'; detail.hidden = true;
  const detailLabel = element('label', 'Other category or note (optional)'); detailLabel.htmlFor = 'single-other-text';
  const detailInput = document.createElement('input'); detailInput.id = 'single-other-text'; detailInput.className = 'other-input'; detailInput.maxLength = 500; detailInput.placeholder = t('e.g. category to confirm');
  detail.append(detailLabel, detailInput); resultBox.append(detail);
  const decisionStatus = element('p', 'You have not selected an option yet.', 'decision-status'); decisionStatus.id = 'single-decision-status'; resultBox.append(decisionStatus);
  decisionStatus.setAttribute('role', 'status');
  const copy = element('button', 'Copy code and category', 'button secondary single-copy');
  copy.type = 'button';
  copy.id = 'single-copy';
  copy.hidden = true;
  copy.addEventListener('click', copySelectedCategory);
  resultBox.append(copy);
}
resultBox.addEventListener('change', event => {
  if (event.target.matches('input[name="decision"]')) updateSingleDecision();
});
function singleMessage(heading, message) {
  singleHint = [heading, message];
  lastResult = null;
  resultBox.className = 'empty-state';
  replaceContents(resultBox, element('h3', heading), element('p', message));
}
function runSingle(reveal = false) {
  const title = titleInput.value.trim();
  if (!title) {
    singleMessage('Enter a title', 'Type or paste a Spanish title to find categories.');
    announcement.textContent = t('Enter a title to continue.');
    titleInput.focus();
    return;
  }
  try {
    if (!lastResult || lastTitle !== title) {
      lastTitle = title;
      renderSingle(suggest(model, title));
    }
    if (reveal) {
      const heading = resultBox.querySelector('h3');
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      const count = lastResult.alternatives.length;
      announcement.textContent = lastResult.reason === 'other' ? t('This title may fall outside the 9 categories we review.')
        : count === 0 ? t('No categories suggested. Review the title manually.')
        : language === 'es' ? `Tenés ${count} categorías para revisar.` : `${count} categories to review.`;
    }
  } catch {
    singleMessage('Could not analyze the title', 'Try again or review the tender manually.');
    announcement.textContent = t('Could not analyze the title');
  }
}
const tabs = [...document.querySelectorAll('.tabs [role="tab"]')];
const singleMode = $('#title-mode-single');
const batchMode = $('#title-mode-batch');
function showTitleMode(useBatch) {
  singleMode.setAttribute('aria-pressed', String(!useBatch));
  batchMode.setAttribute('aria-pressed', String(useBatch));
  $('#title-single-fields').hidden = useBatch;
  $('#panel-batch').hidden = !useBatch;
  if (useBatch) renderBatchIfNeeded();
}
singleMode.addEventListener('click', () => showTitleMode(false));
batchMode.addEventListener('click', () => showTitleMode(true));
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    for (const candidate of tabs) {
      const active = candidate === tab;
      candidate.setAttribute('aria-selected', String(active)); candidate.tabIndex = active ? 0 : -1;
      document.getElementById(candidate.getAttribute('aria-controls')).hidden = !active;
    }
    if (tab.id === 'tab-single') renderBatchIfNeeded();
    else activateItemUi(tab.id);
  });
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] : tabs[(tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    target.click(); target.focus();
  });
}
function updateExampleNote() {
  const showTranslation = Boolean(exampleEnglish && language === 'en');
  inputModeNote.hidden = !showTranslation;
  inputModeNote.textContent = showTranslation ? `English translation: ${exampleEnglish}` : '';
}
titleInput.lang = 'es';
translateStatic();
updateCount();
updateExampleNote();
singleMessage(...singleIdleHint);
$('#batch-message').textContent = t('Up to 100 rows · comma-separated columns · quoted fields supported');
titleInput.addEventListener('input', () => {
  exampleEnglish = '';
  pendingExample = undefined;
  updateExampleNote();
  updateCount();
  if (lastResult) {
    singleMessage('The title changed', 'Find categories again to review this text.');
    announcement.textContent = t('Find categories again to review this text.');
  } else if (singleHint[0] === 'Enter a title' && titleInput.value.trim()) {
    singleMessage(...singleIdleHint);
    announcement.textContent = '';
  }
});
analyzeButton.addEventListener('click', () => runSingle(true));
document.querySelectorAll('[data-example]').forEach(button => button.addEventListener('click', event => {
  event.preventDefault();
  if ($('#panel-single').hidden) $('#tab-single').click();
  showTitleMode(false);
  titleInput.value = button.dataset.example;
  exampleEnglish = button.dataset.english;
  updateExampleNote();
  updateCount();
  if (model) runSingle(true);
  else {
    pendingExample = button;
    if (button.tagName === 'A') titleInput.focus();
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
    const { status, reason } = row.result;
    const outsideScope = reason === 'other';
    const summary = element('span', status === 'review' ? 'Manual review' : 'Suggestion available', 'row-warning');
    alternatives.append(summary);
    if (outsideScope) alternatives.append(element('p', 'This title may fall outside the 9 categories we review.'));
    const options = element('div');
    const terms = noticeTerms(row.title);
    for (const category of row.result.alternatives) {
      const alternative = element('div', undefined, 'batch-alternative');
      alternative.dataset.categoryCode = category.code;
      alternative.append(categoryText(category), tenderSource(category.code, terms));
      options.append(alternative);
    }
    if (options.childElementCount) alternatives.append(outsideScope ? collapseAlternatives(options) : options);
    else alternatives.append(element('div', 'No alternatives'));
  } else alternatives.append(element('div', 'No alternatives'));
  const decision = batchCell('Review decision');
  const select = document.createElement('select');
  select.setAttribute('aria-label', language === 'es' ? `Decisión para la fila ${row.sourceRow}` : `Decision for row ${row.sourceRow}`);
  select.append(makeOption('', 'Pending'));
  row.result?.alternatives.forEach(category => select.append(makeOption(category.code, `${categoryLabel(category)} · ${category.code}`)));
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
  if (!batchNeedsRender || panel.closest('[hidden]') || !batch.length) return;
  const version = renderVersion;
  batchNeedsRender = false;
  const body = $('#batch-body');
  replaceContents(body);
  $('#batch-results').hidden = false;
  progress();
  await forEachInSlices(batch,
    () => version === renderVersion,
    row => body.append(batchRow(row)), { paintRows: true });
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
  return `"${text.replace(/"/g, '""')}"`;
}
$('#export-csv').addEventListener('click', () => {
  const rows = [['title','model_status','alternative_codes','decision','category_code','category_or_note','model_version','source_row','source_id']];
  for (const row of batch) {
    const category = row.result?.alternatives.find(item => item.code === row.decision);
    rows.push([row.title, row.error ? 'invalid_input' : row.result?.status, row.result?.alternatives.map(item => item.code).join(' | ') ?? '', !row.decision ? 'pending' : row.decision === 'other' ? 'none_manual_review' : 'category_selected', category?.code ?? '', row.decision === 'other' ? row.note : category ? categoryLabel(category) : '', row.result?.model_version ?? model.version, row.sourceRow, row.sourceId]);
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
  replaceContents(status, element('span', undefined, 'status-dot'), document.createTextNode(t(label)));
  retryButton.hidden = modelState !== 'failed';
  retryButton.textContent = t('Retry loading the model');
  analyzeButton.disabled = modelState !== 'ready';
}

async function startModel() {
  if (modelState === 'loading' || modelState === 'ready') return;
  if (modelState === 'failed') {
    singleMessage(...singleIdleHint);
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
  if (pendingExample) {
    runSingle(document.activeElement === pendingExample);
    pendingExample = undefined;
  }
  if (queuedFile) reviewQueuedFile();
}
retryButton.addEventListener('click', startModel);
startModel();

function switchLanguage(next) {
  if (language === next) return;
  const selected = resultBox.querySelector('input[name="decision"]:checked')?.value;
  const note = $('#single-other-text')?.value ?? '';
  const expanded = Boolean(resultBox.querySelector('.uncertain-options')?.open);
  language = next;
  try { localStorage.setItem('compras-py-language', language); } catch { /* Preference is optional. */ }
  translateStatic();
  announcement.textContent = '';
  updateExampleNote();
  const handoffNote = $('#items-handoff-note');
  if (handoffNote) handoffNote.textContent = t(handoffNote.dataset.message);
  updateCount();
  updateModelStatus();
  if (lastResult) {
    renderSingle(lastResult, { expanded });
    if (selected) { const input = [...resultBox.querySelectorAll('input[name="decision"]')].find(item => item.value === selected); if (input) input.checked = true; updateSingleDecision(); }
    if ($('#single-other-text')) $('#single-other-text').value = note;
  } else {
    singleMessage(...singleHint);
  }
  if (batch.length) invalidateBatch();
  showBatchMessage();
  if (itemUi) itemUi.onLanguageChange();
  else renderItemUiLoaderState();
}
