// Simulated 8BitDo. Reach settings, match rules, naming and loadout using only
// directions, confirm and back. Check four friends online, device bindings,
// the scoreboard, the match menu and three independent split-screen players.
// Usage: npx tsx scripts/check-pad.ts <baseUrl> [outDir]
import { chromium, type Page } from 'playwright-core';
import { WebSocket } from 'ws';

const [base, out] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failures++; };

const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.addInitScript(() => {
  const pad = { id: '8BitDo Pro 2 (STANDARD GAMEPAD Vendor: 2dc8)', index: 0, connected: true, mapping: 'standard', timestamp: 0,
    axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
  (window as unknown as { __pad: typeof pad }).__pad = pad;
  navigator.getGamepads = () => [pad as unknown as Gamepad];
});
const p = await ctx.newPage();
p.on('pageerror', e => console.log('PAGEERROR', e.message));
await p.goto(`${base}/?lite`);
await p.waitForTimeout(800);

/** Wait out a few rendered frames: swiftshader stalls for hundreds of ms now and then, so a timed tap can miss every frame. */
const frames = (pg: Page, n = 3) => pg.evaluate(`new Promise(r => { let n = ${n}; const f = () => --n ? requestAnimationFrame(f) : r(); requestAnimationFrame(f); })`);
// A D-pad tap should reach one poll. Waiting a fixed time plus several
// frames can trigger auto-repeat under slow software rendering.
const press = (pg: Page, i: number) => pg.evaluate(`new Promise(done => {
  const b = window.__pad.buttons[${i}];
  requestAnimationFrame(() => {
    b.pressed = true;
    requestAnimationFrame(() => {
      b.pressed = false;
      requestAnimationFrame(() => done());
    });
  });
})`);
const focused = () => p.evaluate(`(() => { const e = document.activeElement; return e?.dataset?.a ?? e?.dataset?.m ?? e?.tagName; })()`) as Promise<string>;
const shown = (sel: string) => p.evaluate(`(() => { const e = document.querySelector('${sel}'); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; })()`) as Promise<boolean>;

check(await focused() === 'practice', 'Play solo is already selected before the first press');
const move = async (...buttons: number[]) => {
  for (const button of buttons) await press(p, button);
};
// Nintendo layout on the 8BitDo. The Xbox pad below has the opposite positions.
const up = 12, down = 13, left = 14, right = 15, confirm = 1, back = 0;
// Move straight off the default choice with the stick, before any button press.
await p.evaluate('window.__pad.axes[1] = 0.9');
await frames(p, 1);
await p.evaluate('window.__pad.axes[1] = 0');
await frames(p, 2);
check(await p.evaluate(`document.documentElement.classList.contains('pad')`) as boolean, 'pad press switches to pad mode');
check(await p.evaluate(`document.documentElement.classList.contains('nin')`) as boolean, '8BitDo gets Nintendo labels');
check(await shown('.legend .padh') && !(await shown('.legend .kbh')), 'title shows pad hints');
check(/A\s+Select\s+B\s+Back/i.test(await p.innerText('.legend .padh')), 'Nintendo legend shows A to select and B to go back');
check(await focused() === 'create', `stick down → Create room (${await focused()})`);
await press(p, 13);
check(await focused() === 'join', 'down to Join room');
await press(p, confirm);
check(await focused() === 'type-A', 'join with an on-screen pad keypad');
await press(p, 15);
await press(p, confirm);
check(await p.inputValue('.code-in') === 'B', 'd-pad and confirm enter a room code');
await press(p, back);
check(await shown('.title.on') && await focused() === 'join', 'cancel returns to Join room on the title');
if (out) await p.screenshot({ path: `${out}/pad-title.png` });

check(!(await shown('.screen.sky.on [data-a=controls]')), 'the title has no CONTROLS');
await move(up, up);
check(await focused() === 'practice', 'two single D-pad taps move exactly two rows');
await p.evaluate('window.__pad.buttons[13].pressed = true');
await p.waitForFunction('document.activeElement?.dataset.a === "join"');
await p.evaluate('window.__pad.buttons[13].pressed = false');
await frames(p, 2);
check(await focused() === 'join', 'holding the D-pad repeats through both rows');
await press(p, up);
await press(p, confirm); // A: create a room
for (let i = 0; i < 20 && !(await shown('.lobby.on')); i++) await p.waitForTimeout(250);
await p.waitForTimeout(300);
check(await shown('.lobby.on'), 'A on CREATE ROOM opens the lobby');
check(await p.evaluate(`document.activeElement?.tagName === 'BUTTON'`) as boolean, `a lobby button has focus (${await focused()})`);
check(await focused() === 'ready', 'initial focus is Start game');
check(/B\s+Back/i.test(await p.innerText('.ready-count')), 'Nintendo lobby shows B to go back');
await move(left, confirm, back);
check(await focused() === 'addseat' && await p.locator('.lobby.on [data-a=addseat]').innerText() === '+ Local player', 'Back cancels waiting for a second controller');
await move(right, right, up);
check(await focused() === 'rules', 'D-pad can reach Rules from Ready');
await move(right, confirm);
check(await shown('.screen.sky.on [data-slider]'), 'the gear opens Settings');
check(await p.innerText('.volume-tip .padh') === 'A', 'Settings shows the Nintendo A button');
const initialVolume = await p.getAttribute('.screen.on [data-a=music]', 'aria-valuenow');
await press(p, confirm);
check(await p.getAttribute('.screen.on [data-a=music]', 'aria-valuenow') === '0', 'A mutes the selected slider');
await press(p, confirm);
check(await p.getAttribute('.screen.on [data-a=music]', 'aria-valuenow') === initialVolume, 'A restores volume');
await press(p, back);
check(await focused() === 'settings', 'one Back restores the previous focus');
await move(left, confirm);
check(await focused() === 'first', 'confirm opens match rules');
await move(right, down);
check(await focused() === 'chase', `one down to Chase time (${await focused()})`);
await move(left, down);
check(await focused() === 'run', `one down to Run time (${await focused()})`);
await move(down, left);
check(await focused() === 'difficulty' && await p.innerText('.rule-rows [data-a=difficulty] b') === 'Easy', `one down to Bot difficulty, left to Easy (${await focused()})`);
await move(down, confirm);
await p.waitForTimeout(300);
check(await focused() === 'rules' && (await p.innerText('.room-mode b')).includes('Run 1:30 → Chase 1:15'), 'D-pad and confirm save the rules');
check(await p.innerText('.bots > b') === 'Easy bots', 'Save applies bot difficulty');
await move(down, left, down, up, up, up);
check(await focused() === 'name-0', 'D-pad reaches the name on the player card');
await move(confirm, confirm, down, confirm);
check(await p.inputValue('.name-entry') === 'AI', 'the first letter replaces the generated name');
await move(down, down, down, down, right, right, right, confirm);
await p.waitForFunction('document.querySelector(".lobby.on .name-in")?.value === "AI"');
check(await focused() === 'name-0', 'saving the name restores focus to the card');
await move(confirm, confirm, back);
check(await p.inputValue('.name-in') === 'AI', 'Back cancels a rename');
const img0 = await p.evaluate(`document.querySelector('.card.me img').src`);
await press(p, 5); // RB: next character
await p.waitForTimeout(400);
check(await p.evaluate(`document.querySelector('.card.me img').src`) !== img0, 'RB changes character');

// Open the gamepad on P1's card. Bind jump to RB, then reset the defaults.
const PAD_ID = '8BitDo Pro 2 (STANDARD GAMEPAD Vendor: 2dc8)';
check(!(await shown('.lobby.on [data-a=controls]')), 'no lobby-wide CONTROLS button');
await move(down, confirm);
check(await focused()==='slot-0', 'D-pad and confirm open the kit at the first slot');
await press(p, confirm);
check(await focused()==='item-frost', 'confirm focuses equipped item');
await press(p,15);
await press(p, confirm);
await move(right, right, right, up, confirm);
check(await focused() === 'kit-0' && await p.evaluate("JSON.parse(localStorage.getItem('kit-0'))[0]") === 'pop', 'D-pad reaches Done and saves the kit');
await move(down, right);
check(await focused() === 'ctl-0', 'D-pad reaches the controls icon');
await press(p, confirm);
check(await shown('.screen.on [data-a=bind-jump]'), 'A on the gamepad icon opens P1’s controls');
check(await p.evaluate(`document.querySelector('[data-a=dev-0]').classList.contains('on')`) as boolean, 'it opens on the pad in use');
check(await focused() === 'bind-jump', 'controls open on Jump');
await press(p, confirm); // pick Jump
check(await p.evaluate(`document.querySelector('[data-a=bind-jump]').textContent.includes('PRESS')`) as boolean, 'picking Jump waits for a button');
await p.keyboard.press('Escape');
check(await focused() === 'bind-jump' && !await shown('.screen.on .listen'), 'Esc cancels binding without leaving Controls');
await move(confirm, 9);
check(await focused() === 'bind-jump' && !await shown('.screen.on .listen'), 'Plus cancels binding so B remains bindable');
await press(p, confirm);
await press(p, 5); // RB
const bindText = (a: string) => p.innerText(`[data-a=bind-${a}]`);
check(await bindText('jump') === 'R', `Jump is now R (${await bindText('jump')})`);
check(await bindText('third') === 'A', `R left the third slot (${await bindText('third')})`);
check(await p.evaluate(`JSON.parse(localStorage.getItem('binds')).pads[${JSON.stringify(PAD_ID)}].jump[0] === 5`) as boolean, 'binding saved for this pad model');
check(await focused() === 'bind-jump', `focus stays on the Jump row (${await focused()})`);
if (out) await p.screenshot({ path: `${out}/pad-controls.png` });
await p.evaluate(`document.querySelector('[data-a=reset]').click()`);
check(await bindText('jump') === 'B' && (await bindText('third')).includes('R'), 'RESET restores the Nintendo gameplay defaults');
// …and the keyboard: jump on L
await p.click('[data-a=dev-keys]');
await p.click('[data-a=bind-jump]');
check((await bindText('jump')).includes('PRESS A KEY'), 'keyboard Jump waits for a key');
await p.keyboard.press('KeyW'); // moving keys stay fixed: still waiting
await p.keyboard.press('KeyL');
check((await bindText('jump')).trim() === 'L', `keyboard Jump is now L (${await bindText('jump')})`);
check(await p.evaluate(`JSON.parse(localStorage.getItem('binds')).keys.jump[0] === 'KeyL'`) as boolean, 'key binding saved');
await press(p, 13); // the clicks put the menus on keyboard hints: wake the pad
await press(p, back); // B: back
check(await shown('.lobby.on'), 'B goes back to the lobby');

// Keep using this controller when the card moves to the left of three friends.
const roomId = await p.innerText('.lobby.on .room-code b');
const guests = Array.from({ length: 3 }, () => {
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
  ws.once('open', () => ws.send(JSON.stringify({ type: 'join_room', roomId })));
  return ws;
});
try {
  await p.locator('.lobby.on .card').nth(3).waitFor();
  check(await focused() === 'ctl-0', 'three friends joining keeps the focus on my controls');
  await move(up, confirm);
  check(await focused() === 'slot-0', 'four-player room reaches Loadout with the D-pad');
  await move(back, up, confirm, confirm, back);
  check(await focused() === 'name-0' && await p.inputValue('.name-in') === 'AI', 'four-player room can edit and cancel a name');
  await move(down, right, up, confirm);
  check(await focused() === 'first', 'four-player room reaches Rules with the D-pad');
  await move(back, left, down);
  check(await focused() === 'ready', 'D-pad can return to Ready in a full lineup');
} finally {
  guests.forEach(ws => ws.close());
}
await press(p, back); // B: leave
for (let i = 0; i < 20 && !(await shown('.title.on')); i++) await p.waitForTimeout(250);
check(await shown('.title.on'), 'B leaves to the title');

// Play solo starts with bots. Confirm begins the match. Hold Select for the board.
await p.waitForTimeout(300);
await press(p, up);
check(await focused() === 'practice', 'one step up from Create room returns to Play solo');
await press(p, confirm);
for (let i = 0; i < 20 && !(await shown('.lobby.on .card')); i++) await p.waitForTimeout(250);
await p.waitForTimeout(300);
check(await p.locator('.lobby.on .bots strong').innerText() === '5', 'solo starts with five bots');
await press(p, confirm);
for (let i = 0; i < 20 && !(await shown('.hud.on')); i++) await p.waitForTimeout(250);
check(await shown('.hud.on'), 'a match starts from the pad');
await p.waitForTimeout(500);
check(await shown('.hud .inv .padh') && !(await shown('.hud .inv .kbh')), 'HUD shows pad hints');
check(await p.evaluate(`[...document.querySelectorAll('.hud .inv .nn')].some(e => getComputedStyle(e).display !== 'none')`) as boolean, 'HUD uses Nintendo labels');
await p.evaluate(`window.__pad.buttons[8].pressed = true`);
await p.waitForTimeout(150); await frames(p);
check(await shown('.board'), 'holding Select shows the scoreboard');
if (out) await p.screenshot({ path: `${out}/pad-hud.png` });
await p.evaluate(`window.__pad.buttons[8].pressed = false`);
await p.waitForTimeout(150); await frames(p);
check(!(await shown('.board')), 'letting go hides it');
await p.keyboard.press('KeyW');
await p.waitForTimeout(300);
check(await shown('.hud .inv .padh'), 'P1 is the pad: a key press doesn\'t switch the hints');

// The menu: Start opens it, B resumes; Esc opens and closes it; LEAVE MATCH asks, then leaves
await press(p, 9);
check(await shown('.screen.menu.on'), 'Start opens the menu');
if (out) await p.screenshot({ path: `${out}/pad-menu.png` });
await press(p, back);
check(!(await shown('.screen.menu.on')) && await shown('.hud.on'), 'B resumes');
await p.keyboard.press('Escape'); await frames(p);
check(await shown('.screen.menu.on'), 'Esc opens the menu');
await p.keyboard.press('Escape'); await frames(p);
check(!(await shown('.screen.menu.on')), 'Esc closes it');
// The menu's DEVICE works like the lobby card's: click it, press the device you want
await p.keyboard.press('Escape'); await frames(p);
await p.click('.menu [data-a=device]');
check((await p.textContent('.menu [data-a=device]'))!.includes('PRESS'), 'DEVICE waits for a press');
await p.keyboard.press('KeyL');
check((await p.textContent('.menu [data-a=device]'))!.includes('Keyboard'), `a key makes the keyboard this player's (${await p.textContent('.menu [data-a=device]')})`);
await p.keyboard.press('Escape'); await frames(p);
check(!(await shown('.screen.menu.on')), 'Esc still closes it');
await p.waitForTimeout(300);
check(await shown('.hud .inv .kbh') && !(await shown('.hud .inv .padh')), 'keyboard hints now');
const kbHint = await p.evaluate(`document.querySelector('.hud .inv .jump-key .kbh').textContent`) as string;
check(kbHint === 'L', `keyboard hints follow the binding (${kbHint})`);
await p.keyboard.press('Escape'); await frames(p);
await p.click('.menu [data-a=device]');
await press(p, confirm);
check((await p.textContent('.menu [data-a=device]'))!.includes('Pad 1'), `and back to the pad (${await p.textContent('.menu [data-a=device]')})`);
await p.keyboard.press('Escape'); await frames(p);
await press(p, 9);
await move(down, down, down, down, down);
check(await focused() === 'quit', 'the D-pad can move past the audio sliders to Leave Match');
await press(p, confirm);
check((await p.textContent('.menu [data-a=quit]'))!.includes('SURE'), 'LEAVE MATCH asks first');
check(await shown('.hud.on'), 'still in the match');
await press(p, back);
check(await shown('.screen.menu.on') && await p.textContent('.menu [data-a=quit]') === 'LEAVE MATCH', 'B cancels leaving and keeps the menu open');
await press(p, confirm);
await p.keyboard.press('Escape');
check(await shown('.screen.menu.on') && await p.textContent('.menu [data-a=quit]') === 'LEAVE MATCH', 'Esc also backs out one level');
await press(p, confirm);
await press(p, confirm);
for (let i = 0; i < 20 && !(await shown('.title.on [data-a=practice]')); i++) await p.waitForTimeout(250);
check(await shown('.title.on [data-a=practice]'), 'the second press leaves to the title');
await ctx.close();

// Split screen on one page, Overcooked-style: A on a free pad or Enter joins, B / Esc drops out, a card's
// device pill changes device, pads buzz to say whose they are. Each seat moves only with its own device.
const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx2.addInitScript(() => {
  const pads = ['8BitDo Pro 2 (STANDARD GAMEPAD Vendor: 2dc8)', 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e)'].map((id, index) => ({
    id, index, connected: true, mapping: 'standard', timestamp: 0,
    axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    rumbles: 0, vibrationActuator: { playEffect() { pads[index].rumbles++; return Promise.resolve('complete'); } } }));
  (window as unknown as { __pads: typeof pads }).__pads = pads;
  navigator.getGamepads = () => pads as unknown as Gamepad[];
});
const w = await ctx2.newPage();
w.on('pageerror', e => console.log('PAGEERROR', e.message));
// A released player can still be riding a record or getting shoved. Observe
// each seat's actual stick input as well as the server's movement snapshots.
const steering = new Map<number, number>();
const acting = new Set<number>();
w.on('websocket', ws => {
  let seat = -1;
  ws.on('framereceived', ({payload}) => {
    if (typeof payload !== 'string') return;
    const message = JSON.parse(payload);
    if (message.type === 'welcome') seat = message.playerId;
  });
  ws.on('framesent', ({payload}) => {
    if (typeof payload !== 'string') return;
    const message = JSON.parse(payload);
    if (message.type === 'input' && (message.mx || message.mz)) steering.set(seat, (steering.get(seat) ?? 0) + 1);
    if (message.type === 'input' && message.b) acting.add(seat);
  });
});
await w.goto(`${base}/?lite&udp=0`);
await w.waitForTimeout(800);
const tap = async (pad: number, i: number) => {
  await w.evaluate(`window.__pads[${pad}].buttons[${i}].pressed = true`);
  await w.waitForTimeout(120); await frames(w);
  await w.evaluate(`window.__pads[${pad}].buttons[${i}].pressed = false`);
  await w.waitForTimeout(150); await frames(w);
};
type SeatPos = { id: number; x: number; z: number; alive: boolean };
const seatsNow = () => w.evaluate('window.__net.seats()') as Promise<SeatPos[]>;
const localCards = () => w.evaluate(`[...document.querySelectorAll('.lobby.on .card.me')].map(c => (c.querySelector('.tag')?.textContent ?? '') + ' ' + (c.querySelector('.src')?.textContent ?? '') + ' ' + (c.querySelector('.src')?.title ?? ''))`) as Promise<string[]>;

