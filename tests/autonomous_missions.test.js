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
    const bot=Object.assign(new EventEmitter(),{health:20,food:20,worldIdentity:'test-world',game:{dimension:'overworld',gameMode:'survival'},entity:{position:{x:0,y:64,z:0}},inventory:{slots:[],items:()=>[],emptySlotCount:()=>36}});
    const replies=[],agent={name:'Test',bot,actions:{stop:async()=>{},cancelResume(){}},prompter:{cancelPending(){},profile:{}},routeResponse:async(s,text)=>replies.push(text)};
    const store=new MissionStore(root,'test-world',{agentName:agent.name});return {root,bot,agent,store,replies};
}
function step(id='step1',description='Complete objective',extra={}) {
    return {id,description,dependencies:[],...extra};
}

test('huge single-line original prompt is lossless, paged on demand, and prompt stays bounded',t=>{
    const {store,agent}=setup(t);const raw='Keep player chests untouched. '+'Long mission detail '.repeat(12000)+'Finish cleanly.';
    store.create(raw,'Player');
    assert.equal(store.raw(),raw);
    assert.equal(store.chunks().length,Math.ceil(raw.length/32768));
    assert.equal(store.chunks().join(''),raw);
    const runtime=new MissionRuntime(agent,{store});
    const prompt=runtime.prompt();
    assert.ok(prompt.length<40000);
    assert.ok(prompt.includes('readMission'));
    const p2=store.read(2);
    assert.equal(p2.page,2);
    assert.deepEqual(store.mission.readPages,[2]);
    const reload=new MissionStore(path.dirname(store.root),'test-world');
    assert.equal(reload.raw(),raw);
    assert.deepEqual(reload.mission.readPages,[2]);
});

test('manual mission revision preserves originals and invalidates stale plan',t=>{
    const {store}=setup(t);store.create('Build a bridge','Player');store.setPlan([step('bridge','Build oak bridge')]);
    fs.writeFileSync(path.join(store.root,store.mission.file),'Build a stone arch bridge');
    assert.equal(store.syncEdits(),true);
    assert.equal(store.mission.revision,2);
    assert.equal(store.mission.plan.length,0);
    assert.equal(store.mission.readPages.length,0);
    assert.equal(fs.readFileSync(path.join(store.root,store.mission.id,'revision-1.md'),'utf8'),'Build a bridge');
});

test('model-owned plan validates DAG dependencies and supports partial updates without machine checks',t=>{
    const {store,bot}=setup(t);store.create('Build a tower and light it','P');
    assert.throws(()=>store.setPlan([step('a','Self loop',{dependencies:['a']})]),/dependency/);
    assert.throws(()=>store.setPlan([step('a','A',{dependencies:['b']}),step('b','B',{dependencies:['a']})]),/Cyclic/);
    store.setPlan([step('base','Build foundation'),step('roof','Build roof',{dependencies:['base']})]);
    store.setPlan([{id:'base',status:'completed',note:'Done'}],{partial:true});
    assert.equal(store.mission.plan.find(s=>s.id==='base').status,'completed');
    assert.equal(store.mission.plan.find(s=>s.id==='roof').description,'Build roof');
    store.setPlan([{id:'lanterns','description':'Place lanterns'}],{partial:true,removeIds:['roof']});
    assert.equal(store.mission.plan.some(s=>s.id==='roof'),false);
    assert.equal(store.mission.plan.some(s=>s.id==='lanterns'),true);
    store.finish(bot,'Tower built.');
    assert.equal(store.mission.status,'completed');
    assert.equal(store.mission.report,'Tower built.');
});

test('finishMission rejects stale edits and completes any mission type without a verifier or inventory check',async t=>{
    const {store,agent,replies}=setup(t);
    store.create('Survey the valley and report back','P');
    let verifierCalled=false;
    const runtime=new MissionRuntime(agent,{store,wait:async()=>{},request:async(_h,_p,_t,role)=>{
        if(role==='mission_verifier')verifierCalled=true;
        return ['',[{name:'finishMission',arguments:{report:'Valley surveyed; river lies to the east.'}}]];
    }});
    await runtime.run(0);
    assert.equal(verifierCalled,false);
    assert.equal(store.mission.status,'completed');
    assert.equal(store.mission.report,'Valley surveyed; river lies to the east.');
    assert.deepEqual(replies,['Valley surveyed; river lies to the east.']);

    // Concurrent MISSION.md edit prevents stale finishMission
    store.create('Initial task','P');
    fs.writeFileSync(path.join(store.root,store.mission.file),'Updated task');
    await assert.rejects(runtime.tool('finishMission',{report:'Done'}),/Mission changed/);
    assert.equal(store.mission.status,'active');
});

