import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {MissionStore} from '../src/agent/autonomy/store.js';
import {MissionRuntime} from '../src/agent/autonomy/runtime.js';

function setup(t) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mc-mission-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const bot=Object.assign(new EventEmitter(),{health:20,food:20,worldIdentity:'test-world',game:{dimension:'overworld'},entity:{position:{x:0,y:64,z:0}},inventory:{slots:[],items:()=>[],emptySlotCount:()=>36}});
 const replies=[],agent={name:'Test',bot,actions:{stop:async()=>{},cancelResume(){}},prompter:{cancelPending(){},profile:{}},routeResponse:async(s,text)=>replies.push(text)};
 const store=new MissionStore(root,'test-world');return {root,bot,agent,store,replies};
}
function compile(store) {for(let p=1;p<=store.chunks().length;p++){store.read(p);store.compile(p,[{kind:'objective',text:'Collect iron, and respect player constraints'}]);}}
function goal(id='iron',count=1) {return {id,description:'Obtain iron',dependencies:[],sources:['p1r1'],checks:[{type:'inventory',item:'iron_ingot',count}],final:true};}

test('huge single-line original prompt is lossless and needs review of every page',t=>{
 const {store}=setup(t);const raw='不准拿玩家物資。'+ '長任務原文'.repeat(20000)+'最後要全套獄髓。';store.create(raw,'Player');
 assert.equal(store.raw(),raw);assert.equal(store.chunks().length,Math.ceil(raw.length/32768));assert.equal(store.chunks().join(''),raw);
 assert.throws(()=>store.compile(1,[{kind:'context',text:'x'}]),/Read the original/);
 store.read(1);store.compile(1,[{kind:'objective',text:'x'}]);assert.throws(()=>store.plan([goal()]),/every source/);
 compile(store);assert.equal(store.compiled,true);assert.equal(store.raw(),raw);
 const reload=new MissionStore(path.dirname(store.root),'test-world');assert.equal(reload.raw(),raw);assert.equal(reload.compiled,true);
});
test('manual mission revision preserves originals and invalidates stale goals',t=>{
 const {store}=setup(t);store.create('Collect one iron','Player');compile(store);store.plan([goal()]);
 fs.writeFileSync(path.join(store.root,store.mission.file),'Collect 20 iron; do not take my supplies');assert.equal(store.syncEdits(),true);
 assert.equal(store.mission.revision,2);assert.equal(store.mission.goals.length,0);assert.equal(store.mission.reviewed.length,0);
 assert.equal(fs.readFileSync(path.join(store.root,store.mission.id,'revision-1.md'),'utf8'),'Collect one iron');
});
test('completion checks reject narration, missing inventory, consumed final outcomes and cyclic plans',t=>{
 const {store,bot}=setup(t);store.create('Get 4 ingots','P');compile(store);
 assert.throws(()=>store.plan([{...goal(),dependencies:['iron']}]),/dependency/);
 assert.throws(()=>store.plan([{...goal(),final:false}]),/final outcome/);
 store.plan([goal('iron',4)]);assert.throws(()=>store.finish(bot),/verified/);assert.throws(()=>store.verifyGoal('iron',bot),/missing/);
 bot.inventory.slots=[{name:'iron_ingot',count:4}];store.verifyGoal('iron',bot);bot.inventory.slots=[];assert.throws(()=>store.finish(bot),/no longer true/);
 bot.inventory.slots=[{name:'iron_ingot',count:4}];store.finish(bot);assert.equal(store.mission.status,'completed');
});
test('mission survives restart and chat memory replacement; dimension travel shares mission but different worlds do not',t=>{
 const {root,store,bot}=setup(t);store.create('Full netherite armour','P');store.mission.notes.push({text:'built portal'});store.save();
 const r=new MissionStore(root,'test-world');assert.equal(r.mission.status,'active');bot.game.dimension='the_nether';assert.equal(r.mission.id,store.mission.id);
 assert.equal(new MissionStore(root,'different-world').mission,undefined);
});
test('more than 50 model turns and 80 actions do not terminate the mission',async t=>{
 const {store,agent,bot}=setup(t);store.create('Get iron after a long trip','P');compile(store);store.plan([goal()]);let requests=0;
 const runtime=new MissionRuntime(agent,{store,wait:async()=>{},request:async(_h,_p,_t,role)=>{
  if(role==='mission_verifier')return ['',[{name:'auditResult',arguments:{satisfied:true,reason:'Observed iron'}}]];
  requests++;if(requests<110)return ['', [{name:'missionNote',arguments:{note:`progress-${requests}`}}]];
  if(requests===110){bot.inventory.slots=[{name:'iron_ingot',count:1}];return ['', [{name:'verifyGoal',arguments:{id:'iron'}}]];}
  return ['', [{name:'finishMission',arguments:{}}]];
 }});
 await runtime.run(0);assert.equal(requests,111);assert.equal(store.mission.status,'completed');assert.equal(store.mission.actions,111);
});
test('chat answers while a model/action is busy and never cancels the mission',async t=>{
 const {store,agent,replies}=setup(t);store.create('Mine netherite','P');let cancelled=0;agent.actions.stop=async()=>{cancelled++;};
 const runtime=new MissionRuntime(agent,{store,request:async()=>['',[{name:'answerPlayer',arguments:{message:'正在做任務。'}}]]});
 // Keep background pump idle in this test; real mission work has an independent request role.
 runtime.pump=()=>{};await runtime.handle('P','你在幹嘛？');assert.equal(cancelled,0);assert.equal(store.mission.status,'active');assert.ok(replies.includes('正在做任務。'));
 await runtime.handle('P','先停止');assert.equal(store.mission.status,'paused');await runtime.handle('P','繼續');assert.equal(store.mission.status,'active');
});
test('502 leaves original objective active with backoff and persisted retry',async t=>{
 const {store,agent}=setup(t);store.create('Mine netherite','P');const runtime=new MissionRuntime(agent,{store,now:()=>1000});
 await runtime.fail(new Error('502 Bad Gateway'));assert.equal(store.mission.status,'active');assert.ok(store.mission.retryAt>1000);
 const m=new MissionStore(path.dirname(store.root),'test-world').mission;assert.equal(m.id,store.mission.id);assert.ok(m.reason.includes('502'));
});
test('repeated failures cause a strategy cooldown instead of abandoning the mission',t=>{
 const {store,agent}=setup(t);store.create('Find iron','P');const runtime=new MissionRuntime(agent,{store,now:()=>1000});
 for(let i=0;i<3;i++)runtime.trackFailure({name:'goToCoordinates',args:{x:i},result:{status:'failed',text:'No path'},state:{dimension:'overworld',position:{x:0,y:64,z:0},inventory:{}}});
 assert.ok(store.mission.cooldowns.goToCoordinates.until>1000);assert.equal(store.mission.status,'active');assert.match(store.mission.recovery.instruction,/Change strategy/);
});

