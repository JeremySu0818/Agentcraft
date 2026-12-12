import test from 'node:test';
import assert from 'node:assert/strict';
import {Vec3} from 'vec3';
import {ensureMiningTool} from '../src/agent/library/durability.js';
import {frame,travel,buildPortal,scout} from '../src/agent/autonomy/expedition.js';
import {runCapability} from '../src/agent/autonomy/capabilities.js';

test('portal geometry and underground refusal',async()=>{
 const origin=new Vec3(0,73,0),f=frame(origin);
 assert.equal(f.required.length,10);assert.equal(f.opening.length,6);assert.equal(f.corners.length,4);
 assert.equal(new Set([...f.required,...f.corners,...f.opening].map(String)).size,20);
 const bot={game:{dimension:'overworld'},entity:{position:origin},blockAt:p=>p.y===72||p.y===150?{name:'stone',boundingBox:'block'}:{name:'air'}};
 assert.equal((await buildPortal({store:{mission:{}}},bot,origin,()=>assert.fail())).status,'blocked');
});
test('low mining durability swaps a matching spare or refuses the dig',async()=>{
 const held={name:'diamond_pickaxe',maxDurability:1561,durabilityUsed:1559,slot:36};
 const items=[held],bot={inventory:{items:()=>items},heldItem:held,equip:async i=>bot.heldItem=i};
 const block={canHarvest:()=>true};
 assert.equal(await ensureMiningTool(bot,block),false);
 items.push({...held,durabilityUsed:20,slot:12});
 assert.equal(await ensureMiningTool(bot,block),true);assert.equal(bot.heldItem.slot,12);
});
test('travel checks position even if a navigation tool claims success',async()=>{
 const bot={entity:{position:new Vec3(0,70,0)},game:{dimension:'overworld'},blockAt:p=>p.y===69?{name:'stone',boundingBox:'block'}:{name:'air'}};
 let calls=0;
 const result=await travel({assertCurrent(){},execute:async()=>{calls++;return 'ok';}},bot,{x:100,y:70,z:0});
 assert.equal(result.status,'blocked');assert.ok(calls>1);
 assert.equal((await scout({},bot)).status,'blocked');
});
test('reserve the last template when multiple planned upgrades remain',async()=>{
 const bot={game:{dimension:'overworld'},inventory:{slots:[{name:'netherite_upgrade_smithing_template',count:1}]},registry:{blocksByName:{smithing_table:{id:42}}},findBlock:()=>({})};
 const mission={goals:[{final:true,checks:[{item:'netherite_helmet'},{item:'netherite_boots'}]}]};
 const result=await runCapability({agent:{bot},store:{mission}},'smithUpgrade',{item:'diamond_helmet'});
 assert.equal(result.code,'reserve_template');
});