await w.click('[data-a=create]');
await w.waitForSelector('.lobby.on .room-code');
const cardCount = async (n: number) => { for (let i = 0; i < 20 && (await localCards()).length !== n; i++) await w.waitForTimeout(150); return localCards(); };
const rumbles = (pad: number) => w.evaluate(`window.__pads[${pad}].rumbles`) as Promise<number>;
await tap(0, 13); // P1's first press (only the mouse so far): it's P1's pad, not a new player
check((await localCards()).length === 1, 'P1\'s first pad press doesn\'t join');
await w.evaluate(`document.querySelector('.lobby.on [data-a=next]').focus()`);
await tap(0, confirm);
check((await localCards()).length === 1, 'nor does A on it');
await tap(1, 0); // A on the Xbox pad joins
let cardsNow = await cardCount(2);
check(cardsNow.length === 2 && cardsNow[0].includes('You') && cardsNow[0].includes('8BitDo') && cardsNow[1].includes('P2') && cardsNow[1].includes('Xbox'), `A on another pad joins as P2 (${cardsNow.join(' | ')})`);
check(await rumbles(1) > 0, 'the joining pad buzzes');
const p2img = () => w.evaluate(`document.querySelectorAll('.lobby.on .card.me img')[1]?.src`);
const p2img0 = await p2img();
await tap(1, 5); // P2's RB
await w.waitForTimeout(400);
check(await p2img() !== p2img0, 'P2\'s bumper changes P2\'s character');
await w.keyboard.press('Enter'); // the keyboard joins
cardsNow = await cardCount(3);
check(cardsNow.length === 3 && cardsNow[2].includes('Keyboard'), `Enter joins the keyboard as P3 (${cardsNow.join(' | ')})`);
await w.keyboard.press('Escape'); // …and Esc drops it
cardsNow = await cardCount(2);
check(cardsNow.length === 2, `Esc drops the keyboard player (${cardsNow.join(' | ')})`);
// P1 changes device: someone else's pad is refused, the free keyboard is taken; then the freed 8BitDo joins
await w.click('[data-a=seatdev-0]');
check((await w.textContent('[data-a=seatdev-0]'))!.includes('Press'), 'P1\'s device pill waits for a press');
await tap(1, 0);
check((await w.textContent('[data-a=seatdev-0]'))!.includes('Press') && (await localCards()).length === 2, 'P2\'s pad is refused');
await w.keyboard.press('KeyL');
cardsNow = await cardCount(2);
check(cardsNow[0].includes('Keyboard'), `P1 moves to the keyboard (${cardsNow.join(' | ')})`);
const buzz0 = await rumbles(1);
await w.hover('.lobby.on .card.me:nth-child(2)');
await w.waitForTimeout(100);
check(await rumbles(1) > buzz0, 'pointing at P2\'s card buzzes P2\'s pad');
await tap(0, confirm); // the 8BitDo is free now
cardsNow = await cardCount(3);
check(cardsNow.length === 3 && cardsNow[2].includes('8BitDo'), `the freed pad joins as P3 (${cardsNow.join(' | ')})`);
await tap(0, back);
check((await cardCount(2)).length === 2, 'Nintendo B drops only its own seat');
await tap(0, back);
check((await localCards()).length === 2, 'Nintendo B on a free pad does not join');
await tap(0, confirm);
check((await cardCount(3))[2]?.includes('8BitDo') === true, 'Nintendo A rejoins as P3');
const devTops = await w.evaluate(`[...document.querySelectorAll('.lobby.on .card.me .dev')].map(d => Math.round(d.getBoundingClientRect().top))`) as number[];
check(devTops.length === 3 && devTops.every(t => t === devTops[0]), `the three device rows line up (${devTops})`);
await w.fill('.lobby.on .name-in[data-n="1"]', 'Player Two');
await w.press('.lobby.on .name-in[data-n="1"]', 'Enter');
for (let i = 0; i < 20 && !(await w.evaluate(`[...document.querySelectorAll('.lobby.on .card')].some(c => c.querySelector('.name-in')?.value === 'Player Two')`)); i++) await w.waitForTimeout(150);
check(await w.evaluate(`document.querySelector('.lobby.on .name-in[data-n="1"]').value === 'Player Two'`) as boolean, 'P2 renames from their own name box');
check((await localCards()).length === 3, 'Enter in a name box doesn\'t join the keyboard');
// P2's pad drives their controls screen. B returns to the lobby with P2 still in.
await w.click('.lobby.on [data-a=ctl-1]');
await w.waitForSelector('.screen.on [data-a=bind-jump]');
check(await w.evaluate(`document.querySelector('.screen.on [data-a=dev-1]').classList.contains('on')`) as boolean, 'P2’s controls open on P2’s pad');
await tap(1, 13); // navigate to another binding
await tap(1, 5); // RB would change P2's character in the lobby
check((await seatsNow()).length === 3 && await w.evaluate(`!!document.querySelector('.screen.sky.on [data-a=bind-jump]')`) as boolean, 'P2 can navigate without changing character or leaving Controls');
await w.evaluate(`document.querySelector('.screen.on [data-a=back]').focus()`);
await tap(1, 1); // B: back
for (let i = 0; i < 20 && !(await w.evaluate(`!!document.querySelector('.lobby.on')`)); i++) await w.waitForTimeout(150);
check(await w.locator('.lobby.on').isVisible() && (await localCards()).length === 3, `B on P2's pad goes back to the lobby, P2 still in (${(await localCards()).length})`);
if (out) await w.screenshot({ path: `${out}/split-lobby.png` });