test('verified provenance survives recent-context rotation and restart',t=>{
 const {store,bot}=setup(t);store.create('Mine iron yourself','P');compile(store);
 store.plan([{...goal(),checks:[{type:'inventory',item:'iron_ingot',count:1},{type:'tool',name:'collectBlocks',contains:'Broke'}]}]);
 bot.inventory.slots=[{name:'iron_ingot',count:1}];store.mission.recent=[{at:Date.now()+1,name:'collectBlocks',args:{type:'iron_ore',num:1},result:{status:'ok',text:'Broke 1/1 iron_ore; acquired raw_iron'}}];
 store.verifyGoal('iron',bot);store.mission.recent=[];store.save();
 const restored=new MissionStore(path.dirname(store.root),'test-world');assert.equal(restored.validateFinish(bot),true);
});
test('completion audit rejects a reduced final plan even when inventory checks pass',async t=>{
 const {store,agent,bot}=setup(t);store.create('Obtain full netherite armour','P');compile(store);store.plan([goal()]);
 bot.inventory.slots=[{name:'iron_ingot',count:1}];store.verifyGoal('iron',bot);
 const runtime=new MissionRuntime(agent,{store,request:async()=>['',[{name:'auditResult',arguments:{satisfied:false,reason:'Iron is not netherite armour'}}]]});
 await assert.rejects(runtime.tool('finishMission',{}),/not fulfilled/);assert.equal(store.mission.status,'active');
});
test('new runtime reacquires a stale process lock, but a second active owner is refused',t=>{
 const {store,agent}=setup(t);const runtime=new MissionRuntime(agent,{store});runtime.pump=()=>{};runtime.start();
 const second=new MissionRuntime(agent,{store});second.pump=()=>{};
 // Same process can legitimately resume only through the same runtime instance.
 fs.writeFileSync(path.join(store.root,'runtime.lock'),String(process.ppid));
 assert.throws(()=>second.start(),/already owned/);
 fs.writeFileSync(path.join(store.root,'runtime.lock'),String(process.pid));runtime.close();
 assert.equal(fs.existsSync(path.join(store.root,'runtime.lock')),false);
});

