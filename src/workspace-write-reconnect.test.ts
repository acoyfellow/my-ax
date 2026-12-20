import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createWorkspaceLifecycle} from './workspace-lifecycle';

const interrupted = 'Sandbox operation files.writeFile was interrupted while the runtime connection was closing';
for (const scenario of ['recovered','persistent','side-effecting','permission']) {
  test('write reconnect: '+scenario,async()=>{
    let attempts=0;
    const lifecycle=createWorkspaceLifecycle({running:()=>true,healthy:async()=>true,boot:async()=>{},destroy:async()=>assert.fail('healthy container destroyed'),expectedRunning:()=>true,setExpectedRunning:()=>{},announceLoss:async()=>assert.fail('false loss')});
    const result=lifecycle.use(scenario==='side-effecting'?'side-effecting':'idempotent',async()=>{
      attempts++;
      if(scenario==='permission') throw Error('permission denied');
      if(scenario==='recovered' && attempts===2)return 'written';
      throw Error(interrupted);
    });
    if(scenario==='recovered') assert.equal(await result,'written');
    else await assert.rejects(result,scenario==='permission'?/permission denied/:/runtime connection/);
    assert.equal(attempts,['persistent','recovered'].includes(scenario)?2:1);
  });
}
