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

test('huge original mission fits model capacity and is injected completely verbatim without pagination',t=>{
    const {store,agent}=setup(t);
    const raw='Keep player chests untouched. '+'Long mission detail '.repeat(12000)+'Finish cleanly.';
    store.create(raw,'Player');
    assert.equal(store.raw(),raw);
    assert.equal(store.chunks().length,1);
    assert.equal(store.chunks()[0],raw);
    const runtime=new MissionRuntime(agent,{store});
    const ctx=runtime.assembleTurnContext();
    assert.equal(ctx.fallbackMode,false);
    assert.ok(ctx.prompt.includes('Keep player chests untouched.'));
    assert.ok(ctx.prompt.includes('Finish cleanly.'));
    assert.ok(ctx.prompt.includes(JSON.stringify(raw)));
    assert.doesNotMatch(ctx.prompt,/CAPACITY FALLBACK/);
    const reload=new MissionStore(path.dirname(store.root),'test-world');
    assert.equal(reload.raw(),raw);
});

test('constrained context compacts non-authoritative history and observations before touching mission text',t=>{
    const {store,agent}=setup(t);
    agent.prompter.profile.context_window=18500;
    const raw='REQ_START: preserve all details. '+'Constraint item. '.repeat(900)+'REQ_END: report final coordinates.';
    store.create(raw,'Player');
    store.setPlan(Array.from({length:40},(_,i)=>step(`s${i}`,`Step ${i} `+ 'details '.repeat(15))));
    for(let i=0;i<50;i++)store.mission.notes.push({at:i,text:`Note ${i}: `+ 'observed data '.repeat(20)});
    for(let i=0;i<50;i++)store.state.places.push({name:`place_${i}`,kind:'storage',dimension:'overworld',x:i,y:64,z:i,contents:[{name:'cobblestone',count:64}]});
    for(let i=0;i<35;i++){
        store.mission.recent.push({
            at:i,name:'surveyEnvironment',args:{radius:2},
            result:{status:'ok',text:`Result ${i}: `+'terrain payload '.repeat(400),spatial:{localMap:{cells:'x'.repeat(2000)}}},
            state:{dimension:'overworld',position:{x:i,y:64,z:i},inventory:{cobblestone:64},durability:[{slot:0,item:'diamond_pickaxe',remaining:1500}]}
        });
    }
    const runtime=new MissionRuntime(agent,{store});
    const ctx=runtime.assembleTurnContext();
    assert.equal(ctx.fallbackMode,false);
    assert.ok(ctx.estimatedInputTokens<=ctx.modelInfo.maxInputTokens);
    assert.ok(ctx.prompt.includes('REQ_START: preserve all details.'));
    assert.ok(ctx.prompt.includes('REQ_END: report final coordinates.'));
    assert.ok(ctx.omittedRecent>0 || ctx.recent.length<35);
    assert.equal(ctx.includeFreshState,false);
});

test('oversized mission exceeding model capacity uses dynamic fallback, guards finishMission, and recovers when capacity grows',async t=>{
    const {store,agent}=setup(t);
    agent.prompter.profile.context_window=20000;
    const raw='START_CONSTRAINT: do not break glass.\n'+'Detail clause for long specification.\n'.repeat(2600)+'END_CONSTRAINT: leave area lit.';
    store.create(raw,'Player');
    const runtime=new MissionRuntime(agent,{store});
    const ctx1=runtime.assembleTurnContext();
    assert.equal(ctx1.fallbackMode,true);
    assert.ok(ctx1.totalPages>1);
    assert.match(ctx1.prompt,/CAPACITY FALLBACK/);
    assert.ok(ctx1.prompt.includes('START_CONSTRAINT'));
    assert.ok(ctx1.unreadPages.includes(2));

    // Cannot finish silently while unread pages remain
    await assert.rejects(runtime.tool('finishMission',{report:'Done early'}),/unread pages remain/i);

    // Read every unread page; activePage switches so each page is injected verbatim
    for(const p of ctx1.unreadPages) {
        const res=JSON.parse(await runtime.tool('readMission',{page:p}));
        assert.equal(res.page,p);
        assert.equal(res.totalChars,raw.length);
        assert.ok(runtime.prompt().includes(JSON.stringify(res.text)));
    }
    const reload=new MissionStore(path.dirname(store.root),'test-world');
    assert.equal(reload.unreadPages().length,0);

    // Now all requirements were read -> finishMission succeeds
    await runtime.tool('finishMission',{report:'All clauses verified and completed.'});
    assert.equal(store.mission.status,'completed');

    // Switching to a larger-context model automatically exits fallback mode and restores full verbatim injection
    store.mission.status='active';
    agent.prompter.profile.context_window=200000;
    const ctxLarge=runtime.assembleTurnContext();
    assert.equal(ctxLarge.fallbackMode,false);
    assert.ok(ctxLarge.prompt.includes('START_CONSTRAINT'));
    assert.ok(ctxLarge.prompt.includes('END_CONSTRAINT'));
});

