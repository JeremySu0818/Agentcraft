export function remainingUses(bot,item) {
    const max=item?.maxDurability||bot.registry?.itemsByName?.[item?.name]?.maxDurability;
    return max?Math.max(0,max-(item.durabilityUsed??item.damage??0)):null;
}
export async function ensureMiningTool(bot,block,{minRemaining=1,swapAt=1}={}) {
    const held=bot.heldItem,remaining=remainingUses(bot,held);
    if(remaining==null||remaining>swapAt)return true;
    const spare=bot.inventory.items().filter(i=>i.name===held.name&&i.slot!==held.slot&&remainingUses(bot,i)>remaining)
        .sort((a,b)=>remainingUses(bot,b)-remainingUses(bot,a))[0];
    if(spare) {
        await bot.equip(spare,'hand');
        const nextRemaining=remainingUses(bot,bot.heldItem);
        return (nextRemaining==null||nextRemaining>=minRemaining)&&block.canHarvest(bot.heldItem.type);
    }
    return remaining>=minRemaining;
}
