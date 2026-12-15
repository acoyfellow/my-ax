import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
const dir=resolve('../.context/moonclimb');
function run(cmd,args,cwd=process.cwd()) {
  execFileSync(cmd,args,{cwd,stdio:'inherit',timeout:240000});
}
run('npm',['run','test:composer-keys']);
run('node',['--import','tsx','--test','src/ui/pi-transcript.test.ts','src/killable-shell.test.ts']);
run('spock',['test','Reply.spock'],dir);
run('node_modules/.bin/tear',['test','reply.tear.ts','--runs','100'],dir);
run('node',['mounted.mjs'],dir);
run('node',['predict-bench.mjs'],dir);
if (!process.argv.includes('--local')) {
  const {readFileSync} = await import('node:fs');
  const config = JSON.parse(readFileSync(resolve(dir,'predict-release.json'),'utf8'));
  if (execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim() !== config.sha) throw Error('Release mismatch');
  process.env.EXPECT_VERSION = config.version;
  process.env.PROD_URL = config.origin;
  process.env.PLAYWRIGHT_PACKAGE_JSON = config.playwright;
  if (!process.env.EXPECT_VERSION || !process.env.PROD_URL) throw Error('Expected production version and URL required');
  run('node',['predict-live.mjs'],dir);
  run('node',['scripts/verify-prod-voice-gp10.mjs','--url',process.env.PROD_URL]);
  run('node',['scripts/scout-smoke.mjs','--url',process.env.PROD_URL]);
}
