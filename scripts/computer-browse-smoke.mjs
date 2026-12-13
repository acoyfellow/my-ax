import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin='http://127.0.0.1:18792';
const browser=await chromium.launch();
try {
  const context=await browser.newContext({serviceWorkers:'block'});
  const page=await context.newPage();
  const starts=[],screens=[],connections=[],other=[];
  const sleeping=new Set(Array.from({length:20},(_,i)=>`sleep-${i}`));
  let listings=0;
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin) return route.abort();
    if(url.pathname==='/api/computers') listings++;
    else if(url.pathname.startsWith('/api/computers/')) {
      const id=url.pathname.split('/')[3];
      if(url.pathname.endsWith('/screen/')) {
        screens.push(id);
        if(sleeping.delete(id)) starts.push(id);
        return route.fulfill({contentType:'text/html',body:'<title>Desktop fixture</title>'});
      }
      other.push(url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  await context.routeWebSocket('**/*',socket=>{if(socket.url().includes('/computers/')) connections.push(socket.url())});
  await page.goto(origin+'/?action=settings&section=computers');
  const open=page.getByRole('button',{name:/^Open sleep-/});
  await open.last().waitFor({timeout:8000});
  assert.equal(await open.count(),20);
  for(const index of [19,0,10]) await page.getByLabel('More actions for sleep-'+index,{exact:true}).click();
  await page.getByRole('button',{name:'Refresh',exact:true}).first().click();
  await page.waitForLoadState('networkidle');
  assert.ok(listings>=2);
  assert.deepEqual([starts,screens,connections,other],[[],[],[],[]]);
  assert.equal(await page.locator('iframe[src*="/screen/"]').count(),0);
  const popup=context.waitForEvent('page',{timeout:5000});
  await page.getByRole('button',{name:'Open sleep-7',exact:true}).click();
  const desktop=await popup;
  await desktop.waitForLoadState();
  assert.equal(await desktop.title(),'Desktop fixture');
  assert.deepEqual([starts,screens,connections,other],[['sleep-7'],['sleep-7'],[],[]]);
  assert.equal(sleeping.size,19);
  await page.goto(origin);
  const writes=[];
  page.on('request',r=>{if(r.method()!=='GET') writes.push(r.method())});
  await page.getByRole('button',{name:'Spores',exact:true}).first().click({timeout:6000});
  const inbox=page.getByRole('region',{name:'Spore discovery'}).first();
  const click=name=>inbox.getByRole('button',{name,exact:true}).click({timeout:3000});
  await inbox.getByText('Files: 1 · Checkpoints: 0 · Receipts: 0').waitFor({timeout:5000});
  await click('Save');
  await click('Germinating');
  await click('Dismiss');
  await click('Archived');
  await click('Restore');
  await click('Proven');
  assert.equal(await inbox.locator('article').count(),0);
  assert.deepEqual(writes,[]);
  assert.equal(screens.length,1);
  console.log('Spores: owner isolation, save/dismiss/restore, empty Proven, zero writes');
  console.log('20 D1 desktops, zero browse starts/screens/ws/other calls; Open: sleep-7 only (mock screen)');
} finally {await browser.close()}
