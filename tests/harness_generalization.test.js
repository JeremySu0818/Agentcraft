import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {Vec3} from 'vec3';
import {MissionStore} from '../src/agent/autonomy/store.js';
import {MissionRuntime} from '../src/agent/autonomy/runtime.js';
import {runCapability} from '../src/agent/autonomy/capabilities.js';
import {AgentSystem} from '../src/agent/agents/system.js';

function createHarness(t, {gameMode='survival',profile={}}={}) {
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'mc-gen-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const blocks=new Map();
    const bot=Object.assign(new EventEmitter(),{
        health:20,
        food:20,
        worldIdentity:'gen-world',
        game:{dimension:'overworld',gameMode},
        entity:{position:new Vec3(0.5,64,0.5),eyeHeight:1.62,yaw:0,pitch:0},
        registry:{
            blocksByName:{
                stone:{id:1},
                smithing_table:{id:2},
                hay_block:{id:3},
                bell:{id:4},
                end_portal:{id:5},
                nether_portal:{id:6}
            }
        },
        blockAt:p=>blocks.get(p.floored().toString())||{name:p.floored().y===63?'stone':'air',stateId:p.floored().y===63?1:0,boundingBox:p.floored().y===63?'block':'empty',shapes:p.floored().y===63?[[0,0,0,1,1,1]]:[],getProperties:()=>({})},
        inventory:{slots:new Array(46).fill(null),items:()=>[],emptySlotCount:()=>36},
        getEquipmentDestSlot:slot=>({head:5,torso:6,legs:7,feet:8,hand:36,'off-hand':45}[slot]),
        modes:{isOn:()=>false},
        lookAt:async()=>{},
        dig:async()=>{}
    });
    const replies=[];
    const agent={
        name:'Builder',
        bot,
        actions:{
            executing:false,
            runAction:async(_label,fn)=>fn(),
            stop:async()=>{},
            cancelResume(){}
        },
        prompter:{cancelPending(){},profile},
        history:{add:async()=>{},save:async()=>{}},
        routeResponse:async(_s,text)=>replies.push(text)
    };
    const store=new MissionStore(root,'gen-world',{agentName:agent.name});
    return {root,bot,agent,store,replies,blocks};
}

test('creative architectural mission runs with zero inventory checks and completes via model finishMission',async t=>{
    const {store,agent,bot,blocks,replies}=createHarness(t,{gameMode:'creative'});
    store.create('Build a creative stone arch at 2,64,2 and summarize its dimensions.','Architect');
    let turn=0;
    const runtime=new MissionRuntime(agent,{
        store,
        wait:async()=>{},
        execute:async(name,args)=>{
            if(name==='placeBlockAt') {
                blocks.set(new Vec3(args.x,args.y,args.z).toString(),{name:args.type,stateId:10,boundingBox:'block',shapes:[[0,0,0,1,1,1]],getProperties:()=>({})});
                return `Placed ${args.type} at ${args.x},${args.y},${args.z}`;
            }
            return 'ok';
        },
        request:async()=>{
            turn++;
            if(turn<=3)return ['',[{name:'placeBlockAt',arguments:{type:'stone',x:2,y:63+turn,z:2}}]];
            if(turn===4)return ['',[{name:'interactBlock',arguments:{x:2,y:64,z:2,action:'dig'}}]];
            return ['',[{name:'finishMission',arguments:{report:'Built the stone arch pillar at (2,64..66,2).'}}]];
        }
    });
    // Creative mode interactBlock dig works without canHarvest
    bot.world={raycast:()=>({position:new Vec3(2,64,2),name:'stone'})};
    bot.dig=async block=>{blocks.set(block.position.toString(),{name:'air',stateId:0,boundingBox:'empty',shapes:[],getProperties:()=>({})});};

    await runtime.run(0);
    assert.equal(store.mission.status,'completed');
    assert.equal(store.mission.report,'Built the stone arch pillar at (2,64..66,2).');
    assert.deepEqual(replies,['Built the stone arch pillar at (2,64..66,2).']);
    assert.equal(Object.keys(store.mission.cooldowns).length,0);
});

