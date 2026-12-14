// Select from the connected server's registry. Never eat raw chicken or
// poisonous foods automatically, even if they give the most hunger points.
const unsafe = new Set(['rotten_flesh','spider_eye','poisonous_potato','pufferfish','chicken','chorus_fruit']);

export function bestFood(bot) {
    const foods = bot.registry.foodsByName;
    let best;
    for (const item of bot.inventory.items()) {
        if (unsafe.has(item.name) || (item.name === 'fish' && item.metadata === 3)) continue;
        if (!foods?.[item.name]) continue;
        if (!best || foods[item.name].foodPoints > foods[best.name].foodPoints) best = item;
    }
    return best;
}

export async function consumeItem(bot, item, restore = false) {
    const held = bot.heldItem;
    await bot.equip(item, 'hand');
    try {
        await bot.consume();
    } finally {
        // Don't undo a later tool's equipment change.
        if (restore && held && held !== item && (!bot.heldItem || bot.heldItem.type === item.type)) {
            const previous = bot.inventory.items().find(i => i === held || (i.type === held.type && i.metadata === held.metadata));
            if (previous) await bot.equip(previous,'hand');
        }
    }
}

export function enableAutoEating(bot) {
    let eating = false, nextCheck = 0;
    async function tick() {
        if (eating || bot.health <= 0 || bot.food >= 20 || (bot.food >= 14 && bot.health >= 14)) return;
        if (bot.currentWindow || bot.targetDigBlock || bot.usingHeldItem || Date.now() < nextCheck) return;
        nextCheck = Date.now() + 1000;
        const item = bestFood(bot);
        if (!item) return;
        eating = true;
        try { await consumeItem(bot,item,true); }
        catch (error) { console.warn('[auto-eat]', error.message); }
        finally { eating = false; }
    }
    bot.on('physicsTick',tick);
    bot.once('end',()=>bot.off('physicsTick',tick));
}
