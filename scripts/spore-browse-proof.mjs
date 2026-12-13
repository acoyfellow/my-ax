import { Hono } from 'hono';
import assert from 'node:assert/strict';
import { registerSporeRoutes } from '../src/routes/spore.ts';
const app = new Hono();
app.use('*',async (c,next)=>{ c.set('identity',{email:'owner@localhost'}); await next(); });
registerSporeRoutes(app);
const calls=[];
const env=new Proxy({}, {get(_,key){
  calls.push(key);
  assert.equal(key,'DB');
  return {prepare(sql){
    assert.match(sql,/^SELECT /);
    return {bind(...values){
      assert.deepEqual(values,Array(4).fill('owner@localhost'));
      return {all:async()=>({results:[]})};
    }};
  }};
}});
const response=await app.request('/api/spores',{},env);
assert.equal(response.status,200);
assert.deepEqual(calls,['DB']);
console.log('PASS Spore browse: one owner-bound SELECT; zero writes, job or inference bindings');
