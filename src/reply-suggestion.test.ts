import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestReply } from './reply-suggestion';
import { sanitizeAgentSettings } from './agent-settings';

test('chat preference overrides and resets without affecting another chat', () => {
  const turns = [{role:'user', text:'fix layout'}, {role:'assistant', text:'Tests not run.'}];
  const short = sanitizeAgentSettings({replyStyle:'short'});
  const off = sanitizeAgentSettings({...short,replyStyle:'off'});
  const reset = sanitizeAgentSettings({...off,replyStyle:null});
  assert.equal(suggestReply(turns, off.replyStyle), '');
  assert.equal(suggestReply(turns, short.replyStyle), 'run the tests');
  assert.equal(suggestReply(turns, reset.replyStyle), 'run the tests and report any failures');
  assert.equal(sanitizeAgentSettings({replyStyle:'invalid'}).replyStyle, undefined);
});

const predict = (request: string, result: string) => suggestReply([
  {role: 'user', text: request},
  {role: 'assistant', text: result},
]);

for (const [request, result, expected] of [
  ['fix it and show me a screenshot', 'Fixed the layout.', /screenshot/i],
  ['fix it and compare against baseline', 'Implemented the fix.', /baseline/i],
  ['fix this and run the tests', 'Updated the parser.', /run the tests/i],
  ['fix it and show me a screenshot', 'Fixed. Screenshot attached.', /^$/],
  ['fix it and compare against baseline', 'Updated. Compared against baseline.', /^$/],
  ['fix this and run the tests', 'Fixed. Tests passed.', /^$/],
  ['fix this', 'Build failed. Fixed it and now the build passes.', /^$/],
  ['fix this', 'Tests not run initially. All tests passed later.', /^$/],
  ['do not run tests', 'Fixed. Tests not run.', /^$/],
  ['fix this', 'Fixed. Tests not run. Should I merge?', /^$/],
  ['fix this', 'Tests not run.', /run the tests/i],
  ['fix this', 'Build failed.', /diagnose/i],
] as const) {
  test(request + ' → ' + result, () => assert.match(predict(request, result), expected));
}
