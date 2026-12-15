import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceMirror, acceptVoiceSnapshot, type VoiceSnapshot } from './voice-mirror';

function device(sessionId: string) {
  let screen: VoiceSnapshot | null = null;
  return (frame: unknown) => {
    if (acceptVoiceSnapshot(frame, sessionId, screen)) screen = frame;
    return screen;
  };
}
test('two connected clients converge after corrections, duplicates and reordered updates', () => {
  const frames: VoiceSnapshot[] = [];
  const voice = new VoiceMirror('BLUE', frame => frames.push(frame));
  const phone = device('BLUE'), desktop = device('BLUE');
  voice.update({draft:'Can'});
  voice.update({draft:'Can you sea'});
  voice.update({draft:'Can you see me?'});
  voice.update({draft:'Can you see me?'});
  assert.equal(frames.length,3);
  assert.equal(phone(frames[0])?.draft,'Can');
  assert.equal(desktop(frames[1])?.draft,'Can you sea');
  assert.deepEqual(desktop(frames[2]),phone(frames[2]));
  assert.equal(phone(frames[1])?.draft,'Can you see me?');
  voice.update({draft:''});
  voice.update({caption:'Checking.'});
  assert.deepEqual(phone(frames[4]),desktop(frames[4]));
  assert.equal(phone(frames[3])?.caption,'Checking.');
  assert.equal(desktop(frames[0])?.draft,'');
});
test('unrelated chats and malformed frames cannot supply captions', () => {
  const d = device('BLUE');
  const v = new VoiceMirror('OTHER',f => assert.equal(d(f),null));
  v.update({draft:'private'});
  assert.equal(d({type:'voice_snapshot',sessionId:'BLUE',revision:Infinity,draft:'x',caption:''}),null);
});