test('exploration and reporting mission uses exploreStructure, messagePlayer, and completes with empty inventory',async t=>{
    const {store,agent,bot,blocks,replies}=createHarness(t);
    blocks.set('(12, 64, 5)',{name:'hay_block',stateId:20,boundingBox:'block',shapes:[[0,0,0,1,1,1]]});
    blocks.set('(14, 64, 6)',{name:'bell',stateId:21,boundingBox:'block',shapes:[[0,0,0,1,1,1]]});
    bot.findBlocks=({matching})=>{
        const hits=[];
        for(const [k,b] of blocks.entries()){
            const id=bot.registry.blocksByName[b.name]?.id;
            if(matching.includes(id)){const [x,y,z]=k.slice(1,-1).split(',').map(Number);hits.push(new Vec3(x,y,z));}
        }
        return hits;
    };
    store.create('Find a village nearby, tell me its coordinates, and finish without collecting items.','Scout');
    let turn=0;
    const runtime=new MissionRuntime(agent,{
        store,
        wait:async()=>{},
        request:async()=>{
            turn++;
            if(turn===1)return ['',[{name:'exploreStructure',arguments:{name:'village',markers:['hay_block','bell']}}]];
            if(turn===2)return ['',[{name:'messagePlayer',arguments:{message:'Found village markers near (12, 64, 5).'}}]];
            return ['',[{name:'finishMission',arguments:{report:'Village located near (12, 64, 5).'}}]];
        }
    });
    await runtime.run(0);
    assert.equal(store.mission.status,'completed');
    assert.equal(replies.length,2);
    assert.match(replies[0],/Found village markers/);
    assert.match(replies[1],/Village located/);
});

test('smithItem supports both armor trims and netherite upgrades cleanly',async t=>{
    const {store,agent,bot,blocks}=createHarness(t);
    blocks.set('(1, 64, 0)',{name:'smithing_table',stateId:30,boundingBox:'block',shapes:[[0,0,0,1,1,1]]});
    bot.findBlock=({matching})=>matching===2?{position:new Vec3(1,64,0)}:null;

    // 1) Armor trim: iron_chestplate worn in torso slot + sentry template + amethyst_shard
    let worn={name:'iron_chestplate',type:10,metadata:0,count:1,slot:6};
    let mainItems=[
        {name:'sentry_armor_trim_smithing_template',type:11,metadata:0,count:1,slot:9},
        {name:'amethyst_shard',type:12,metadata:0,count:1,slot:10}
    ];
    const syncSlots=()=>{
        bot.inventory.slots=new Array(46).fill(null);
        if(worn)bot.inventory.slots[worn.slot]=worn;
        for(const item of mainItems)bot.inventory.slots[item.slot]=item;
    };
    syncSlots();
    bot.inventory.items=()=>mainItems;
    bot.inventory.emptySlotCount=()=>36-mainItems.length;
    bot.unequip=async slot=>{
        if(slot==='torso'&&worn){mainItems.push({...worn,slot:11});worn=null;syncSlots();}
        if(slot==='head'&&worn){mainItems.push({...worn,slot:11});worn=null;syncSlots();}
    };
    bot.equip=async(item,slot)=>{
        if(slot==='torso'||slot==='head'){
            mainItems=mainItems.filter(i=>i!==item);
            worn={...item,slot:slot==='head'?5:6};
            syncSlots();
        }
    };
    bot.openBlock=async()=>{
        const winSlots=new Array(40).fill(null);
        for(let i=0;i<mainItems.length;i++)winSlots[4+i]=mainItems[i];
        const win={
            inventoryStart:4,
            selectedItem:null,
            slots:winSlots
        };
        bot.clickWindow=async(slot,mouseButton,mode)=>{
            if(slot===3&&win.slots[3]) {
                const out=win.slots[3];
                win.slots[0]=null;win.slots[1]=null;win.slots[2]=null;win.slots[3]=null;
                if(mode===0)win.selectedItem=out;
                else {mainItems=[{...out,slot:11}];syncSlots();}
                return;
            }
            if(slot<3&&win.selectedItem){win.slots[slot]=win.selectedItem;win.selectedItem=null;}
            else if(slot>=4&&win.selectedItem&&!win.slots[slot]){
                win.slots[slot]=win.selectedItem;
                mainItems=[{...win.selectedItem,slot:slot+5}];
                win.selectedItem=null;
                syncSlots();
            }
            else if(slot>=4&&win.slots[slot]){win.selectedItem=win.slots[slot];win.slots[slot]=null;}
            if(win.slots[0]?.name==='sentry_armor_trim_smithing_template'&&win.slots[1]?.name==='iron_chestplate'&&win.slots[2]?.name==='amethyst_shard') {
                win.slots[3]={name:'iron_chestplate',type:10,metadata:0,count:1};
            }
            if(win.slots[0]?.name==='netherite_upgrade_smithing_template'&&win.slots[1]?.name==='diamond_helmet'&&win.slots[2]?.name==='netherite_ingot') {
                win.slots[3]={name:'netherite_helmet',type:13,metadata:0,count:1};
            }
        };
        return win;
    };
    bot.closeWindow=()=>{};

    const runtime=new MissionRuntime(agent,{store,execute:async()=>'ok',wait:async()=>{}});
    const trimResult=await runCapability(runtime,'smithItem',{
        template:'sentry_armor_trim_smithing_template',
        base:'iron_chestplate',
        addition:'amethyst_shard'
    });
    assert.match(String(trimResult),/Verified iron_chestplate/);
    assert.equal(bot.inventory.slots[6]?.name,'iron_chestplate');
    assert.equal(mainItems.length,0);

    // 2) Diamond-to-netherite upgrade: diamond_helmet worn in head slot
    worn={name:'diamond_helmet',type:14,metadata:0,count:1,slot:5};
    mainItems=[
        {name:'netherite_upgrade_smithing_template',type:15,metadata:0,count:1,slot:9},
        {name:'netherite_ingot',type:16,metadata:0,count:1,slot:10}
    ];
    syncSlots();
    const upgradeResult=await runCapability(runtime,'smithItem',{
        template:'netherite_upgrade_smithing_template',
        base:'diamond_helmet',
        addition:'netherite_ingot'
    });
    assert.match(String(upgradeResult),/Verified netherite_helmet/);
    assert.equal(bot.inventory.slots[5]?.name,'netherite_helmet');
    assert.equal(mainItems.length,0);
});

