// Isolated vanilla 26.3 smoke. --live-model uses the configured endpoint; default
// scripted replies exercise actual game tools without model cost.
import {withInventory} from '../../src/agent/autonomy/inventory.js';
import fs from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {vanillaFixture,delay,waitFor} from './vanilla_fixture.js';
import rootSettings from '../../settings.js';
import {setSettings} from '../../src/agent/settings.js';
import {MissionRuntime} from '../../src/agent/autonomy/runtime.js';
import {MissionStore,observation} from '../../src/agent/autonomy/store.js';
import {runCapability} from '../../src/agent/autonomy/capabilities.js';
import {GPT} from '../../src/models/gpt.js';
import {sendToolRequest} from '../../src/models/_tool_request.js';
const live=process.argv.includes('--live-model'),name='MissionSmoke',results=[];
const fixture=await vanillaFixture(Number(process.env.MC_TEST_PORT||55928));let bot,runtime;
try {
    setSettings({...rootSettings,building_tools:true,host:'127.0.0.1',port:fixture.port,minecraft_version:process.env.MC_TEST_VERSION||'26.3',auth:'offline',world_id:'mission-fixture',tool_narration:'none'});
    const {initBot}=await import('../../src/utils/mcdata.js');
    const {ActionManager}=await import('../../src/agent/action_manager.js');
    bot=initBot(name);bot.on('error',e=>console.error('bot',e));await once(bot,'spawn');
    bot.modes={pause(){},unpause(){},isOn:()=>false,flushBehaviorLog:()=>''};
    const agent={name,bot,blocked_actions:[],prompter:{profile:{},cancelPending(){}},self_prompter:{handleUserPromptedCmd(){}},
        clearBotLogs(){bot.output='';bot.interrupt_code=false;},requestInterrupt(){bot.interrupt_code=true;bot.stopDigging();bot.pathfinder.setGoal(null);bot.clearControlStates();},
        routeResponse:async(source,text)=>console.log('REPLY',text)};
    agent.actions=new ActionManager(agent);bot.on('physicsTick',()=>agent.actions.progress.observe(bot));
    bot.on('mining_progress',({message})=>agent.actions.reportProgress(message));
    await fixture.command('forceload add -16 -16 16 16');await delay(1000);
    await fixture.command('fill -12 69 -12 12 69 12 stone');await fixture.command('fill -12 70 -12 12 78 12 air');
    await fixture.command(`tp ${name} .5 70 .5`);await fixture.command(`give ${name} iron_axe`);await fixture.command('fill 2 70 0 2 72 0 oak_log');
    const profile=JSON.parse(fs.readFileSync('andy.json','utf8'));
    const model=new GPT(profile.model.model,profile.model.url,{max_tokens:4096});
    const store=new MissionStore(path.join(fixture.dir,'missions'),'fixture',{agentName:name});
    const original='Mine at least two oak logs by hand and keep them in your inventory. Do not use MC commands to spawn items.';
    store.create(original,'Player');let turn=0;
    const call=(name,args={})=>['',[{name,arguments:args}]];
    const replies=[
        call('readMission',{page:1}),
        call('setMissionPlan',{steps_json:JSON.stringify([{id:'logs',description:'Mine two oak logs and keep them',status:'in_progress'}])}),
        call('collectBlocks',{type:'oak_log',num:2}),
        call('updateMissionPlan',{steps_json:JSON.stringify([{id:'logs',status:'completed'}])}),
        call('finishMission',{report:'Mined 2 oak_log blocks by hand and retained them in inventory.'})
    ];
    runtime=new MissionRuntime(agent,{store,request:async(history,prompt,tools,role)=>{
        if(live)return sendToolRequest(model,history,prompt,tools,null,{signal:AbortSignal.timeout(60000)});
        assert.notEqual(role,'mission_verifier');
        assert.ok(turn<replies.length,'Unexpected extra model turn');return replies[turn++];
    }});
    const started=Date.now();const timer=setInterval(()=>runtime.tick(),300);
    try {runtime.pump();await waitFor(()=>store.mission.status==='completed',live?300000:90000,()=>JSON.stringify({mission:store.mission,lastServerLog:fixture.log.slice(-500)}));}finally{clearInterval(timer);}
    assert.ok(observation(bot).inventory.oak_log>=2);results.push({name:live?'real Qwen autonomous mission':'scripted autonomous physical mining',status:'passed',durationMs:Date.now()-started,requests:store.mission.requests});
    console.log(JSON.stringify(results.at(-1)));
    runtime.close();

    // Smithing table on 26.3: both armor trim and diamond-to-netherite upgrade.
    await fixture.command(`clear ${name}`);await fixture.command(`tp ${name} .5 70 .5`);await fixture.command('setblock 1 70 1 smithing_table');
    for(const item of ['iron_chestplate','sentry_armor_trim_smithing_template','amethyst_shard'])await fixture.command(`give ${name} ${item}`);
    runtime=new MissionRuntime(agent,{store});
    await delay(300);
    await bot.equip(bot.inventory.items().find(i=>i.name==='iron_chestplate'),'torso');
    const trim=await runCapability(runtime,'smithItem',{template:'sentry_armor_trim_smithing_template',base:'iron_chestplate',addition:'amethyst_shard'});
    assert.match(String(trim?.text??trim),/Verified iron_chestplate/,JSON.stringify(trim));
    assert.equal(observation(bot).equipped.torso,'iron_chestplate');
    assert.equal(observation(bot).inventory.sentry_armor_trim_smithing_template||0,0);
    assert.equal(observation(bot).inventory.amethyst_shard||0,0);
    results.push({name:'physical armor trim smithing on 26.3',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command(`clear ${name}`);
    for(const item of ['diamond_helmet','netherite_ingot','netherite_upgrade_smithing_template'])await fixture.command(`give ${name} ${item}`);
    await delay(300);
    await bot.equip(bot.inventory.items().find(i=>i.name==='diamond_helmet'),'head');
    const smith=await runCapability(runtime,'smithItem',{template:'netherite_upgrade_smithing_template',base:'diamond_helmet',addition:'netherite_ingot'});
    assert.match(String(smith),/Verified netherite_helmet/,String(smith));
    assert.equal(observation(bot).equipped.head,'netherite_helmet');
    results.push({name:'physical netherite upgrade smithing on 26.3',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    // Explicit inventory storage works even when >5 slots are free, and records chest contents.
    await fixture.command(`clear ${name}`);
    await fixture.command('setblock 1 70 -1 chest');await fixture.command(`give ${name} diamond 3`);await fixture.command(`give ${name} cobblestone 128`);await delay(500);
    const inv=await runCapability(runtime,'manageInventory',{items:['cobblestone']});
    assert.equal(inv.status,'ok',JSON.stringify(inv));
    assert.ok(bot.inventory.items().some(i=>i.name==='diamond'&&i.count===3));
    assert.equal(observation(bot).inventory.cobblestone||0,0);
    assert.ok(store.state.places.some(p=>p.kind==='storage'&&p.contents.some(i=>i.name==='cobblestone')));
    results.push({name:'explicit chest storage preserves unselected items and records chest',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command('kill @e[type=item]');
    await fixture.command('setblock 1 70 -1 air');
    await fixture.command(`clear ${name}`);
    await fixture.command(`give ${name} netherrack 2304`);
    await delay(300);
    const decision=await runCapability(runtime,'manageInventory',{items:[]});
    assert.equal(decision.code,'inventory_decision');
    assert.equal(observation(bot).inventory.netherrack,2304);
    results.push({name:'manageInventory without item selection returns inventory_decision',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command('kill @e[type=item]');
    await fixture.command('setblock -1 70 1 crafting_table');
    await fixture.command(`clear ${name}`);
    await fixture.command(`give ${name} oak_planks 8`);
    await fixture.command(`give ${name} iron_ingot 128`);
    await delay(300);
    const overflow=await runCapability(runtime,'manageInventory',{items:['iron_ingot']});
    assert.equal(overflow.status,'ok',JSON.stringify(overflow));
    assert.ok(store.state.places.some(p=>p.kind==='storage'&&p.contents.some(i=>i.name==='iron_ingot')));
    results.push({name:'automatic chest crafting and storage',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command(`clear ${name}`);
    await fixture.command(`tp ${name} .5 70 .5`);
    const recovered=await withInventory(runtime,'craftRecipe',{recipe_name:'diamond',num:1},async()=>{
        await fixture.command('summon item 3 70 0 {Item:{id:"minecraft:diamond",count:9}}');
        await delay(400);
        return 'Simulated missing output';
    });
    assert.equal(recovered.status,'ok',recovered.text);
    assert.equal(observation(bot).inventory.diamond,9);
    results.push({name:'physical pickup recovery of missed drop',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    // Smelting: both building material (stone -> smooth_stone) and ancient_debris -> netherite_scrap.
    await fixture.command(`clear ${name}`);
    await fixture.command(`tp ${name} .5 70 .5`);
    await fixture.command('setblock -1 70 -1 furnace');
    await fixture.command(`give ${name} stone 1`);
    await fixture.command(`give ${name} coal 2`);
    await delay(300);
    const smooth=await runtime.guardedTool('smeltItem',{item_name:'stone',num:1},runtime.generation);
    assert.equal(smooth.status,'ok',smooth.text);
    assert.equal(observation(bot).inventory.smooth_stone,1);
    await fixture.command(`give ${name} ancient_debris 1`);
    await delay(300);
    const smelted=await runtime.guardedTool('smeltItem',{item_name:'ancient_debris',num:1},runtime.generation);
    assert.equal(smelted.status,'ok',smelted.text);
    assert.equal(observation(bot).inventory.netherite_scrap,1);
    results.push({name:'physical smelting of building blocks and ores',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command(`op ${name}`);
    const commandResult=await runCapability(runtime,'minecraftCommand',{command:'/time query daytime'});
    assert.equal(commandResult.status,'ok',commandResult.text);assert.match(commandResult.text,/time|daytime/i);
    results.push({name:'MC command executes with server permission and confirmation',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command(`clear ${name}`);
    await fixture.command(`tp ${name} .5 70 .5`);
    for(const item of ['netherite_upgrade_smithing_template','diamond 7','netherrack'])await fixture.command(`give ${name} ${item}`);
    await delay(300);
    const duplicate=await runtime.guardedTool('craftRecipe',{recipe_name:'netherite_upgrade_smithing_template',num:1},runtime.generation);
    assert.equal(duplicate.status,'ok',duplicate.text);
    assert.equal(observation(bot).inventory.netherite_upgrade_smithing_template,2);
    results.push({name:'template duplication net gain',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command('fill -42 69 -5 -8 69 -1 stone');
    await fixture.command(`tp ${name} -38.5 70 -2.5`);
    await delay(500);
    const target={x:6,y:70,z:-2};
    const first=await runtime.guardedTool('travelRoute',target,runtime.generation);
    assert.equal(first.status,'partial',JSON.stringify(first));
    const second=await runtime.guardedTool('travelRoute',target,runtime.generation);
    assert.match(second.text??String(second),/Reached|Within/,JSON.stringify(second));
    results.push({name:'multi-segment surface navigation',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command(`tp ${name} 6.5 70 -1.5`);
    for(const item of ['obsidian 10','cobblestone 4','flint_and_steel'])await fixture.command(`give ${name} ${item}`);
    await delay(300);
    const inspection=JSON.parse(await runCapability(runtime,'surveyEnvironment',{radius:3}));
    assert.equal(inspection.standingHere.standing,true);
    assert.ok(inspection.localWalkable.length>0);
    const preview=JSON.parse(await runCapability(runtime,'previewRoute',{x:6,y:70,z:-2}));
    assert.equal(preview.computedOnly,true);
    assert.ok(['success','partial'].includes(preview.status));
    results.push({name:'text terrain and bounded route preview',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    // Overworld structure exploration with staged village markers.
    await fixture.command('setblock 10 70 -2 hay_block');
    await fixture.command('setblock 11 70 -2 bell');
    await delay(300);
    const village=JSON.parse((await runtime.guardedTool('exploreStructure',{name:'village',markers:['hay_block','bell']},runtime.generation)).text);
    assert.equal(village.confirmed,false);
    assert.equal(village.name,'village');
    assert.ok(village.candidates[0].matchedMarkers.length===2);
    results.push({name:'Overworld exploreStructure multi-marker detection',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    const built=await runtime.guardedTool('buildPortal',{x:5,y:70,z:0,requireSky:true},runtime.generation);
    assert.match(built.text??String(built),/Verified 10/,JSON.stringify(built));
    results.push({name:'physical surface portal construction and ignition',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command('fill -10 69 -8 -3 69 2 stone');
    await fixture.command('fill -10 77 -8 -3 77 2 stone');
    await fixture.command(`tp ${name} -8.5 70 -5.5`);
    await fixture.command(`give ${name} obsidian 10`);
    await fixture.command(`give ${name} cobblestone 4`);
    // A partial frame left by an earlier session. Axis Z, underground under a roof.
    for(const z of [-6,-5,-4,-3])await fixture.command(`setblock -7 70 ${z} ${z===-6||z===-3?'cobblestone':'obsidian'}`);
    const resumed=await runtime.guardedTool('buildPortal',{x:-7,y:70,z:-6,axis:'z',requireSky:false},runtime.generation);
    assert.match(resumed.text??String(resumed),/Verified 10/,JSON.stringify(resumed));
    assert.ok(store.state.portalBuilds.some(j=>j.axis==='z'&&j.status==='complete'));
    results.push({name:'rotated underground portal resumes partial frame',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    await fixture.command(`tp ${name} 6.5 70 -1.5`);
    const portal=await runtime.guardedTool('enterPortal',{},runtime.generation);
    assert.match(portal.text??String(portal),/Verified dimension change/);assert.notEqual(bot.game.dimension,'overworld');
    assert.ok(store.state.places.some(p=>p.kind==='portal'&&p.dimension==='overworld'));
    assert.ok(store.state.places.some(p=>p.kind==='portal'&&p.dimension===bot.game.dimension));
    results.push({name:'physical nether portal and dimension-tagged return memory',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    for(const [offset,block] of [[4,'gilded_blackstone'],[5,'chest'],[6,'gold_block']])
        await fixture.command(`execute at ${name} run setblock ~${offset} ~ ~ ${block}`);
    await delay(400);
    const survey=JSON.parse((await runtime.guardedTool('exploreStructure',{name:'bastion',markers:['polished_blackstone_bricks','gilded_blackstone','gold_block','chest']},runtime.generation)).text);
    assert.equal(survey.confirmed,false);assert.ok(survey.candidates.some(c=>['chest','gilded_blackstone','gold_block'].includes(c.block)));
    results.push({name:'Nether exploreStructure detection using staged markers',status:'passed'});console.log(JSON.stringify(results.at(-1)));

    const restored=new MissionStore(path.join(fixture.dir,'missions'),'fixture');assert.equal(restored.raw(),original);assert.equal(restored.mission.status,'completed');
    console.log(JSON.stringify({status:'passed',results,dir:fixture.dir}));
} catch(error){console.error(error);results.push({status:'failed',error:error.stack});process.exitCode=1;}
finally{runtime?.close();bot?.quit();await fixture.stop();fs.writeFileSync(path.join(fixture.dir,'autonomy-results.json'),JSON.stringify(results,null,2));}
