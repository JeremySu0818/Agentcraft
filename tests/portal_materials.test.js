import test from 'node:test';
import assert from 'node:assert/strict';
import {provisionPortal} from '../src/agent/autonomy/portal_materials.js';
import {capabilityTools} from '../src/agent/autonomy/capabilities.js';
function fixture(items){
 const bot={game:{dimension:'overworld'},inventory:{items:()=>items},entity:{}};
 const calls=[];
 const runtime={store:{save(){}},agent:{blocked_actions:[]},execute:async(name,args)=>{calls.push({name,args});return 'missing materials';}};
 return {bot,runtime,calls};
}
test('provisioning stays inside buildPortal and avoids crafting an unneeded pickaxe',async()=>{
 assert.equal(capabilityTools.some(t=>t.function.name==='collectObsidian'),false);
 const {bot,runtime,calls}=fixture([{name:'obsidian',count:10},{name:'cobblestone',count:4},{name:'flint_and_steel',count:1}]);
 const result=await provisionPortal(runtime,bot,{obsidian:10,cornerCount:4,excluded:new Set()});
 assert.equal(result.status,'ok');assert.deepEqual(calls,[]);
});
test('missing harvesting equipment reports an actionable prerequisite without changing goals',async()=>{
 const {bot,runtime,calls}=fixture([{name:'flint_and_steel',count:1}]);
 const result=await provisionPortal(runtime,bot,{obsidian:10,cornerCount:4,excluded:new Set()});
 assert.equal(result.code,'portal_material');assert.match(result.text,/pickaxe/);
 assert.deepEqual(calls,[{name:'craftRecipe',args:{recipe_name:'diamond_pickaxe',num:1}}]);
});
