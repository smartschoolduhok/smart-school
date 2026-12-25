// Manual Production deploy. Refuses unless:
//   * the checkout is on main, clean, and equal to origin/main;
//   * GitHub CI ("validate") succeeded for that exact commit;
//   * the Production database has no pending migrations;
//   * the operator passed --confirm production.
// Then builds and uploads to the "smart-school" Pages project from deploy/production
// (so only the Production bindings apply) and checks /api/health.
// Usage: npm run deploy:production -- --confirm production
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repo = fileURLToPath(new URL('..', import.meta.url));
const productionDir = fileURLToPath(new URL('../deploy/production/', import.meta.url));
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const PROJECT = 'smart-school', DATABASE = 'smart-school-production-db', REPO = 'smartschoolduhok/smart-school';
const HEALTH_URL = process.env.PRODUCTION_HEALTH_URL || 'https://smart-school-61z.pages.dev/api/health';

const { values } = parseArgs({ options: { confirm: { type: 'string' }, 'skip-ci-check': { type: 'boolean', default: false } }, strict: true });
const fail = message => { console.error(`✖ ${message}`); process.exit(1); };
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', cwd: repo, shell: false, ...options });
  if (result.error) throw result.error;
  return result;
};
const git = (...args) => run('git', args).stdout.trim();

if (values.confirm !== 'production') fail('Pass --confirm production to deploy to Production.');
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') fail('Checkout main first.');
if (git('status', '--porcelain', '--untracked-files=no')) fail('The working tree has uncommitted changes.');
run('git', ['fetch', '--quiet', 'origin', 'main']);
const sha = git('rev-parse', 'HEAD');
if (sha !== git('rev-parse', 'origin/main')) fail('Local main is not equal to origin/main; pull or push first.');

if (!values['skip-ci-check']) {
  // Ask for "validate" by name: the scheduled uptime check adds runs to the same commit every
  // day, so an unfiltered first page (30 runs) soon no longer contains it. The latest run decides.
  const checks = run('gh', ['api', `repos/${REPO}/commits/${sha}/check-runs?check_name=validate&per_page=100`, '--jq', '.check_runs | sort_by(.started_at) | last | .conclusion // ""']);
  if (checks.status !== 0) fail('Could not read CI status with gh.');
  if (checks.stdout.trim() !== 'success') fail(`CI "validate" has not succeeded for ${sha.slice(0, 7)} (got: ${checks.stdout.trim() || 'none'}).`);
}

const pending = run(process.execPath, [wrangler, 'd1', 'migrations', 'list', DATABASE, '--remote'], { cwd: productionDir, env: { ...process.env, CI: '1' } });
if (pending.status !== 0) fail('Could not list Production migrations.');
if (!/No migrations to apply/i.test(pending.stdout + pending.stderr)) {
  fail('Production has pending migrations. Back up, verify the restore, apply them (npm run db:migrate:production), then deploy.');
}

console.log(`Building ${sha.slice(0, 7)}…`);
const build = run(process.execPath, [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url)), 'build'], { stdio: 'inherit' });
if (build.status !== 0) fail('Client build failed.');
const workerBuild = run(process.execPath, [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url)), 'build', '--config', 'vite.worker.config.ts'], { stdio: 'inherit' });
if (workerBuild.status !== 0) fail('Worker build failed.');

const message = git('log', '-1', '--format=%s');
const deploy = run(process.execPath, [wrangler, 'pages', 'deploy', '../../dist', '--project-name', PROJECT, '--branch', 'main', '--commit-hash', sha, '--commit-message', message, '--commit-dirty=false'],
  { cwd: productionDir, stdio: 'inherit', env: { ...process.env, CI: '1' } });
if (deploy.status !== 0) fail('Pages deploy failed.');

let healthy = false;
for (let attempt = 1; attempt <= 6 && !healthy; attempt++) {
  await new Promise(resolve => setTimeout(resolve, 10_000));
  try {
    const response = await fetch(HEALTH_URL, { headers: { 'cache-control': 'no-cache' } });
    healthy = response.ok && (await response.json()).status === 'ok';
  } catch { /* retry */ }
  console.log(`health check ${attempt}: ${healthy ? 'ok' : 'not yet'}`);
}
if (!healthy) fail(`Deployed ${sha.slice(0, 7)} but ${HEALTH_URL} is not healthy. Investigate or redeploy the previous commit.`);
console.log(`✔ Production is running ${sha.slice(0, 7)}.`);