const wShown = (sel: string) => w.evaluate(`(() => { const e = document.querySelector('${sel}'); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; })()`) as Promise<boolean>;
await tap(0, 9); // Start on P3's pad: everyone ready
for (let i = 0; i < 30 && !(await wShown('.hud.on')); i++) await w.waitForTimeout(200);
check(await wShown('.hud.on'), 'Start on P3\'s pad readies all three and the match starts');
await w.waitForTimeout(500);
check(await w.evaluate(`document.querySelectorAll('.hud .seat.split').length`) === 3, 'three split-screen HUDs');
check(await wShown('.board'), 'the spare quarter shows the board');
for (let i = 0; i < 40 && (await w.evaluate('window.__net.server().phase')) !== 'chase'; i++) await w.waitForTimeout(250);
await w.waitForTimeout(300);

const stick = (pad: number, x: number) => w.evaluate(`window.__pads[${pad}].axes[0] = ${x}`).then(() => {});
/** One way, and the other way if that one was blocked (a crate, a wall): did seat n move, and only it? */
const both = async (n: number, what: string, there: [() => Promise<void>, () => Promise<void>], back: [() => Promise<void>, () => Promise<void>]) => {
  steering.clear();
  const id = (await seatsNow())[n].id;
  let distance = 0;
  for (const [hold, release] of [there, back]) {
    await w.waitForFunction(`window.__net.seats()[${n}].alive`);
    const a = (await seatsNow())[n];
    // Let up to 700 ms of actual input reach the server. In software rendering
    // a fixed 700 ms wait can cover just a couple of frames for three views.
    const goal = (steering.get(id) ?? 0) + 42;
    const deadline = Date.now() + 8000;
    await hold();
    try {
      do {
        await frames(w, 2);
        const b = (await seatsNow())[n];
        if (!b.alive) break;
        distance = Math.hypot(b.x - a.x, b.z - a.z);
      } while (distance <= 1 && (steering.get(id) ?? 0) < goal && Date.now() < deadline);
    } finally {
      await release();
      await frames(w, 3);
    }
    if (distance > 1) break;
  }
  check(steering.size === 1 && steering.has(id) && distance > 1, `${what} (${distance.toFixed(1)}m, ${steering.get(id) ?? 0} inputs from ${[...steering.keys()]})`);
};
await both(1, 'P2\'s stick moves only P2', [() => stick(1, 1), () => stick(1, 0)], [() => stick(1, -1), () => stick(1, 0)]);
await both(2, 'the 8BitDo moves only P3', [() => stick(0, -1), () => stick(0, 0)], [() => stick(0, 1), () => stick(0, 0)]);
await both(0, 'the keyboard moves only P1', [() => w.keyboard.down('KeyD'), () => w.keyboard.up('KeyD')], [() => w.keyboard.down('KeyA'), () => w.keyboard.up('KeyA')]);
if (out) await w.screenshot({ path: `${out}/split-match.png` });

