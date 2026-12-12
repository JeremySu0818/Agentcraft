import test from 'node:test';
import assert from 'node:assert/strict';
import {Vec3} from 'vec3';
import {ensureMiningTool} from '../src/agent/library/durability.js';
import {frame,travel,buildPortal,exploreStructure} from '../src/agent/autonomy/expedition.js';

test('portal geometry and explicitly requested sky restriction',async()=>{
    const origin=new Vec3(0,73,0),f=frame(origin);
    assert.equal(f.required.length,10);assert.equal(f.opening.length,6);assert.equal(f.corners.length,4);
    assert.equal(new Set([...f.required,...f.corners,...f.opening].map(String)).size,20);
    const bot={game:{dimension:'overworld'},entity:{position:origin},blockAt:p=>p.y===72||p.y===150?{name:'stone',boundingBox:'block'}:{name:'air'}};
    assert.equal((await buildPortal({store:{state:{portalBuilds:[]},mission:{}}},bot,{...origin,requireSky:true},()=>assert.fail())).status,'blocked');
});

test('low mining durability swaps a matching spare at 1 use or allows mining with 3 uses left when no spare exists',async()=>{
    const almostBroken={name:'diamond_pickaxe',maxDurability:1561,durabilityUsed:1560,slot:36};
    const items=[almostBroken],bot={inventory:{items:()=>items},heldItem:almostBroken,equip:async i=>bot.heldItem=i};
    const block={canHarvest:()=>true};
    // 1 use remaining is usable when no spare exists
    assert.equal(await ensureMiningTool(bot,block),true);
    // 3 uses remaining does not block without a spare
    almostBroken.durabilityUsed=1558;
    assert.equal(await ensureMiningTool(bot,block),true);
    // 0 uses remaining refuses when no spare exists
    almostBroken.durabilityUsed=1561;
    assert.equal(await ensureMiningTool(bot,block),false);
    // Healthier spare swaps in at 1 remaining use
    almostBroken.durabilityUsed=1560;
    items.push({...almostBroken,durabilityUsed:20,slot:12});
    assert.equal(await ensureMiningTool(bot,block),true);assert.equal(bot.heldItem.slot,12);
});

test('travel checks position even if a navigation tool claims success',async()=>{
    const bot={entity:{position:new Vec3(0,70,0)},game:{dimension:'overworld'},blockAt:p=>p.y===69?{name:'stone',boundingBox:'block'}:{name:'air'}};
    let calls=0;
    const result=await travel({assertCurrent(){},execute:async()=>{calls++;return 'ok';}},bot,{x:100,y:70,z:0});
    assert.equal(result.status,'blocked');assert.ok(calls>1);
});

test('exploreStructure finds multi-marker clusters in Overworld and Nether and explores outward when absent',async()=>{
    const blocks=new Map([
        ['(10, 64, 10)','hay_block'],
        ['(12, 64, 11)','bell'],
        ['(-30, 64, -30)','hay_block'],
    ]);
    const bot={
        entity:{position:new Vec3(0,64,0)},
        game:{dimension:'overworld'},
        registry:{blocksByName:{hay_block:{id:1},bell:{id:2},nether_bricks:{id:3}}},
        blockAt:p=>blocks.has(p.toString())?{name:blocks.get(p.toString()),boundingBox:'block'}:{name:'air'},
        findBlocks:({matching})=>{
            const out=[];
            for(const [k,name] of blocks.entries()) {
                const id=bot.registry.blocksByName[name]?.id;
                if(matching.includes(id)){const [x,y,z]=k.slice(1,-1).split(',').map(Number);out.push(new Vec3(x,y,z));}
            }
            return out;
        }
    };
    const remembered=[];
    const runtime={assertCurrent(){},store:{state:{explored:[]},save(){}}};
    const village=JSON.parse(await exploreStructure(runtime,bot,{name:'village',markers:['hay_block','bell']},p=>remembered.push(p)));
    assert.equal(village.confirmed,false);
    assert.equal(village.name,'village');
    assert.equal(village.candidates[0].matchedMarkers.length,2);
    assert.equal(remembered[0].kind,'candidate');

    // When markers are absent in Nether, explores outward from current position
    bot.game.dimension='the_nether';
    blocks.clear();
    const nether=await exploreStructure(runtime,bot,{name:'nether_fortress',markers:['nether_bricks']},p=>remembered.push(p));
    assert.equal(nether.status,'blocked');
    assert.equal(runtime.store.state.explored[0].block,'structure:nether_fortress');
});
