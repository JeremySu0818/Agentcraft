import test from 'node:test';
import assert from 'node:assert/strict';
import {provisionPortal} from '../src/agent/autonomy/portal_materials.js';
import {capabilityTools} from '../src/agent/autonomy/capabilities.js';

function fixture(items,{gameMode='survival'}={}){
    const bot={
        game:{dimension:'overworld',gameMode},
        inventory:{items:()=>items,emptySlotCount:()=>36-items.length},
        entity:{}
    };
    const calls=[];
    const runtime={store:{save(){},journal(){}},agent:{blocked_actions:[]},execute:async(name,args)=>{calls.push({name,args});return 'missing materials';}};
    return {bot,runtime,calls};
}

test('provisioning stays inside buildPortal, skips in creative mode, and avoids crafting an unneeded pickaxe',async()=>{
    assert.equal(capabilityTools.some(t=>t.function.name==='collectObsidian'),false);
    const {bot,runtime,calls}=fixture([{name:'obsidian',count:10},{name:'cobblestone',count:4},{name:'flint_and_steel',count:1}]);
    const result=await provisionPortal(runtime,bot,{obsidian:10,cornerCount:4,excluded:new Set()});
    assert.equal(result.status,'ok');assert.deepEqual(calls,[]);

    const creative=fixture([],{gameMode:'creative'});
    const creativeResult=await provisionPortal(creative.runtime,creative.bot,{obsidian:10,cornerCount:4,excluded:new Set()});
    assert.equal(creativeResult.status,'ok');assert.deepEqual(creative.calls,[]);
});

test('low-durability pickaxe (3 uses) is usable without artificial 5-use cutoff',async()=>{
    const {bot,runtime,calls}=fixture([
        {name:'flint_and_steel',count:1},
        {name:'diamond_pickaxe',maxDurability:1561,durabilityUsed:1558,slot:0,count:1}
    ]);
    // No obsidian blocks in mock findBlocks -> exits loop after checking pickaxe usability without crafting a new pickaxe
    bot.registry={blocksByName:{}};
    bot.findBlocks=()=>[];
    const result=await provisionPortal(runtime,bot,{obsidian:10,cornerCount:4,excluded:new Set()});
    assert.equal(result.code,'portal_material');
    assert.match(result.text,/Need 10 more obsidian/);
    assert.deepEqual(calls,[]);
});

test('missing harvesting equipment reports an actionable prerequisite without changing plan',async()=>{
    const {bot,runtime,calls}=fixture([{name:'flint_and_steel',count:1}]);
    const result=await provisionPortal(runtime,bot,{obsidian:10,cornerCount:4,excluded:new Set()});
    assert.equal(result.code,'portal_material');assert.match(result.text,/pickaxe/);
    assert.deepEqual(calls,[{name:'craftRecipe',args:{recipe_name:'diamond_pickaxe',num:1}}]);
});
