import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = resolve(root, '../.context/moonclimb');
function run(command, args, cwd = root) {
  execFileSync(command, args, { cwd, stdio: 'inherit', timeout: 900000 });
}
for (const task of ['build:assets','typecheck','test:composer-keys','test:inventory']) run('npm',['run',task]);
run('node',['--import','tsx','--test','src/agent-settings.test.ts','src/ui/pi-transcript.test.ts']);
run('node',['--import','tsx',resolve(evidence,'semantic-score.mjs')]);
run('node',['--import','tsx',resolve(evidence,'compare-calls.mjs')]);
run('node',[resolve(evidence,'collider-gate.mjs'),'HEAD']);
run('spock',['test','Reply.spock'],evidence);
run('node_modules/.bin/tear',['test','reply.tear.ts','--runs','100'],evidence);
run('node',['keyboard.mjs'],evidence);
run('node',['mounted.mjs'],evidence);
run('node',['--import','./scripts/cloudflare-test-loader.mjs','--import','tsx','scripts/spore-browse-proof.mjs']);
run('node',['scripts/local-browse.mjs']);
console.log('PASS local reply and browsing checks only');
if (!process.argv.includes('--local')) {
  run('npm',['run','check']);
  run('npm',['run','verify:golden-paths']);
  throw new Error('Release gate incomplete: live capability proofs, factory comparison, Scout, GP10 and review signoff required');
}