test('mission survives restart and chat memory replacement; dimension travel shares mission but different worlds do not',t=>{
    const {root,store,bot}=setup(t);store.create('Explore the Nether','P');store.mission.notes.push({text:'built portal'});store.save();
    const r=new MissionStore(root,'test-world');assert.equal(r.mission.status,'active');bot.game.dimension='the_nether';assert.equal(r.mission.id,store.mission.id);
    assert.equal(new MissionStore(root,'different-world').mission,undefined);
});

test('more than 50 model turns and 80 actions do not terminate the mission',async t=>{
    const {store,agent}=setup(t);store.create('Long multi-step mission','P');store.setPlan([step('work','Do long task')]);
    let requests=0;
    const runtime=new MissionRuntime(agent,{store,wait:async()=>{},request:async(_h,_p,_t,role)=>{
        assert.notEqual(role,'mission_verifier');
        requests++;if(requests<110)return ['', [{name:'missionNote',arguments:{note:`progress-${requests}`}}]];
        if(requests===110)return ['', [{name:'updateMissionPlan',arguments:{steps_json:JSON.stringify([{id:'work',status:'completed'}])}}]];
        return ['', [{name:'finishMission',arguments:{report:'Completed 110 steps.'}}]];
    }});
    await runtime.run(0);assert.equal(requests,111);assert.equal(store.mission.status,'completed');assert.equal(store.mission.actions,111);
});

test('chat answers while a model/action is busy and never cancels the mission',async t=>{
    const {store,agent,replies}=setup(t);store.create('Build greenhouse','P');let cancelled=0;agent.actions.stop=async()=>{cancelled++;};
    const runtime=new MissionRuntime(agent,{store,request:async()=>['',[{name:'answerPlayer',arguments:{message:'Working on the greenhouse.'}}]]});
    runtime.pump=()=>{};await runtime.handle('P','What are you doing?');assert.equal(cancelled,0);assert.equal(store.mission.status,'active');assert.ok(replies.includes('Working on the greenhouse.'));
    await runtime.handle('P','先停止');assert.equal(store.mission.status,'paused');await runtime.handle('P','繼續');assert.equal(store.mission.status,'active');
    await runtime.handle('P','pause');assert.equal(store.mission.status,'paused');await runtime.handle('P','resume');assert.equal(store.mission.status,'active');
    await runtime.handle('P','cancel mission');assert.equal(store.mission.status,'cancelled');
});

test('502 leaves original objective active with backoff and persisted retry',async t=>{
    const {store,agent}=setup(t);store.create('Mine iron','P');const runtime=new MissionRuntime(agent,{store,now:()=>1000});
    await runtime.fail(new Error('502 Bad Gateway'));assert.equal(store.mission.status,'active');assert.ok(store.mission.retryAt>1000);
    const m=new MissionStore(path.dirname(store.root),'test-world').mission;assert.equal(m.id,store.mission.id);assert.ok(m.reason.includes('502'));
});

test('repeated failures cause a strategy cooldown instead of abandoning the mission',t=>{
    const {store,agent}=setup(t);store.create('Find iron','P');const runtime=new MissionRuntime(agent,{store,now:()=>1000});
    for(let i=0;i<3;i++)runtime.trackFailure({name:'goToCoordinates',args:{x:i},result:{status:'failed',text:'No path'},state:{dimension:'overworld',position:{x:0,y:64,z:0},inventory:{}}});
    assert.ok(store.mission.cooldowns.goToCoordinates.until>1000);assert.equal(store.mission.status,'active');assert.match(store.mission.recovery.instruction,/Change strategy/);
});

test('new runtime reacquires a stale process lock, but a second active owner is refused',t=>{
    const {store,agent}=setup(t);const runtime=new MissionRuntime(agent,{store});runtime.pump=()=>{};runtime.start();
    const second=new MissionRuntime(agent,{store});second.pump=()=>{};
    fs.writeFileSync(path.join(store.root,'runtime.lock'),String(process.ppid));
    assert.throws(()=>second.start(),/already owned/);
    fs.writeFileSync(path.join(store.root,'runtime.lock'),String(process.pid));runtime.close();
    assert.equal(fs.existsSync(path.join(store.root,'runtime.lock')),false);
});

