// Four independent browser clients against the real server. Pass --full to
// stay through the swap and results. The fourth connection forces WS fallback.
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import type { Score } from '../src/shared/protocol';
import { HALF_TIME } from '../src/shared/constants';

const [site='http://127.0.0.1:8080',outDir] = process.argv.slice(2);
const full = process.argv.includes('--full');
const browser = await chromium.launch({channel:'chrome',headless:true,
  args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist',
    '--disable-background-timer-throttling','--disable-renderer-backgrounding']});
const errors: string[] = [];
const catches = new Set<number>();
const cameBack = new Set<number>();
const played = new Set<string>();
const snapshots = new Set<number>();
type State = {id:number;tick:number;half:number;phase:string;role:string;kit:string[];players:number;cds:number[];scores:Score[];pos:{x:number;y:number;z:number}};
const status = (p:Page) => p.evaluate('window.__net.state()') as Promise<State>;
const action = (p:Page,key:string) => p.locator(`.screen.on [data-a="${key}"]`);
const choose = async (p:Page,key:string) => { await action(p,key).focus(); await p.keyboard.press('Enter'); };
const photo = async (p:Page,name:string) => {
  if (outDir && !outDir.startsWith('--')) await p.screenshot({path:`${outDir}/${name}.png`,timeout:30000});
};
const start = Date.now();
const log = (note:string) => console.log('PASS', ((Date.now()-start)/1000).toFixed(1)+'s',note);

async function client(i:number):Promise<Page> {
  const page = await browser.newPage({viewport:i===1?{width:1280,height:720}:{width:680,height:400}});
  page.setDefaultTimeout(25000);
  page.on('pageerror',e=>{errors.push(e.message);console.log('client',i,e.message);});
  page.on('console',m=>{ if(m.type()==='error') errors.push(m.text()); });
  page.on('websocket',ws=>ws.on('framesent',f=>{
    if (typeof f.payload==='string' && JSON.parse(f.payload).type==='rtc_stop') console.log('UDP fallback',i,Date.now()-start);
  }));
  if (i===1) page.on('websocket',ws=>ws.on('framereceived',f=>{
    if (typeof f.payload!=='string') return;
    const m=JSON.parse(f.payload);
    if (m.type==='ev') for (const e of m.events) {
      if (e.k==='kill' && e.cause==='stab' && m.half===2) catches.add(e.id);
      if (e.k==='spawn' && m.half===2 && catches.has(e.id)) cameBack.add(e.id);
      if (e.k==='det' && m.half===2) {
        played.add(e.kind);
        console.log('Item',e.kind,'by',e.by,'on tick',m.tick);
      }
    }
  }));
  return page;
}