// A/B and Enter/Space also have gameplay bindings. Hold each as the menu
// closes, then press again in play. Only the second press should be sent.
const keyboardTap = async (code: string) => {
  await w.keyboard.down(code);
  await frames(w);
  await w.keyboard.down(code); // auto-repeat while held
  await frames(w);
  await w.keyboard.up(code);
  await frames(w);
};
const resume = async (n: number, label: string, open: () => Promise<void>, button: () => Promise<void>) => {
  const { id } = (await seatsNow())[n];
  await open();
  check(await wShown('.menu.on'), label + ' has a menu to close');
  acting.clear();
  await button();
  check(!await wShown('.menu.on') && acting.size === 0, label + ' resumes without a jump or item');
  await button();
  check(acting.size === 1 && acting.has(id), label + ' works again on the next press for its own player');
};
for (const key of ['Enter', 'Space']) await resume(0, key, () => w.keyboard.press('Escape'), () => keyboardTap(key));
for (const [pad, n, layout, a, b] of [[0, 2, 'Nintendo', confirm, back], [1, 1, 'Xbox', 0, 1]] as const) {
  await resume(n, layout + ' A', () => tap(pad, 9), () => tap(pad, a));
  await resume(n, layout + ' B', () => tap(pad, 9), () => tap(pad, b));
}

await browser.close();
console.log(failures ? `${failures} FAILURE(S)` : 'ALL PASS');
process.exit(failures ? 1 : 0);
