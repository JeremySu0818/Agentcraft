import test from 'node:test';
import assert from 'node:assert/strict';
import {Vec3} from 'vec3';
import {expected,manage,withInventory} from '../src/agent/autonomy/inventory.js';
import {isSmeltable} from '../src/utils/mcdata.js';

function fixture({gameMode='survival'}={}){
    const items=[];
    const blocks=new Map();
    const bot={
        game:{dimension:'overworld',gameMode},
        entity:{position:new Vec3(0,64,0)},
        registry:{blocksByName:{chest:{id:54}},itemsByName:{}},
        blockAt:p=>blocks.get(p.toString())||null,
        findBlocks:({matching})=>[...blocks.entries()].filter(([,b])=>matching.includes(b.id)).map(([k])=>{
            const [x,y,z]=k.slice(1,-1).split(',').map(Number);return new Vec3(x,y,z);
        }),
        openContainer:async pos=>{
            const slots=new Array(63).fill(null);
            const syncWindow=()=>{
                for(let i=27;i<63;i++)slots[i]=items[i-27]||null;
            };
            syncWindow();
            return {
                inventoryStart:27,
                inventoryEnd:63,
                slots,
                deposit:async(type,_meta,count)=>{
                    let left=count;
                    for(let i=0;i<items.length&&left>0;) {
                        if(items[i].type===type){
                            const take=Math.min(items[i].count,left);
                            items[i].count-=take;left-=take;
                            if(items[i].count===0)items.splice(i,1);
                            else i++;
                        } else i++;
                    }
                    syncWindow();
                },
                close(){}
            };
        },
        inventory:{items:()=>items,emptySlotCount:()=>36-items.length},
        tossStack:async item=>items.splice(items.indexOf(item),1)
    };
    const places=[];
    const runtime={agent:{bot},store:{state:{places},mission:{},journal(){},save(){}},execute:async()=>'ok',wait:async()=>{}};
    function add(name,num=1,count=64){while(num-->0)items.push({name,type:name,metadata:0,count,stackSize:64});}
    return {bot,runtime,items,blocks,places,add};
}

test('inventory maintenance requests a model decision and never discards by itself',async()=>{
    const {runtime,items,bot,add}=fixture();
    add('diamond',10);add('granite',7);add('dirt',10);add('tuff',9);
    const result=await manage(runtime,bot);
    assert.equal(items.length,36);assert.equal(result.code,'inventory_decision');
});

test('manageInventory stores selected items even when 5 or more slots are free',async()=>{
    const {runtime,bot,items,blocks,places,add}=fixture();
    blocks.set('(1, 64, 0)',{id:54,name:'chest'});
    add('cobblestone',2);
    assert.ok(bot.inventory.emptySlotCount()>=5);
    const result=await manage(runtime,bot,{items:['cobblestone']});
    assert.equal(result.status,'ok');
    assert.equal(items.length,0);
    assert.equal(runtime.store.state.places.length,1);
});

test('manageInventory respects targetFreeSlots and craftChest=false',async()=>{
    const {runtime,bot,items,blocks,add}=fixture();
    blocks.set('(1, 64, 0)',{id:54,name:'chest'});
    add('dirt',4);
    const result=await manage(runtime,bot,{items:['dirt'],targetFreeSlots:34});
    assert.equal(result.status,'ok');
    assert.equal(bot.inventory.emptySlotCount(),34);
    assert.equal(items.length,2);

    const noChest=fixture();
    noChest.add('dirt',1);
    const blocked=await manage(noChest.runtime,noChest.bot,{items:['dirt'],craftChest:false});
    assert.equal(blocked.status,'blocked');
});

test('discard accepts model decisions even for rare items, tools, and small stacks',async()=>{
    const {runtime,add}=fixture();
    for(const item_name of ['diamond','netherite_scrap','netherite_ingot','ancient_debris','diamond_pickaxe','obsidian','netherite_upgrade_smithing_template','granite','dirt','cobblestone','tuff']) {
        add(item_name);
        let executed=false;
        const result=await withInventory(runtime,'discard',{item_name,num:1},()=>{executed=true;return 'discarded';});
        assert.ok(executed,item_name);assert.equal(result,'discarded');
    }
});

test('preflight allows actions when 2 slots are free and only blocks when 0 capacity exists',async()=>{
    const {runtime,add}=fixture();
    add('cobblestone',34);
    const ran=await withInventory(runtime,'collectBlocks',{type:'stone',num:1},()=>{add('cobblestone',1,1);return 'ok';});
    assert.equal(ran.status,'ok');

    add('cobblestone',1); // now 36 slots full, and target cobblestone stack in fixture is already full (64)
    const blocked=await withInventory(runtime,'collectBlocks',{type:'oak_log',num:1},()=>assert.fail('should block with 0 capacity'));
    assert.equal(blocked.status,'blocked');
    assert.equal(blocked.code,'inventory_full');
});

test('creative mode skips survival inventory preflight and drop verification',async()=>{
    const {runtime,add}=fixture({gameMode:'creative'});
    add('stone',36);
    let executed=false;
    const result=await withInventory(runtime,'collectBlocks',{type:'oak_log',num:1},()=>{executed=true;return 'ok';});
    assert.equal(executed,true);
    assert.equal(result,'ok');
});

test('partial-stack pickup works when emptySlotCount is 0',async()=>{
    const {runtime,items,add}=fixture();
    add('oak_log',35);
    add('oak_log',1,10); // 1 partial stack with room for 54 more
    const result=await withInventory(runtime,'collectBlocks',{type:'oak_log',num:2},()=>{items[35].count+=2;return 'ok';});
    assert.equal(result.status,'ok');
});

test('unrelated pickups cannot confirm mining, smelting or crafting',async()=>{
    const {runtime,add}=fixture();
    for(const name of ['collectBlocks','craftRecipe','smeltItem','takeFromChest']) {
        const result=await withInventory(runtime,name,{type:'diamond_ore',recipe_name:'stick',item_name:'ancient_debris'},()=>{add('apple');return 'ok';});
        assert.equal(result.code,'pickup_unverified');
    }
});

test('expected smelting outputs cover building, food, ore, and unknown items without inventing cooked_*',()=>{
    const {bot}=fixture();
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'stone'}),['smooth_stone']);
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'sand'}),['glass']);
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'clay_ball'}),['brick']);
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'red_terracotta'}),['red_glazed_terracotta']);
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'beef'}),['cooked_beef']);
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'ancient_debris'}),['netherite_scrap']);
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'oak_log'}),['charcoal']);
    assert.deepEqual(expected(bot,'smeltItem',{item_name:'custom_mod_item'}),[]);
    assert.equal(isSmeltable('stone'),true);
    assert.equal(isSmeltable('iron_ingot'),false);
    assert.equal(isSmeltable('golden_apple'),false);
    assert.equal(isSmeltable('iron_sword'),true);
    assert.equal(isSmeltable('red_terracotta'),true);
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
