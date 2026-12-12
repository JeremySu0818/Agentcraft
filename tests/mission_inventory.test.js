import test from 'node:test';
import assert from 'node:assert/strict';
import {manage,withInventory} from '../src/agent/autonomy/inventory.js';

function fixture(){
    const items=[];
    const bot={game:{dimension:'overworld'},registry:{blocksByName:{}},findBlocks:()=>[],
        inventory:{items:()=>items,emptySlotCount:()=>36-items.length},
        tossStack:async item=>items.splice(items.indexOf(item),1)};
    const mission={goals:[{checks:[{type:'inventory',item:'dirt'}]}],protectedItems:['granite']};
    const runtime={agent:{bot},store:{mission,journal(){}},wait:async()=>{}};
    function add(name,num=1){while(num-->0)items.push({name,count:64,stackSize:64});}
    return {bot,runtime,items,add};
}

test('only spare common stacks are discarded, preserving mission resources and one stack',async()=>{
    const {runtime,items,bot,add}=fixture();
    add('diamond',10);add('granite',7);add('dirt',10);add('cobblestone',9);
    await manage(runtime,bot);
    assert.equal(items.length,31);
    assert.equal(items.filter(i=>i.name==='cobblestone').length,4);
    assert.equal(items.filter(i=>i.name==='dirt').length,10);
    assert.equal(items.filter(i=>i.name==='granite').length,7);
});
test('model discard cannot bypass reservations',async()=>{
    const {runtime,add}=fixture();
    for(const item_name of ['diamond','netherite_scrap','netherite_ingot','ancient_debris','diamond_pickaxe','obsidian','netherite_upgrade_smithing_template','granite','dirt','cobblestone']) {
        add(item_name);
        const result=await withInventory(runtime,'discard',{item_name,num:1},()=>assert.fail());
        assert.equal(result.code,'protected_item');
    }
});
test('preflight runs before mining, exploration, chest, furnace and crafting tools',async()=>{
    const {runtime,add}=fixture();add('diamond',36);
    for(const name of ['collectBlocks','digDown','exploreResource','craftRecipe','smeltItem','takeFromChest','viewChest','clearFurnace','smithUpgrade']) {
        const order=[];
        await withInventory(runtime,name,{item_name:'raw_iron',recipe_name:'stick',type:'stone'},()=>order.push('action'),()=>{order.push('sort');return 'blocked';});
        assert.equal(order[0],'sort',name);
        if(name!=='viewChest')assert.equal(order.length,1);
    }
});
test('unrelated pickups cannot confirm mining, smelting or crafting',async()=>{
    const {runtime,add}=fixture();
    for(const name of ['collectBlocks','craftRecipe','smeltItem','takeFromChest']) {
        const result=await withInventory(runtime,name,{type:'diamond_ore',recipe_name:'stick',item_name:'ancient_debris'},()=>{add('apple');return 'ok';});
        assert.equal(result.code,'pickup_unverified');
    }
    const result=await withInventory(runtime,'smeltItem',{item_name:'ancient_debris'},()=>{add('netherite_scrap');return 'ok';});
    assert.equal(result.status,'ok');
});
test('a single recovered diamond does not prove a nine-diamond recipe',async()=>{
    const {runtime,bot,items}=fixture();
    bot.registry.itemsByName={diamond:{id:100,stackSize:64}};
    bot.registry.recipes={100:[{result:{count:9}}]};
    const result=await withInventory(runtime,'craftRecipe',{recipe_name:'diamond',num:1},()=>{
        items.push({name:'diamond',count:1});return 'crafted';
    });
    assert.equal(result.status,'partial');
});