try {
  const pages = await Promise.all([1,2,3,4].map(client));
  const [a,b,c,d]=pages;
  const url=site+'/?lite';
  await a.goto(url);
  await action(a,'create').waitFor();
  await a.keyboard.press('ArrowDown');
  await a.keyboard.press('Enter');
  await a.locator('.lobby.on .room-code').waitFor();
  const code=(await a.locator('.room-code b').innerText()).trim();
  assert.match(code,/^[A-Z0-9]{5}$/);
  assert.ok(a.url().endsWith('#'+code));
  assert.equal(await a.locator('.bots strong').innerText(),'15');
  log('Created room by keyboard, 15 bots');
  // Replace Frost with Chain Zap, leave slot 2 alone, and switch slot 3 to Parry.
  await a.keyboard.press('ArrowUp');
  await a.keyboard.press('ArrowUp');
  assert.ok(await action(a,'kit-0').evaluate(el => el === document.activeElement));
  await a.keyboard.press('Enter');
  await a.keyboard.press('Enter');
  await a.keyboard.press('ArrowDown');
  await a.keyboard.press('Enter');
  await choose(a,'slot-2');
  await choose(a,'item-guard');
  await photo(a,'mp-kit');
  await choose(a,'save');
  assert.equal(await a.evaluate('localStorage.getItem("kit-0")'),'["spark","gong","guard"]');
  await Promise.all([b.goto(url+'#'+code),c.goto(url),d.goto(url+'&udp=0#'+code)]);
  await choose(c,'join');
  await c.keyboard.type(code);
  await c.keyboard.press('Enter');
  for (const p of pages) await p.locator('.lobby.on .card:nth-child(4)').waitFor();
  await a.keyboard.press('ArrowRight');
  assert.ok(await action(a,'rm').evaluate(el => el === document.activeElement));
  await a.keyboard.press('Enter');
  await b.locator('.bots strong',{hasText:'14'}).waitFor();
  await a.keyboard.press('ArrowRight');
  await a.keyboard.press('Enter');
  await c.locator('.bots strong',{hasText:'15'}).waitFor();
  await b.locator('.name-in').fill('Pudding');
  await b.keyboard.press('Enter');
  await a.locator('.card .nm',{hasText:'Pudding'}).waitFor();
  await choose(b,'next');
  log('Three joins by link or code, synchronized loadouts, bot count and names');
  for (const p of [b,c,d]) assert.equal(await action(p,'rules').count(),0);
  await choose(d,'ready');
  await a.locator('.lobby.on .card.ready').waitFor();
  await a.keyboard.press('ArrowUp');
  assert.ok(await action(a,'rules').evaluate(el => el === document.activeElement));
  await a.keyboard.press('Enter');
  for (const key of ['ArrowDown','ArrowLeft','ArrowLeft','ArrowLeft','ArrowLeft','ArrowDown','ArrowLeft','ArrowLeft','ArrowLeft','ArrowDown','ArrowRight','ArrowDown','Enter']) await a.keyboard.press(key);
  for (const p of pages) {
    await p.locator('.room-mode b',{hasText:'Chase 0:30 → Run 0:45'}).waitFor();
    assert.equal(await p.innerText('.bots > b'),'Hard bots');
    assert.equal(await p.locator('.card.ready').count(),0);
  }
  log('The host synced both clocks and Hard bots and reset ready checks');
  await photo(a,'mp-lobby');
  assert.ok(await a.locator('.cards').evaluate(el=>el.clientWidth >= el.scrollWidth), 'all four friends fit in the lobby');
  for(const p of [d,b,c]) await choose(p,'ready');
  await a.waitForFunction(()=>document.querySelectorAll('.lobby.on .card.ready').length===3);
  await a.keyboard.press('ArrowLeft');
  await a.keyboard.press('ArrowDown');
  assert.ok(await action(a,'ready').evaluate(el => el === document.activeElement));
  await a.keyboard.press('Enter');
  await Promise.all(pages.map(p=>p.waitForFunction('window.__net.state().phase === "chase"',null,{timeout:45000})));
  const all=await Promise.all(pages.map(status));
  assert.equal(new Set(all.map(s=>s.id)).size,4);
  assert.ok(all.every(s=>s.role==='tagger' && s.players===19 && s.scores.length===4));
  assert.deepEqual(all[0].kit,['spark','gong','guard']);
  const transports=await Promise.all(pages.map(p=>p.evaluate('window.__net.transport()')));
  assert.deepEqual(transports, ['udp','udp','udp','ws']);
  log('Four chasers in the same 19-player game over UDP and WebSocket');
  await a.keyboard.down('KeyD');
  await a.waitForFunction('window.__net.server().x > .1');
  await a.keyboard.up('KeyD');
  await a.keyboard.press('KeyJ');
  await a.keyboard.down('Tab');
  await a.locator('.board tr.me').waitFor();
  assert.equal(await a.locator('.board tr').count(),5);
  await photo(a,'mp-board');
  await a.keyboard.up('Tab');
  await photo(a,'mp-chase');
  log('Server acknowledged movement and the board shows only the four friends');
  if (full) {
    await Promise.all(pages.map(p=>p.waitForFunction('window.__net.state().half === 2 && window.__net.state().phase === "chase"',null,{timeout:(HALF_TIME+30)*1000,polling:150})));
    const half2=await Promise.all(pages.map(status));
    assert.ok(half2.every(s=>s.role==='runner' && s.players===19 && s.scores.length===4));
    for (const s of half2) snapshots.add(s.id);
    log('Timed role switch reached all four clients');
    await b.waitForFunction('window.__net.server().alive');
    await b.keyboard.press('KeyJ');
    await b.waitForFunction('window.__net.state().cds[0] > 0');
    await a.keyboard.press('KeyK');
    await a.waitForFunction('window.__net.state().cds[1] > 0');
    await photo(a,'mp-run');
    const until=Date.now()+32000;
    while (Date.now()<until && (!cameBack.size || !played.has('gong') || !played.has('frost'))) await a.waitForTimeout(100);
    assert.ok([...cameBack].some(id=>snapshots.has(id)),'a friend is tagged and comes back');
    assert.ok(played.has('gong') && played.has('frost'),'expected Gong and Frost on the first client, received '+JSON.stringify([...played]));
    assert.ok((await Promise.all(pages.map(status))).every(s=>s.role==='runner'));
    log('Item events, independent cooldowns and same-side respawn');
    await Promise.all(pages.map(p=>p.locator('.screen.on .results').waitFor({timeout:(HALF_TIME+30)*1000})));
    const results=await Promise.all(pages.map(p=>p.locator('.results tr').allTextContents()));
    assert.equal(results[0].length,5);
    for(const result of results) assert.deepEqual(result,results[0]);
    await photo(a,'mp-results');
    log('Four matching result boards after two timed halves');
    await Promise.all(pages.map(p=>choose(p,'back')));
    await b.locator('.lobby.on').waitFor();
    await a.keyboard.press('ArrowUp');
    await a.keyboard.press('ArrowRight');
    assert.ok(await action(a,'rules').evaluate(el => el === document.activeElement));
    await a.keyboard.press('Enter');
    for (const key of ['Enter','ArrowDown','ArrowDown','ArrowRight','ArrowRight','ArrowRight','ArrowDown','ArrowDown','Enter']) await a.keyboard.press(key);
    await b.locator('.room-mode b',{hasText:'Run 1:30 → Chase 0:30'}).waitFor();
    assert.equal(await b.innerText('.bots > b'),'Hard bots');
    await Promise.all(pages.map(p=>choose(p,'ready')));
    await a.waitForFunction('window.__net.state().half === 1 && window.__net.state().role === "runner" && window.__net.state().scores.every(s => !s.best && !s.total)',null,{timeout:30000});
    log('Rematch resets scores and starts with everyone running');
  }
  await d.keyboard.press('Escape');
  await choose(d,'quit'); await choose(d,'quit');
  await action(d,'create').waitFor();
  await a.waitForFunction('window.__net.state().players === 18');
  await d.goto(url+'#'+code,{waitUntil:'domcontentloaded',timeout:60000});
  await d.waitForFunction(role=> {
    const s = (window as unknown as {__net?: { state(): State }}).__net?.state();
    return s?.players === 19 && s.role === role;
  },full ? 'runner' : 'tagger',{timeout:45000});
  log('Leave and join mid-match');
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