test('runtime context_length_exceeded tightens budget, sheds non-authoritative history, and preserves full mission',async t=>{
    const {store,agent}=setup(t);
    const raw='MUST_KEEP_START. '+'Requirement line. '.repeat(250)+'MUST_KEEP_END.';
    store.create(raw,'Player');
    for(let i=0;i<25;i++){
        store.mission.recent.push({
            at:i,name:'inspectVolume',args:{},
            result:{status:'ok',text:`Old output ${i}: `+'block '.repeat(1200)},
            state:{dimension:'overworld',position:{x:i,y:64,z:0},inventory:{}}
        });
    }
    let calls=0;
    const prompts=[];
    const runtime=new MissionRuntime(agent,{store,wait:async()=>{},request:async(history,prompt)=>{
        calls++;
        prompts.push({prompt,content:history[0].content});
        if(calls===1) {
            throw Object.assign(new Error("This model's maximum context length is 24000 tokens. However, your messages resulted in 45000 tokens."),{code:'context_length_exceeded'});
        }
        return ['',[{name:'finishMission',arguments:{report:'Recovered cleanly'}}]];
    }});
    await runtime.run(0);
    assert.equal(calls,2);
    assert.equal(store.mission.status,'completed');
    assert.ok(prompts[1].prompt.includes('MUST_KEEP_START.'));
    assert.ok(prompts[1].prompt.includes('MUST_KEEP_END.'));
    assert.ok(prompts[1].content.length<prompts[0].content.length);
});

