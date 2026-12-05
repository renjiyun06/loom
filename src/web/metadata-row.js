export function metadataRow(container, ...fields) {
  container.classList.add("metadata-row");
  container.replaceChildren();
  for (const value of fields) {
    if (value == null || value === "") continue;
    const field = document.createElement("span");
    field.textContent = value;
    if (container.childElementCount) container.append(" ");
    container.append(field);
  }
  return container;
}