test('large mission keeps all hard constraints while paging goals and requirements',async t=>{
 const {store,agent}=setup(t);store.create('A long sequence of work, never use my resources','P');store.read(1);
 const requirements=[{kind:'constraint',text:'Never take player-owned items'},...Array.from({length:250},(_,i)=>({kind:'objective',text:`Perform objective ${i}: `+'details '.repeat(50)}))];
 store.compile(1,requirements);
 const runtime=new MissionRuntime(agent,{store});
 const prompt=runtime.prompt();assert.ok(prompt.includes('Never take player-owned items'));assert.ok(prompt.length<16000);
 const page=JSON.parse(await runtime.tool('readMissionRequirements',{offset:240}));assert.equal(page.records.length,11);assert.equal(store.mission.specs.length,251);
 store.plan([{...goal(),sources:['p1r2']}],{partial:true});agent.bot.inventory.slots=[{name:'iron_ingot',count:1}];store.verifyGoal('iron',agent.bot);
 assert.throws(()=>store.finish(agent.bot),/still has no verified goal/);
});
test('inbox replay cannot duplicate a mission accepted before a process crash',t=>{
 const {store}=setup(t);const first=store.create('Mine iron','P','input-1');const second=store.create('Mine iron','P','input-1');
 assert.equal(first.id,second.id);assert.equal(store.state.missions.length,1);
});
test('ordinary resource blockers cannot turn into terminal player-input waits',async t=>{
 const {store,agent}=setup(t);store.create('Get iron','P');const runtime=new MissionRuntime(agent,{store});
 await assert.rejects(runtime.tool('needPlayer',{kind:'missing_resources',reason:'No iron nearby'}),/cannot pause/);assert.equal(store.mission.status,'active');
});

test('missing original source is an explicit durable blocker, not silent mission loss or a write loop',t=>{
 const {store}=setup(t);store.create('Keep this exact mission','P');fs.unlinkSync(path.join(store.root,store.mission.file));
 assert.equal(store.syncEdits(),true);assert.equal(store.mission.status,'needs_input');assert.equal(store.syncEdits(),false);
 assert.equal(store.mission.goals.length,0);assert.ok(fs.existsSync(path.join(store.root,store.mission.id,'revision-1.md')));
});
test('old self-prompt memory cannot start a competing legacy loop in autonomous mode',async()=>{
 const {Agent}=await import('../src/agent/agent.js');
 const agent=new Agent();let loaded=0;
 Object.assign(agent,{name:'Test',bot:Object.assign(new EventEmitter(),{autoEat:{setOpts(){},enableAuto(){}}}),agentSystem:{autonomy:{},onSpawn(){}},
  self_prompter:{handleLoad:async()=>{loaded++;}},openChat(){},history:{add:async()=>{}}});
 await agent._setupEventHandlers({self_prompt:'Old goal that must not resume',self_prompting_state:1},null);assert.equal(loaded,0);
});

test('open furnace/container player inventory is authoritative before the mirror updates',async t=>{
 const {bot}=setup(t);const {inventory}=await import('../src/agent/autonomy/store.js');
 bot.inventory.slots=new Array(46).fill(null);bot.inventory.slots[9]={name:'raw_iron',count:64};bot.inventory.slots[5]={name:'diamond_helmet',count:1};
 bot.currentWindow={id:1,inventoryStart:3,inventoryEnd:39,slots:new Array(39).fill(null)};
 bot.currentWindow.slots[2]={name:'iron_ingot',count:1}; // Furnace output is not acquired yet.
 bot.currentWindow.slots[3]={name:'iron_ingot',count:16};
 assert.deepEqual(inventory(bot),{iron_ingot:16,diamond_helmet:1});
});

