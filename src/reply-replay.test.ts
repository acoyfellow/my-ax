import {test} from 'node:test';
import assert from 'node:assert/strict';
import {replayReplies} from './reply-replay';

const prefix = [{role:'user',text:'fix it'},{role:'assistant',text:'Tests not run.'}];
test('compares both alternatives before revealing the actual reply and charges Tab',()=>{
  const history = [...prefix,{role:'user',text:'run the tests'}];
  assert.deepEqual(replayReplies(history),{opportunities:1,suggested:1,standard:0,short:12});
  assert.equal(replayReplies(prefix).opportunities,0);
});
test('future intent cannot leak into a prediction',()=>{
  const score = replayReplies([prefix[0],{role:'assistant',text:'Fixed.'},{role:'user',text:'show me the screenshot'}]);
  assert.equal(score.suggested,0);
});
test('bounds history and returns only aggregate numbers',()=>{
  const score = replayReplies(Array(100).fill([...prefix,{role:'user',text:'different'}]).flat());
  assert.ok(score.opportunities <= 34);
  assert.ok(Object.values(score).every(Number.isFinite));
});
