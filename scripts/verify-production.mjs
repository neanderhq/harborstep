import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { freePort,waitReady } from './test-server.mjs';
import project from '../project.json' with { type:'json' };
const image=process.env.NEANDER_TEMPLATE_IMAGE||'neander-app-starter:ci';
const name='starter-check-'+randomUUID(),port=await freePort(),origin=`http://127.0.0.1:${port}`;
let browser;
try {
  execFileSync('docker',['run','--detach','--name',name,'--publish',`127.0.0.1:${port}:8080`,image],{stdio:'pipe'});
  await waitReady(origin);
  execFileSync('docker', ['exec', name, 'node', '-e', `
    const assert = require('node:assert/strict');
    assert.equal(typeof require('@google-cloud/storage').Storage, 'function');
    assert.equal(typeof require('@aws-sdk/client-scheduler').SchedulerClient.prototype.send, 'function');
  `]);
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
  const signIn=page.getByRole('link',{name:'Sign in to Harborstep'});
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
  if(result.status!==0)throw new Error('Container cleanup failed: '+name);
}