test('prismarine-windows registers 1.20+/26.3 smithing table with 4-slot layout',async()=>{
    const {createRequire}=await import('node:module');
    const require=createRequire(import.meta.url);
    const registry=require('prismarine-registry')('26.3');
    const windows=require('prismarine-windows')(registry);
    const win=windows.createWindow(1,'minecraft:smithing','Smithing');
    assert.equal(win.inventoryStart,4);
    assert.equal(win.inventoryEnd,40);
    assert.equal(win.slots.length,40);
    assert.equal(win.craftingResultSlot,3);
});

test('prompt contains no hardcoded task, language, or verifier biases and respects profile settings',t=>{
    const {store,agent}=createHarness(t,{
        profile:{
            language:'Japanese',
            mission_instructions:'Prefer non-destructive routes when exploring caves.',
            allow_mission_commands:true
        }
    });
    store.create('Build a bridge','P');
    const runtime=new MissionRuntime(agent,{store});
    const prompt=runtime.prompt();
    assert.doesNotMatch(prompt,/Traditional Chinese|台灣繁體中文|survival agent|Keep five slots free|verifier|netherite|reviewMissionPage|verifyGoal/i);
    assert.match(prompt,/Prefer responding in Japanese/);
    assert.match(prompt,/Prefer non-destructive routes when exploring caves/);
});

test('death events record recovery context and non-consecutive read-only calls do not trigger cooldown',async t=>{
    const {store,agent}=createHarness(t);
    store.create('Explore cave','P');
    const runtime=new MissionRuntime(agent,{store,now:()=>5000});
    const system=new AgentSystem(agent);
    system.autonomy=runtime;

    await system.recordWorldEvent('You died at position x: 10.00, y: 20.00, z: 30.00 in the overworld dimension');
    assert.match(store.mission.recovery.reason,/You died/);
    assert.ok(store.state.places.some(p=>p.name==='last_death_position'));

    // 3 identical read-only surveyEnvironment calls must NOT cool down
    for(let i=0;i<3;i++) {
        const entry={name:'surveyEnvironment',args:{radius:2},result:{status:'ok',text:'{"standingHere":{"standing":true}}'},state:{dimension:'overworld',position:{x:0,y:64,z:0},inventory:{}}};
        store.mission.recent.push(entry);
        runtime.trackFailure(entry);
    }
    assert.equal(store.mission.cooldowns.surveyEnvironment,undefined);

    // 3 consecutive identical action calls with zero spatial/inventory/position change DO cool down
    for(let i=0;i<3;i++) {
        const entry={name:'travelToLocation',args:{name:'far'},result:{status:'ok',text:'No progress',spatial:{changedCells:[],observedBlockUpdates:[]}},state:{dimension:'overworld',position:{x:0,y:64,z:0},inventory:{}}};
        store.mission.recent.push(entry);
        runtime.trackFailure(entry);
    }
    assert.ok(store.mission.cooldowns.travelToLocation.until>5000);
});
