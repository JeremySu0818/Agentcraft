import assert from 'node:assert/strict';
import settings from '../../settings.js';
import {setSettings} from '../../src/agent/settings.js';
import {enableAutoEating} from '../../src/agent/library/food.js';
import {openStage,waitFor} from './stage.js';

const stage = await openStage({port:55969});
let bot;
try {
    setSettings({...settings,...stage.settings});
    const {initBot} = await import('../../src/utils/mcdata.js');
    bot = initBot('Baker');
    await stage.join(bot);
    await stage.noSpawning();
    await stage.cmd('difficulty normal');
    await stage.cmd('give Baker dirt');
    await stage.cmd('give Baker rotten_flesh 5');
    await stage.cmd('give Baker bread 5');
    const stack = name => bot.inventory.items().find(i => i.name === name);
    await waitFor(() => stack('bread')?.count === 5);
    await bot.equip(stack('dirt'),'hand');
    await stage.cmd('effect give Baker hunger 12 255 true');
    await waitFor(() => bot.food < 14,15000,() => stage.log.slice(-500));
    await stage.cmd('effect clear Baker');
    const initial = bot.food;
    enableAutoEating(bot);
    await waitFor(() => bot.food > initial && stack('bread')?.count < 5 && bot.heldItem?.name === 'dirt',10000,
        () => JSON.stringify({food:bot.food, bread:stack('bread')?.count, held:bot.heldItem?.name, initial}));
    assert.equal(stack('rotten_flesh').count,5);
    assert.ok(stack('bread').count < 5);
    console.log('Food restored',initial,bot.food,'held',bot.heldItem.name);
} finally {
    bot?.quit();
    await stage.stop();
}
