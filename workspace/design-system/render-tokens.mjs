// Keep the design variables in the stylesheet already loaded by every page.
export function renderDesignTokens(stylesheet, groups) {
  const start = '/* BEGIN generated design tokens */';
  const end = '/* END generated design tokens */';
  const first = stylesheet.indexOf(start);
  const last = stylesheet.indexOf(end);
  if (first === -1 || last < first || first !== stylesheet.lastIndexOf(start) || last !== stylesheet.lastIndexOf(end)) {
    throw new Error('Expected one generated design token block in styles.css.');
  }
  const rules = [];
  // Narrow desktop surfaces can share a group's values outside its media query.
  const generated = Object.values(groups).filter(group => group.generated);
  for (const group of generated.flatMap(group => group.alwaysSelector
    ? [group, {selector: group.alwaysSelector, values: group.values}] : [group])) {
    const indent = group.under ? '  ' : '';
    const declarations = Object.entries(group.values).map(([name, value]) => {
      if (!/^--[a-z][\w-]*$/.test(name) || typeof value !== 'string' || !value.trim() || /[;{}]/.test(value)) {
        throw new Error('Invalid design token ' + name);
      }
      return indent + '  ' + name + ': ' + value + ';';
    });
    const rule = [indent + group.selector + ' {', ...declarations, indent + '}'].join('\n');
    rules.push(group.under ? group.under + ' {\n' + rule + '\n}' : rule);
  }
  const newline = stylesheet.includes('\r\n') ? '\r\n' : '\n';
  const block = [start, ...rules, end].join('\n').replaceAll('\n', newline);
  return stylesheet.slice(0, first) + block + stylesheet.slice(last + end.length);
}
