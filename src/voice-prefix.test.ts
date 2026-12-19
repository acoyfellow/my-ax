import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ownedPartial,VoicePrefix} from './voice-prefix';
test('only public text for a sole, matched voice input',()=>{
 const m={role:'assistant',content:[{type:'thinking',text:'private'},{type:'text',text:'Visible.'},{type:'toolCall',text:'tool'}]};
 for(const inputs of [[],[3],[1,2]])assert.equal(ownedPartial({inputs},1,m),'');
 assert.equal(ownedPartial({inputs:[1]},1,m),'Visible.');
 assert.equal(ownedPartial({inputs:[1]},1,{...m,role:'user'}),'');
});
test('no duplicate after partial, late rewind or final; defer code',()=>{
 const p=new VoicePrefix();
 assert.equal(p.take('```secret. Text'), '');
 assert.equal(p.take('First. Sec'),'First.');
 assert.equal(p.take('First. Sec'),'');
 assert.equal(p.take('Wrong. Revision'),'');
 assert.equal(p.take('First. Second.',true),'Second.');
 assert.equal(p.take('First. Second.',true),'');
});
