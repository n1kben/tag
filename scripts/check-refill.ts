// Every runner slot is independent and fully predictable. Cooldowns use simulation ticks.
import assert from 'node:assert/strict';
import { DEFAULT_LOADOUT, ITEMS, ITEM_IDS, isLoadout, SLOT_BUTTONS, type Loadout } from '../src/shared/items';
import { TICK_DT, TICK_RATE } from '../src/shared/constants';
import { FULL_MAP } from '../src/shared/map';
import { newBody, stepBody, copyBody } from '../src/shared/sim';

assert.ok(isLoadout(DEFAULT_LOADOUT));
for (const bad of [false,null,{},'frost',['frost','peel'],['frost','frost','rush'],['dash','__proto__','gong'],[1,2,3]]) assert.ok(!isLoadout(bad));

for (const [i,kind] of ITEM_IDS.entries()) {
  const kit: Loadout = [kind, ITEM_IDS[(i+1)%ITEM_IDS.length], ITEM_IDS[(i+2)%ITEM_IDS.length]];
  const body = newBody(FULL_MAP, 0, -3);
  const step = (b = 0) => stepBody(FULL_MAP,body,{mx:0,mz:0,b},{role:'runner',kit,locked:false,chilled:false,frozen:false},TICK_DT);
  const throwing = ITEMS[kind].style === 'throw';
  let ev = step(SLOT_BUTTONS[0]);
  if (throwing) {
    assert.equal(body.aimSlot,0);
    assert.ok(!ev.used.length && !body.cooldowns[0]);
    ev = step();
  }
  assert.equal(ev.used[0]?.kind,kind);
  const ticks = ITEMS[kind].cooldown * TICK_RATE;
  assert.deepEqual(body.cooldowns, [ticks,0,0]);
  const replay = copyBody(body);
  for (let n=1;n<ticks;n++) {
    const {used} = step(n===2 ? SLOT_BUTTONS[0] : 0);
    assert.ok(!used.length && body.aimSlot === -1);
  }
  assert.equal(body.cooldowns[0],1);
  assert.equal(replay.cooldowns[0],ticks,'prediction cannot mutate the snapshot');
  const again=step(SLOT_BUTTONS[0]);
  assert.ok(throwing ? body.aimSlot===0 : again.used[0]?.kind===kind,kind+' ready at exact tick');
}

const body=newBody(FULL_MAP,0,-3);
const ev=stepBody(FULL_MAP,body,{mx:0,mz:0,b:31},{role:'runner',kit:['guard','rush','dash'],locked:false,frozen:false,chilled:false},TICK_DT);
assert.deepEqual(ev.used.map(u=>u.kind),['guard','rush','dash']);
assert.ok(body.cooldowns.every(Boolean));
console.log('PASS all '+ITEM_IDS.length+' cooldowns, held throws, simultaneous actions and kit validation');
