import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../',import.meta.url));
const flags=['--config','wrangler.jsonc','--env','dev','--persist-to',cwd+'/.wrangler/computer-smoke'];
const wrangler=cwd+'node_modules/.bin/wrangler';
function db(...args){
  execFileSync(wrangler,['d1',...args.slice(0,-1),'my-ax-db-dev','--local',...flags,...args.at(-1)],{cwd,stdio:'pipe'});
}
db('migrations','apply',[]);
db('execute',['--command',`WITH RECURSIVE ids(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM ids WHERE i<19) INSERT OR IGNORE INTO computers SELECT 'dev@localhost','sleep-'||i,'sleep-'||i,datetime('now'),datetime('now') FROM ids`]);
db('execute',['--command',`INSERT OR IGNORE INTO sessions(id,name,status,owner_email,created_at,updated_at) VALUES ('spore-local','Local evidence','active','dev@localhost',datetime('now'),datetime('now'));
INSERT OR IGNORE INTO session_spore_files(session_id,owner_email,path,content) VALUES ('spore-local','dev@localhost','example.txt','fixture'),('spore-local','other@localhost','private.txt','private');`]);
db('execute',['--command',`INSERT OR IGNORE INTO sessions(id,name,status,owner_email,created_at,updated_at) VALUES ('other-local','Other','active','other@localhost',datetime('now'),datetime('now'));
INSERT OR IGNORE INTO spore_triage VALUES ('other@localhost','spore-local','dismissed');
DELETE FROM spore_triage WHERE owner_email='dev@localhost' AND session_id='spore-local';`]);
const origin='http://127.0.0.1:18792';
const server=spawn(wrangler,['dev',...flags,'--ip','127.0.0.1','--port','18792','--enable-containers=false','--var','DEV_USER_EMAIL:dev@localhost','--var','BRIDGE_JWT_SECRET:'+crypto.randomUUID(),'--var','MASTER_KEY:'+crypto.randomUUID().replaceAll('-','').repeat(2),'--var','BRIDGE_BASE_URL:'+origin],{cwd,stdio:['ignore','pipe','pipe']});
server.stderr.resume();
try {
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('startup timeout')),45000);
    server.stdout.on('data',chunk=>{if(chunk.toString().includes('Ready on')){clearTimeout(timer);resolve()}});
    server.once('exit',()=>{clearTimeout(timer);reject(Error('server stopped'))});
  });
  await import('./computer-browse-smoke.mjs');
  try {
    db('execute',['--command',`INSERT INTO sessions(id,name,status,owner_email,created_at,updated_at) VALUES ('mc-cost','Cost tracking','active','dev@localhost',datetime('now'),datetime('now')),('mc-route','Model routing','active','dev@localhost',datetime('now'),datetime('now'));
    INSERT INTO session_spore_files(session_id,owner_email,path,content) VALUES ('mc-cost','dev@localhost','a','fixture'),('mc-route','dev@localhost','b','fixture');`]);
    await import('./comparison-smoke.mjs');
  } finally {
    db('execute',['--command',`DELETE FROM session_spore_files WHERE owner_email='dev@localhost' AND session_id IN ('mc-cost','mc-route'); DELETE FROM sessions WHERE owner_email='dev@localhost' AND id IN ('mc-cost','mc-route');`]);
  }
} finally {
  if(server.exitCode===null) server.kill();
}
