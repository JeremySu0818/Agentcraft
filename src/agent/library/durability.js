export function remainingUses(bot,item) {
    const max=item?.maxDurability||bot.registry?.itemsByName?.[item?.name]?.maxDurability;
    return max?Math.max(0,max-(item.durabilityUsed??item.damage??0)):null;
}
export async function ensureMiningTool(bot,block) {
    const held=bot.heldItem,remaining=remainingUses(bot,held);
    if(remaining==null||remaining>5)return true;
    const spare=bot.inventory.items().filter(i=>i.name===held.name&&i.slot!==held.slot&&remainingUses(bot,i)>5)
        .sort((a,b)=>remainingUses(bot,b)-remainingUses(bot,a))[0];
    if(!spare)return false;
    await bot.equip(spare,'hand');
    return remainingUses(bot,bot.heldItem)>5&&block.canHarvest(bot.heldItem.type);
}