test('route classifies long amendments without fixed 12k bypass and preserves verbatim text beyond router capacity',async t=>{
    const {store,agent}=setup(t);
    store.create('Initial bridge objective','Player');
    const longAmend='Please amend the active mission: '+'extra specification '.repeat(1100)+'FINAL_AMENDMENT_CLAUSE.';
    let routedCalls=0;
    const runtime=new MissionRuntime(agent,{store,request:async(history,prompt,tools,role)=>{
        routedCalls++;
        assert.equal(role,'conversation');
        assert.ok(history[0].content.includes('FINAL_AMENDMENT_CLAUSE.'));
        return ['',[{name:'amendMission',arguments:{}}]];
    }});
    runtime.pump=()=>{};
    await runtime.handle('Player',longAmend);
    assert.equal(routedCalls,1);
    assert.equal(store.state.missions.length,1);
    assert.equal(store.mission.revision,2);
    assert.ok(store.raw().includes('Initial bridge objective'));
    assert.ok(store.raw().includes('FINAL_AMENDMENT_CLAUSE.'));
    assert.ok(runtime.prompt().includes('FINAL_AMENDMENT_CLAUSE.'));

    // Even when a message exceeds a tiny router model's capacity, full verbatim text is saved without truncation
    agent.prompter.profile.context_window=8192;
    const hugeNew='NEW_START_REQ. '+'huge payload '.repeat(6000)+'NEW_END_REQ.';
    let sawExcerptNotice=false;
    runtime.request=async(history)=>{
        sawExcerptNotice=/CAPACITY FALLBACK FOR ROUTING ONLY/.test(history[0].content);
        assert.ok(history[0].content.includes('NEW_START_REQ.'));
        assert.ok(history[0].content.includes('NEW_END_REQ.'));
        return ['',[{name:'assignMission',arguments:{}}]];
    };
    await runtime.handle('Player',hugeNew);
    assert.equal(sawExcerptNotice,true);
    assert.equal(store.raw(),hugeNew);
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

test('owner confirmation resolves an uncertain handoff, suppresses pending work and survives restart', async t=>{
    const {root,store,agent,replies}=setup(t);
    store.create('挖一塊黑曜石給我','P');
    store.mission.recent.push({name:'givePlayer',args:{num:1},result:{status:'partial',text:'Pickup unconfirmed'}});
    const planned=Promise.withResolvers(),routing=Promise.withResolvers();
    let context,executed=false;
    const runtime=new MissionRuntime(agent,{store,request:async(_,prompt,tools,role)=>{
        if(role==='mission')return planned.promise;
        context={prompt,tools};
        return routing.promise;
    },execute:async()=>{executed=true;}});
    runtime.pump();
    await new Promise(resolve=>setImmediate(resolve));
    const confirmation=runtime.handle('P','有了');
    planned.resolve(['',[{name:'collectBlocks',arguments:{type:'obsidian',num:1}}]]);
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(context.prompt,/挖一塊黑曜石給我/);
    assert.match(context.prompt,/Pickup unconfirmed/);
    assert.ok(context.tools.some(t=>t.function.name==='finishMission'));
    routing.resolve(['',[{name:'finishMission',arguments:{report:'已確認收到。'}}]]);
    await confirmation;
    await runtime.running;
    assert.equal(executed,false);
    assert.deepEqual(replies,['已確認收到。']);
    await runtime.handle('P','繼續');
    const saved=new MissionStore(root,'test-world');
    assert.equal(saved.mission.status,'completed');
    assert.equal(saved.mission.revision,1);
    assert.equal(saved.raw(),'挖一塊黑曜石給我');
    assert.equal(runtime.summary().report,'已確認收到。');
});

test('pause is durable before stop resolves and a delayed router cannot resume it',async t=>{
    const {store,agent,root,replies}=setup(t);
    store.create('Build a bridge','P');
    const stopped=Promise.withResolvers(),response=Promise.withResolvers();
    agent.actions.stop=()=>stopped.promise;
    const runtime=new MissionRuntime(agent,{store,request:()=>response.promise});
    const pending=runtime.handle('P','go ahead');
    const pause=runtime.handle('P','停');
    assert.equal(new MissionStore(root,'test-world').mission.status,'paused');
    response.resolve(['',[{name:'resumeMission',arguments:{}}]]);
    await pending;
    stopped.resolve();
    await pause;
    assert.equal(store.mission.status,'paused');
    assert.match(replies[0],/已暫停.*繼續/);
    assert.equal(runtime.running,null);
});

test('amendments preserve historical results without resuming a paused mission or giving bystanders completion authority',async t=>{
    const {store,agent}=setup(t);
    store.create('Build a bridge','P');
    store.mission.recent.push({name:'placeHere',result:{status:'ok',text:'Placed first plank'}});
    let offered;
    const runtime=new MissionRuntime(agent,{store,request:async(_,prompt,tools)=>{
        offered=tools.map(t=>t.function.name);
        return ['',[{name:'amendMission',arguments:{}}]];
    }});
    await runtime.handle('P','停');
    await runtime.handle('P','Use birch for the rest');
    assert.equal(store.mission.status,'paused');
    assert.equal(store.mission.revision,2);
    assert.equal(store.mission.recent[0].revision,1);
    assert.match(runtime.assembleTurnContext().userContent,/Placed first plank/);
    runtime.request=async(_,prompt,tools)=>{
        offered=tools.map(t=>t.function.name);
        return ['',[{name:'answerPlayer',arguments:{message:'Paused'}}]];
    };
    await runtime.handle('Other','done');
    assert.ok(!offered.includes('finishMission'));
});

test('a saved assignment retry cannot undo a later stop, even across restart',async t=>{
    const {store,agent,root}=setup(t);
    store.create('Existing task','P');
    const runtime=new MissionRuntime(agent,{store,request:async()=>{throw new Error('offline');}});
    runtime.pump=()=>{};
    await runtime.handle('P','Replace this task');
    assert.equal(store.state.inbox.length,1);
    await runtime.handle('P','停');
    const saved=new MissionStore(root,'test-world');
    const retry=new MissionRuntime(agent,{store:saved,now:()=>Date.now()+60000,
        request:async()=>['',[{name:'assignMission',arguments:{}}]]});
    await retry.flushInbox();
    assert.equal(saved.state.inbox.length,0);
    assert.equal(saved.raw(),'Existing task');
    assert.equal(saved.mission.status,'paused');
});
