import fs from 'node:fs';
const src = fs.readFileSync(process.env.COSMIC_SRC || new URL('../../cosmic/src/cosmic.js', import.meta.url), 'utf8').split('\n');
const names = ['row', 'col', 'solveLayout', 'drawTextWrap', 'createCosmic', 'createPromoter'];
const out = [];
for (const n of names) {
  const start = src.findIndex((l) => l.startsWith('export function ' + n + '('));
  if (start < 0) throw new Error('missing ' + n);
  let end = start; while (src[end] !== '}') end++;
  out.push(src.slice(start, end + 1).join('\n').replace(/^export function /, 'function '));
}
const body = out.join('\n\n');
if (body.includes('`') || body.includes('${')) throw new Error('backtick/template in vendored source');
const ts = '// Vendored verbatim from @acoyfellow/cosmic 0.1.0 (src/cosmic.js @ 24722a4, MIT, Jordan Coeyman):\n' +
  '// row(), col(), solveLayout(), drawTextWrap(), createCosmic(), createPromoter().\n' +
  '// Shipped to the browser as plain source text (never imported/bundled) so wrangler\'s esbuild\n' +
  '// keepNames/minify passes cannot rewrite it (no __name() injection in the browser).\n' +
  '// Regenerate: node scripts/vendor-cosmic.mjs (copies the six functions, strips `export`).\n' +
  'export const COSMIC_LIB_VERSION = "0.1.0";\n\n' +
  'export const COSMIC_LIB_FUNCTIONS = ' + JSON.stringify(names) + ' as const;\n\n' +
  'export const COSMIC_LIB_SOURCE = String.raw`' + body + '\n`;\n';
fs.writeFileSync('src/cosmic/vendor.ts', ts);
console.log('ok', body.length);
