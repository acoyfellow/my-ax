import type { collide } from './idea-collider';

type Idea = ReturnType<typeof collide>[number];

function escapeText(value: string) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

export function comparisonApp(idea: Idea) {
  const title = 'Compare: ' + idea.metric;
  const step = idea.lower ? 'any' : '1';
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(title)}</title>
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:1rem/1.5 system-ui;max-width:36rem;margin:auto;padding:1rem}h1{font-size:1.4rem}label,output{display:block;margin:1rem 0}input,button{font:inherit;min-height:44px}input[type=number]{display:block;width:100%;box-sizing:border-box}input[type=checkbox]{vertical-align:middle}output{font-weight:600}</style></head>
<body><main><h1>${escapeText(title)}</h1><p>${escapeText(idea.hypothesis)}</p><p>${escapeText(idea.disproof)}</p>
<p>Manual comparison only. No tests run. Inputs are not saved.</p>
<form id="compare" autocomplete="off">
<label>Baseline<input type="number" min="0" step="${step}" required></label>
<label>Candidate<input type="number" min="0" step="${step}" required></label>
<label><input type="checkbox"> No new failures on the same controls</label>
<button type="submit">Compare</button> <button type="reset">Clear</button>
<output aria-live="polite"></output></form></main>
<script>
const form=document.querySelector('form');
const [baseline,candidate,controls]=form.querySelectorAll('input');
const result=form.querySelector('output');
form.oninput=form.onreset=()=>{result.textContent=''};
form.onsubmit=event=>{
  event.preventDefault();
  const delta=(candidate.valueAsNumber-baseline.valueAsNumber)*${idea.lower ? -1 : 1};
  result.textContent=controls.checked && delta>0 ? 'Improvement on entered values: '+Number(delta.toPrecision(8)) : 'Reject: no improvement or controls not confirmed.';
};
</script></body></html>`;
  return {slug:'compare-'+crypto.randomUUID(),title,sourceSessionId:idea.left.id,files:{'index.html':html}};
}
