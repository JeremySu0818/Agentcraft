import {once} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {vanillaFixture,delay} from './vanilla_fixture.js';
import cfg from '../../settings.js';
import {setSettings} from '../../src/agent/settings.js';
import {MissionStore} from '../../src/agent/autonomy/store.js';
import {MissionRuntime} from '../../src/agent/autonomy/runtime.js';
import {frame} from '../../src/agent/autonomy/expedition.js';
import {Vec3} from 'vec3';
const fixture=await vanillaFixture(55932),name='PortalMaterials',results=[];
let bot,runtime;
try{
 setSettings({...cfg,building_tools:true,host:'127.0.0.1',port:fixture.port,auth:'offline'});
 const {initBot}=await import('../../src/utils/mcdata.js');
 const {ActionManager}=await import('../../src/agent/action_manager.js');
 bot=initBot(name);await once(bot,'spawn');
 bot.modes={pause(){},unpause(){},isOn:()=>false,flushBehaviorLog:()=>''};
 const agent={name,bot,blocked_actions:[],prompter:{profile:{building_tools:true},cancelPending(){}},
 self_prompter:{handleUserPromptedCmd(){}},clearBotLogs(){bot.output='';bot.interrupt_code=false;},
 requestInterrupt(){bot.interrupt_code=true;bot.stopDigging();bot.pathfinder.setGoal(null);bot.clearControlStates();}};
 agent.actions=new ActionManager(agent);bot.on('physicsTick',()=>agent.actions.progress.observe(bot));
 const store=new MissionStore(path.join(fixture.dir,'missions'),'fixture');store.create('建造傳送門','Player');
 runtime=new MissionRuntime(agent,{store});
 await fixture.command('forceload add -16 -16 48 16');await delay(500);
 await fixture.command('fill -12 68 -12 36 69 12 stone');
 await fixture.command('fill -12 70 -12 36 78 12 air');
 await fixture.command(`tp ${name} 6.5 70 -2.5`);
 for(const item of ['obsidian 9','cobblestone 4','diamond_pickaxe','flint_and_steel'])await fixture.command(`give ${name} ${item}`);
 await fixture.command('setblock 3 70 -3 obsidian');
 const built=await runtime.guardedTool('buildPortal',{x:5,y:70,z:0,requireSky:true},runtime.generation);
 assert.equal(built.status,'ok',JSON.stringify(built));assert.match(built.text,/Verified 10/);
 assert.equal(bot.blockAt(new Vec3(3,70,-3)).name,'air');
 assert.ok(store.mission.portalBuilds[0].status==='complete');
 results.push({name:'buildPortal internally gathers missing deposit obsidian before building',status:'passed'});
 await fixture.command(`clear ${name}`);
 await fixture.command(`tp ${name} 23.5 70 -1.5`);
 for(const item of ['water_bucket','diamond_pickaxe','flint_and_steel'])await fixture.command(`give ${name} ${item}`);
 const origin=new Vec3(20,70,0),geometry=frame(origin,'z');
 const missing=geometry.required.at(-1);
 for(const {p,corner} of geometry.order)if(!p.equals(missing))await fixture.command(`setblock ${p.x} ${p.y} ${p.z} ${corner?'cobblestone':'obsidian'}`);
 await fixture.command('setblock 25 69 -3 lava');
 const converted=await runtime.guardedTool('buildPortal',{x:20,y:70,z:0,axis:'z',requireSky:true},runtime.generation);
 assert.equal(converted.status,'ok',JSON.stringify(converted));assert.match(converted.text,/Verified 10/);
 assert.equal(bot.blockAt(missing).name,'obsidian');
 // The previously completed portal must remain intact.
 assert.equal(bot.blockAt(new Vec3(6,70,0)).name,'obsidian');
 results.push({name:'partial build converts source lava and gathers only missing material while preserving other portal',status:'passed'});
 console.log(JSON.stringify({results,dir:fixture.dir}));
}catch(error){console.error(error);process.exitCode=1;}
finally{runtime?.close();bot?.quit();await fixture.stop();fs.writeFileSync(path.join(fixture.dir,'portal-materials-results.json'),JSON.stringify(results,null,2));}