test('large plan is paged via readMissionPlan while prompt stays bounded',async t=>{
    const {store,agent}=setup(t);store.create('Large project','P');
    const steps=Array.from({length:120},(_,i)=>step(`s${i}`,`Perform step ${i}: `+'detail '.repeat(20)));
    store.setPlan(steps);
    const runtime=new MissionRuntime(agent,{store});
    const prompt=runtime.prompt();
    assert.ok(prompt.length<12000);
    const page=JSON.parse(await runtime.tool('readMissionPlan',{offset:108}));
    assert.equal(page.records.length,12);
    assert.equal(page.total,120);
    assert.equal(page.nextOffset,null);
});

test('inbox replay cannot duplicate a mission accepted before a process crash',t=>{
    const {store}=setup(t);const first=store.create('Mine iron','P','input-1');const second=store.create('Mine iron','P','input-1');
    assert.equal(first.id,second.id);assert.equal(store.state.missions.length,1);
});

test('needPlayer accepts concrete blockers and pauses mission awaiting player input',async t=>{
    const {store,agent,replies}=setup(t);store.create('Build house','P');const runtime=new MissionRuntime(agent,{store});
    const res=await runtime.tool('needPlayer',{reason:'Which wood type would you prefer?',kind:'design_choice'});
    assert.match(res,/awaiting player input/);
    assert.equal(store.mission.status,'needs_input');
    assert.equal(replies[0],'Which wood type would you prefer?');
});

test('missing original source is an explicit durable blocker, not silent mission loss or a write loop',t=>{
    const {store}=setup(t);store.create('Keep this exact mission','P');fs.unlinkSync(path.join(store.root,store.mission.file));
    assert.equal(store.syncEdits(),true);assert.equal(store.mission.status,'needs_input');assert.equal(store.syncEdits(),false);
    assert.equal(store.mission.plan.length,0);assert.ok(fs.existsSync(path.join(store.root,store.mission.id,'revision-1.md')));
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
    bot.currentWindow.slots[2]={name:'iron_ingot',count:1};
    bot.currentWindow.slots[3]={name:'iron_ingot',count:16};
    assert.deepEqual(inventory(bot),{iron_ingot:16,diamond_helmet:1});
});

test('no forced periodic inventory maintenance interrupts the active mission',async t=>{
    const {store,bot,agent}=setup(t);store.create('Build wall','P');store.setPlan([step('wall','Place bricks')]);
    let now=1,requests=0,manageCalls=0;
    bot.inventory.emptySlotCount=()=>2;
    const runtime=new MissionRuntime(agent,{store,now:()=>now,request:async()=>{
        now+=35000;if(++requests===3)runtime.generation++;
        return ['', [{name:'missionNote',arguments:{note:'placing blocks'}}]];
    }});
    const guarded=runtime.guardedTool.bind(runtime);
    runtime.guardedTool=async(name,...args)=>{
        if(name==='manageInventory')manageCalls++;
        return guarded(name,...args);
    };
    await runtime.run(0);
    assert.equal(manageCalls,0);
    assert.equal(store.mission.status,'active');
});

test('legacy state.json goals and portalBuilds migrate cleanly on load',t=>{
    const {root}=setup(t);
    const store=new MissionStore(root,'test-world');
    const dir=store.root;
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({
        version:1,
        world:'test-world',
        active:'m1',
        places:[],
        explored:[],
        inbox:[],
        missions:[{
            id:'m1',
            source:'Player',
            file:'m1/MISSION.md',
            originalHash:'abc',
            createdAt:100,
            status:'active',
            revision:1,
            goals:[{id:'g1',description:'Legacy goal',status:'completed',dependencies:[],verifiedAt:200}],
            portalBuilds:[{dimension:'overworld',x:1,y:64,z:1,axis:'x',width:4,height:5,status:'complete'}]
        }]
    }));
    const migrated=new MissionStore(root,'test-world');
    assert.equal(migrated.mission.plan.length,1);
    assert.equal(migrated.mission.plan[0].id,'g1');
    assert.equal(migrated.mission.plan[0].status,'completed');
    assert.equal(migrated.state.portalBuilds.length,1);
    assert.equal(migrated.state.portalBuilds[0].x,1);
});

test('repeated approach reports and incidental stone do not hide stalled diamond collection',async t=>{
    const {agent,bot,store}=setup(t);store.create('Collect diamonds','P');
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
