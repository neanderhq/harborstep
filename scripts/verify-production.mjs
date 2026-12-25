import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { freePort,waitReady } from './test-server.mjs';
import project from '../project.json' with { type:'json' };
const image=process.env.NEANDER_TEMPLATE_IMAGE||'neander-app-starter:ci';
const name='starter-check-'+randomUUID(),port=await freePort(),origin=`http://127.0.0.1:${port}`;
const appOrigin = 'https://harborstep.example.test';
const runtimeOrigin = 'https://runtime.example.test';
const publisher = 'publisher@example.test';
const mounts = mkdtempSync(join(tmpdir(), 'harborstep-production-'));
let browser;
try {
  chmodSync(mounts, 0o755);
  writeFileSync(join(mounts, 'publisher.cjs'), `
    exports.requestFirstPublisher = async () => Response.json({ email: ${JSON.stringify(publisher)} });
  `);
  writeFileSync(join(mounts, 'test-publisher-runtime.cjs'), `
    const assert = require('node:assert/strict');
    const requireApp = require('node:module').createRequire(process.cwd() + '/package.json');
    const { Pool } = requireApp('pg');
    Pool.prototype.query = async query => {
      assert.match(query, /^SELECT/);
      return { rows: [{ data: '{"projects":[],"invites":[]}', leads: '[]' }] };
    };
    const fetch = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      const url = new URL(input);
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return fetch(input, options);
      assert.equal(url.origin + url.pathname, 'https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode');
      const payload = JSON.parse(options.body);
      assert.equal(payload.email, ${JSON.stringify(publisher)});
      assert.equal(payload.tenantId, 'fixture');
      return Promise.resolve(Response.json({}));
    };
  `);
  execFileSync('docker', [
    'run', '--detach', '--name', name, '--publish', `127.0.0.1:${port}:8080`,
    '--mount', `type=bind,source=${mounts},target=/run/secrets,readonly`,
    '--env', 'NODE_OPTIONS=--require=/run/secrets/test-publisher-runtime.cjs',
    '--env', `HARBORSTEP_ORIGIN=${appOrigin}`,
    '--env', `NEANDER_PUBLISHED_RUNTIME_URL=${runtimeOrigin}`,
    '--env', `NEANDER_AUTH_FIRST_PUBLISHER_URL=${runtimeOrigin}/cloud/auth/first-publisher`,
    '--env', 'NEANDER_AUTH_CREDENTIAL_MODE=app-pass',
    '--env', 'NEANDER_AUTH_PROJECT_ID=fixture', '--env', 'NEANDER_AUTH_TENANT_ID=fixture',
    '--env', 'NEANDER_AUTH_API_KEY=fixture', '--env', 'DATABASE_URL=postgresql://127.0.0.1/fixture', image,
  ], { stdio: 'pipe' });
  await waitReady(origin);
  execFileSync('docker', ['exec', name, 'node', '-e', `
    const assert = require('node:assert/strict');
    assert.equal(typeof require('@google-cloud/storage').Storage, 'function');
    assert.equal(typeof require('@aws-sdk/client-scheduler').SchedulerClient.prototype.send, 'function');
  `]);
  const setup = await fetch(origin + '/api/workspace/auth/link', {
    method: 'POST', headers: { Origin: appOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: publisher }),
  });
  assert.equal(setup.status, 200, 'The built image can load the mounted publisher adapter');
  assert.deepEqual(await setup.json(), { accepted: true });
  const response=await fetch(origin+'/api/health');assert.deepEqual(await response.json(),{status:'ok'});
  assert.equal((await fetch(origin+'/api/missing')).status,404);
  browser=await chromium.launch({headless:true});const page=await browser.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  // The signed-out shell can render while Chromium still has an unread 401 body.
  const [workspaceRequest] = await Promise.all([
    page.waitForEvent('requestfinished', {
      predicate: request => request.url() === origin + '/api/workspace' && request.method() === 'GET',
      timeout: 10000,
    }),
    page.goto(origin,{waitUntil:'networkidle'}),
  ]);
  assert.equal((await workspaceRequest.response())?.status(), 401);
  assert.equal(await page.title(),project.name);await page.getByRole('heading',{name:'Customer onboarding'}).waitFor();
  const signIn=page.getByRole('link',{name:'Sign in to Neander Customer Onboarding'});
  await signIn.waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await signIn.evaluate(link=>link===document.activeElement),true);
  assert.equal(await page.getByRole('button',{name:'Launch project'}).count(),0);
  assert.equal((await fetch(origin+'/api/workspace')).status,401);
  assert.equal((await fetch(origin+'/api/workspace/evidence/fake/fake/fake')).status,401);
  const assets=await page.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('src')));
  assert.ok(assets.some(s=>s.startsWith('/_next/static/')));
  for(const asset of assets){const r=await fetch(new URL(asset,origin));assert.equal(r.status,200);}
  mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:'test-results/mobile.png',fullPage:true});assert.deepEqual(errors,[]);
  execFileSync('docker',['restart',name],{stdio:'pipe'});await waitReady(origin);await page.reload();await page.getByRole('heading',{name:'Customer onboarding'}).waitFor();
  console.log('PASS: built-container health/404, rendered shell, static JS, restart and mobile-width smoke. Managed role and provider journeys use the separate staging probe.');
  await browser.close();
  browser = undefined;
  execFileSync(process.execPath, ['--test', 'tests/harborstep.browser.mjs'], {
    env: { ...process.env, HARBORSTEP_BROWSER_ORIGIN: origin }, stdio: 'inherit',
  });
} finally {
  await browser?.close();const result=spawnSync('docker',['rm','--force',name],{stdio:'pipe'});
  rmSync(mounts, { recursive: true, force: true });
  if(result.status!==0)throw new Error('Container cleanup failed: '+name);
}
