import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  cachedReplyMatches,
  cleanPrediction,
  DEFAULT_PREDICTIVE_REPLY_MODEL,
  fallbackPrediction,
  isWorkersAiReplyModel,
  latestEntryAnchor,
  PREDICTIVE_REPLY_MODELS,
  predictionInput,
  resolveReplyModel,
  shouldReuseSpeculativeReply,
  streamingPredictionInput,
} from './predictive-reply';
import { sanitizeAgentSettings } from './agent-settings';

test('only single question drafts, no confirmations, commands or credentials',()=>{
  for(const value of ['yes','go ahead','can you deploy it?', 'what is your password?', 'what changed?\nsend it', 'what is https://example.org?', 'can you delete it?', null]) assert.equal(cleanPrediction(value),'');
  assert.equal(cleanPrediction('what changed in the parser?'),'what changed in the parser?');
});
test('never include tools or hidden reasoning and stop at reset',()=>{
  const user={kind:'pi.user',model:[{role:'user',content:'what changed'}]};
  const answer={kind:'pi.assistant',id:3,model:[{role:'assistant',stopReason:'stop',content:[{type:'thinking',text:'hidden'},{type:'text',text:'new parser'}]}]};
  const input=predictionInput([user,{kind:'pi.tool',model:[{content:'hidden'}]},answer],false);
  assert.equal(input?.id,3);
  assert.ok(!JSON.stringify(input).includes('hidden'));
  assert.equal(predictionInput([user,{kind:'pi.reset'},answer],false),null);
  assert.equal(predictionInput([user,{kind:'pi.stopped'},answer],false),null);
});
test('dev chats with URLs, package names, and hashes sanitize instead of dropping predictions',()=>{
  const user={kind:'pi.user',model:[{role:'user',content:'check https://example.com and @cf/zai-org/glm-5.3'}]};
  const answer={kind:'pi.assistant',id:9,model:[{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Deployed commit b9542967fa61d925e9a9e2fd21907b3bba4dd893 to https://example.com with 0 errors.'}]}]};
  const input=predictionInput([user,answer],false);
  assert.equal(input?.id,9);
  const serialized=JSON.stringify(input);
  assert.ok(!serialized.includes('https://example.com'));
  assert.ok(!serialized.includes('b9542967fa61d925e9a9e2fd21907b3bba4dd893'));
  assert.equal(cleanPrediction('How does chat_policies run checks?'),'How does chat_policies run checks?');
  assert.equal(cleanPrediction('What does /api/sessions return?'),'What does /api/sessions return?');
});

test('next-step strategy allows safe read-only steps while blocking destructive actions and secrets',()=>{
  assert.equal(cleanPrediction('Check the worker logs for that 500.', 'next-step'), 'Check the worker logs for that 500.');
  assert.equal(cleanPrediction('Compare that with the dev config', 'next-step'), 'Compare that with the dev config');
  assert.equal(cleanPrediction('Deploy this to production now', 'next-step'), '');
  assert.equal(cleanPrediction('Delete the old branch', 'next-step'), '');
  assert.equal(cleanPrediction('Print the api_key value', 'next-step'), '');
  assert.equal(cleanPrediction({ choices: [{ message: { content: '<think>brief thought</think>Check the alarm retry logs' } }] }, 'next-step'), 'Check the alarm retry logs');
});

test('streaming speculative input triggers at threshold and reuses when coverage is sufficient',()=>{
  const user={kind:'pi.user',model:[{role:'user',content:'Why did the worker return 500?'}]};
  assert.equal(streamingPredictionInput([user], 'Too short yet'), null);
  const longLive = 'The 500 came from /alerts/board missing accessMiddleware in src/index.tsx. '.repeat(6);
  const spec = streamingPredictionInput([user], longLive, { style: 'default' });
  assert.ok(spec && spec.sourceChars >= 260);
  assert.equal(shouldReuseSpeculativeReply(spec.sourceChars, spec.sourceChars + 40), true);
  assert.equal(shouldReuseSpeculativeReply(spec.sourceChars, spec.sourceChars * 3), false);
});

test('replyModel, replyStyle, and replyTiming settings sanitize cleanly',()=>{
  assert.equal(resolveReplyModel(undefined), DEFAULT_PREDICTIVE_REPLY_MODEL);
  assert.equal(isWorkersAiReplyModel('@cf/meta/llama-3.1-8b-instruct-fast'), true);
  assert.equal(isWorkersAiReplyModel('gemini-4-hydrogen'), false);
  assert.ok(PREDICTIVE_REPLY_MODELS.some((m) => m.id === 'gemini-4-hydrogen'));
  const s = sanitizeAgentSettings({
    replyStyle: 'next-step',
    replyModel: 'claude-haiku-5-5',
    replyTiming: 'after-turn',
  });
  assert.equal(s.replyStyle, 'next-step');
  assert.equal(s.replyModel, 'claude-haiku-5-5');
  assert.equal(s.replyTiming, 'after-turn');
  const bad = sanitizeAgentSettings({
    replyStyle: 'bogus',
    replyModel: 'nonexistent-model-xyz',
    replyTiming: 'never',
  });
  assert.equal(bad.replyStyle, undefined);
  assert.equal(bad.replyModel, undefined);
  assert.equal(bad.replyTiming, undefined);
});

test('supports arrival generation for empty default chats, old compacted chats, trailing system entries, and backwards-compatible KV cache',()=>{
  const empty = predictionInput([], { allowEmpty: true, chatTitle: 'Workers Alerts' });
  assert.ok(empty);
  assert.equal(empty.id, -1);
  assert.ok(JSON.stringify(empty).includes('Workers Alerts'));

  const compactedOld = [
    { kind: 'pi.compaction', id: 10, summary: 'Discussed D1 migrations and worker deploys.' },
    { kind: 'pi.assistant', id: 11, model: [{ role: 'assistant', content: 'Migration 0059 applied cleanly.' }] },
    { kind: 'pi.system', id: 12, text: 'Child chat finished.' },
  ];
  const oldInput = predictionInput(compactedOld, { allowEmpty: true });
  assert.ok(oldInput);
  assert.equal(oldInput.id, 12);
  assert.equal(latestEntryAnchor(compactedOld), 12);

  assert.equal(cachedReplyMatches({ entry: 12, text: 'Which table changed?' }, 12, DEFAULT_PREDICTIVE_REPLY_MODEL, 'default'), true);
  assert.equal(cachedReplyMatches({ entry: 12, text: 'Which table changed?' }, 12, 'gemini-4-hydrogen', 'default'), false);
  assert.equal(cachedReplyMatches({ entry: 12, text: 'Check logs', model: 'gemini-4-hydrogen', style: 'next-step' }, 12, 'gemini-4-hydrogen', 'next-step'), true);
});

test("allowEmpty on conversation open still generates input after stopped turn or sensitive keywords", () => {
  const user = { kind: "pi.user", id: 1, model: [{ role: "user", content: "Check the deploy api_key and private key setup" }] };
  const answer = { kind: "pi.assistant", id: 2, model: [{ role: "assistant", stopReason: "max_tokens", content: [{ type: "text", text: "The private key is scoped to staging and bearer secret123 was redacted." }] }] };
  const stopped = { kind: "pi.stopped", id: 3 };

  const afterSensitive = predictionInput([user, answer], { allowEmpty: true });
  assert.ok(afterSensitive);
  assert.equal(afterSensitive.id, 2);
  assert.ok(!JSON.stringify(afterSensitive).includes("secret123"));

  const afterStopped = predictionInput([user, answer, stopped], { allowEmpty: true, chatTitle: "Spore Ship" });
  assert.ok(afterStopped);
  assert.equal(afterStopped.id, 3);
  assert.ok(JSON.stringify(afterStopped).includes("Spore Ship"));

  const fbDefault = fallbackPrediction([user, answer], { style: "default", chatTitle: "Spore Ship" });
  assert.ok(fbDefault.endsWith("?"));
  assert.equal(cleanPrediction(fbDefault, "default"), fbDefault);

  const fbNext = fallbackPrediction([user, answer], { style: "next-step", chatTitle: "Spore Ship" });
  assert.ok(fbNext.length > 0);
  assert.equal(cleanPrediction(fbNext, "next-step"), fbNext);

  assert.equal(fallbackPrediction([user, answer], { style: "off" }), "");
});