test('periodic inventory maintenance preserves the active mission and original goals',async t=>{
 const {store,bot,agent}=setup(t);store.create('Get iron','P');compile(store);store.plan([goal()]);
 const id=store.mission.id,goals=structuredClone(store.mission.goals);
 let now=1,requests=0,checks=0;
 bot.inventory.emptySlotCount=()=>2;
 const runtime=new MissionRuntime(agent,{store,now:()=>now,request:async()=>{
  now+=15000;if(++requests===3)runtime.generation++;
  return ['', [{name:'missionNote',arguments:{note:'still working'}}]];
 }});
 const guarded=runtime.guardedTool.bind(runtime);
 runtime.guardedTool=async(name,...args)=>{
  if(name==='manageInventory'){checks++;return 'sorted';}
  return guarded(name,...args);
 };
 await runtime.run(0);
 assert.equal(checks,2);assert.equal(store.mission.id,id);
 assert.deepEqual(store.mission.goals,goals);assert.equal(store.mission.status,'active');
});

test('large original mission, hard constraints and legacy page numbers survive upgrades',t=>{
 const {store,agent}=setup(t),raw='甲'.repeat(40000)+'終點';
 store.create(raw,'P');assert.equal(store.chunks().length,2);
 store.read(1);store.compile(1,[{kind:'constraint',text:raw}]);
 const runtime=new MissionRuntime(agent,{store});
 assert.ok(runtime.prompt().includes(JSON.stringify(raw)));
 assert.equal(store.mission.status,'active');
 delete store.mission.pageSize;assert.equal(store.chunks()[0].length,2400);
});
test('verified intermediate resources may be spent while final inventory remains mandatory',async t=>{
 const {store,agent,bot}=setup(t);store.create('冶煉','P');compile(store);
 store.plan([{...goal('raw'),checks:[{type:'inventory',item:'raw_iron',count:1}],final:false},
 {...goal(),dependencies:['raw']}]);
 bot.inventory.slots=[{name:'raw_iron',count:1}];store.verifyGoal('raw',bot);
 bot.inventory.slots=[{name:'iron_ingot',count:1}];store.verifyGoal('raw',bot);store.verifyGoal('iron',bot);
 const runtime=new MissionRuntime(agent,{store,request:async()=>['',[{name:'auditResult',arguments:{satisfied:true,reason:'ok'}}]]});
 const result=await runtime.tool('finishMission',{report:'已完成冶煉'});
 assert.match(result,/已完成冶煉/);assert.equal(store.mission.report,result);
});

test('repeated approach reports and incidental stone do not hide stalled diamond collection',async t=>{
 const {agent,bot,store}=setup(t);store.create('採集鑽石','P');
 let now=1000,stopped=false;
 agent.actions.currentActionLabel='action:collectBlocks';
 agent.actions.executing=true;
 agent.actions.progress={healthy:()=>true};
 agent.actions.stop=async()=>{stopped=true;};
 bot.blockAt=()=>({type:20,name:'diamond_ore'});
 const position={x:1,y:64,z:0};
 const runtime=new MissionRuntime(agent,{store,now:()=>now});
 const emit=()=>bot.emit('mining_progress',{type:'diamond_ore',message:'Approaching',position});
 runtime.tool=async()=>{emit();return new Promise(()=>{});};
 const attempt=runtime.guardedTool('collectBlocks',{type:'diamond_ore',num:10},0);
 now+=55000;bot.inventory.slots=[{name:'diamond',count:1}];
 await new Promise(resolve=>setTimeout(resolve,350));
 now+=10000;emit();bot.inventory.slots.push({name:'cobblestone',count:5});
 await new Promise(resolve=>setTimeout(resolve,350));
 assert.equal(stopped,false);
 now+=51000;emit();bot.inventory.slots[1].count++;
 await Promise.race([assert.rejects(attempt,{code:'mining_stalled'}),new Promise((_,reject)=>{
    const timer=setTimeout(()=>reject(new Error('watchdog did not fire')),1300);t.after(()=>clearTimeout(timer));
 })]);
 assert.ok(stopped);assert.equal(bot.listenerCount('mining_progress'),0);
 assert.equal(store.mission.lastMiningStall.block,'diamond_ore');
 assert.equal(store.mission.lastMiningStall.target,position);
 assert.equal(store.mission.status,'active');
});
