export function replaceContents(element, ...nodes) {
  element.textContent = '';
  element.append(...nodes);
}
