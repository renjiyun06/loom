export function factList(...fields) {
  const list = document.createElement("dl");
  list.className = "fact-list";
  for (const [label, value] of fields) {
    if (value == null || value === "") continue;
    const term = document.createElement("dt"), description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    list.append(term, description);
  }
  return list;
}

export function stateLabel(label, state) {
  const node = document.createElement("span");
  node.className = "state-label";
  node.dataset.state = state;
  node.textContent = label;
  return node;
}
