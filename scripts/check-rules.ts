// Keyboard-only solo game with a custom first side and timers.
// Usage: tsx scripts/check-rules.ts <baseUrl> [outDir]
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const [site, out] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors: string[] = [];
page.on('pageerror', e => errors.push(e.message));
const key = (k: string) => page.keyboard.press(k);
const active = (k: string) => page.locator(`.screen.on [data-a="${k}"]`);
const focused = () => page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.a);
const photo = async (name: string) => {
  if (!out) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({path: `${out}/${name}.png`});
};
try {
  await page.goto(site + '/?lite');
  await active('practice').waitFor();
  const gear = await active('settings').boundingBox();
  assert.equal(await focused(), 'practice');
  await key('ArrowRight');
  await key('Enter');
  await page.locator('.screen.on .slider').first().waitFor();
  await key('Escape');
  await active('practice').waitFor();
  assert.equal(await focused(), 'settings');
  await key('ArrowLeft');
  await key('Enter');
  await page.locator('.lobby.on .card').waitFor();
  assert.equal(await page.locator('.room-code').count(), 0);
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(await focused(), 'ready');
  for (const k of ['KeyR','KeyL','F1']) {
    await key(k);
    assert.equal(await focused(), 'ready', k + ' leaves the lobby alone');
  }
  assert.deepEqual(await page.locator('.lobby.on .kbh kbd').allTextContents(), ['Esc']);
  assert.deepEqual(await active('settings').boundingBox(), gear);
  await photo('solo-setup');
  await key('ArrowRight');
  await key('ArrowLeft');
  for (let n = 4; n >= 0; n--) {
    assert.equal(await focused(), 'rm');
    await key('Enter');
    await page.locator('.bots strong', {hasText:String(n)}).waitFor();
  }
  await key('ArrowUp');
  assert.equal(await focused(), 'rules');
  await key('Enter');
  assert.equal(await focused(), 'first');
  assert.equal(await active('difficulty').count(), 0, 'no bot difficulty for a friends-only match');
  await key('Escape');
  await key('ArrowDown');
  for (let n = 1; n <= 5; n++) {
    assert.equal(await focused(), 'add');
    await key('Enter');
    await page.locator('.bots strong', {hasText:String(n)}).waitFor();
  }
  await key('ArrowUp');
  await key('Enter');
  assert.equal(await focused(), 'first');
  await key('KeyD');
  await key('KeyS');
  await key('ArrowLeft');
  await key('ArrowDown');
  await key('ArrowRight');
  await key('ArrowDown');
  await key('ArrowLeft');
  assert.equal(await focused(), 'difficulty');
  assert.equal(await active('difficulty').locator('b').textContent(), 'Easy');
  await photo('rules');
  await key('Escape');
  assert.equal(await focused(), 'rules');
  assert.match(await page.locator('.room-mode').innerText(), /Chase 1:30 → Run 1:30/);
  assert.equal(await page.locator('.bots > b').innerText(), 'Normal bots');
  await key('Enter');
  for (const k of ['ArrowRight','ArrowDown','ArrowLeft','ArrowDown','ArrowRight','ArrowDown','ArrowRight','ArrowDown','Enter']) await key(k);
  await page.getByText('Run 2:00 → Chase 1:15', {exact:true}).and(page.locator('.room-mode b')).waitFor();
  assert.equal(await page.locator('.bots > b').innerText(), 'Hard bots');
  assert.equal(await focused(), 'rules');
  await key('ArrowRight');
  await key('Enter');
  assert.equal(await focused(), 'music');
  await key('Escape');
  assert.equal(await focused(), 'settings');
  await key('ArrowLeft');
  assert.equal(await focused(), 'rules');
  for (const [width, height] of [[390,844],[844,390],[1280,720]]) {
    await page.setViewportSize({width,height});
    await photo(`solo-${width}`);
    const a = await active('settings').boundingBox(), b = await active('rules').boundingBox();
    assert.ok(a && b && (a.x > b.x+b.width || a.y+a.height < b.y));
    await key('Enter');
    await photo(`rules-${width}`);
    const save = await active('save').boundingBox();
    assert.ok(save && save.y + save.height <= height, 'save button fits at ' + width);
    await key('Escape');
  }
  for (const k of ['ArrowDown','ArrowLeft','ArrowDown']) await key(k);
  assert.equal(await focused(), 'ready');
  await key('Enter');
  await page.waitForFunction('window.__net.state().role === "runner"');
  await page.waitForFunction('window.__net.state().phase === "chase"');
  await page.locator('.hud').getByText(/1:5\d|2:00/).first().waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS solo, fixed settings, keyboard cancel/save, difficulty, run first and custom clock');
} finally { await browser.close(); }
