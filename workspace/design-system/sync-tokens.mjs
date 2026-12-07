// Emit the shared variables and verify the component declarations that consume them.
import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {renderDesignTokens} from './render-tokens.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !['--check', '--write'].includes(args[0]))) {
  throw new Error('Use --check or --write.');
}
const file = new URL('./tokens.json', import.meta.url);
const manifest = JSON.parse(await readFile(file, 'utf8'));
const styles = {};
for (const path of new Set(Object.values(manifest.groups).map(group => group.source))) {
  styles[path] = await readFile(new URL('../../' + path, import.meta.url), 'utf8');
}
const source = manifest.groups.global.source;
const generated = renderDesignTokens(styles[source], manifest.groups);
const stylesheetChanged = generated !== styles[source];
if (stylesheetChanged && args[0] !== '--write') {
  throw new Error('Generated design tokens differ from tokens.json. Run --write.');
}
styles[source] = generated;
const require = createRequire(new URL('../../runtime/mermaid/package.json', import.meta.url));
const browser = await require('puppeteer-core').launch({executablePath: chromiumPath(), headless: true, pipe: true});
try {
  const page = await browser.newPage();
  const groups = await page.evaluate(({styles, groups}) => {
    const sheets = {};
    for (const [path, css] of Object.entries(styles)) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      sheets[path] = sheet;
    }
    const syntax = new CSSStyleSheet();
    for (const [name, group] of Object.entries(groups)) {
      // Let the same CSS parser normalize the query and the source, including selector lists.
      syntax.replaceSync(group.under ? group.under + ' {' + group.selector + ' {}}' : group.selector + ' {}');
      let rules = [...sheets[group.source].cssRules];
      let query = syntax.cssRules[0];
      if (group.under) {
        rules = rules.filter(rule => rule.constructor === query.constructor && rule.conditionText === query.conditionText)
          .flatMap(rule => [...rule.cssRules]);
        query = query.cssRules[0];
      }
      const declarations = rules.filter(rule => rule.selectorText === query.selectorText);
      if (!declarations.length) throw new Error(name + ': selector missing');
      const keys = group.allVariables
        ? [...new Set(declarations.flatMap(rule => [...rule.style].filter(key => key.startsWith('--'))))]
        : Object.keys(group.values);
      if (!keys.length) throw new Error(name + ': empty token group');
      const observed = Object.fromEntries(keys.map(key => {
        const value = declarations.map(rule => rule.style.getPropertyValue(key).trim()).filter(Boolean).at(-1);
        if (!value) throw new Error(name + ': declaration missing: ' + key);
        return [key, value];
      }));
      if (group.generated && JSON.stringify(observed) !== JSON.stringify(group.values)) {
        throw new Error(name + ': generated declarations differ from the token definitions.');
      }
      if (!group.generated) group.values = observed;
    }
    return groups;
  }, {styles, groups: manifest.groups});
  const change = JSON.stringify(groups) !== JSON.stringify(manifest.groups);
  if (change && args[0] !== '--write') throw new Error('Token drift. Review the CSS changes, then run --write.');
  if (stylesheetChanged) await writeFile(new URL('../../' + source, import.meta.url), generated);
  if (change) await writeFile(file, JSON.stringify({...manifest, groups}, null, 2) + '\n');
  const count = Object.values(groups).reduce((sum, group) => sum + Object.keys(group.values).length, 0);
  console.log(Object.keys(groups).length + ' rule groups, ' + count + ' values verified.');
} finally {
  await browser.close();
}
