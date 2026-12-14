import { acquireLock } from '../../config/lock.js';
import { terrainContext } from '../topography/service.js';
import { botPath } from '../../config/paths.js';
import {survey,volume,changes,interaction} from '../spatial/observe.js';
import {skipMiningTarget} from '../library/mining.js';
import {withInventory,expected} from './inventory.js';
import path from 'node:path';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import settings from '../settings.js';
import { MissionStore, observation, digest } from './store.js';
import { buildMissionContext, buildRoutingContext } from './context_budget.js';
import { isContextLengthError, recordContextLimitError, calibrateTokenEstimator, probeModelContextWindow } from '../../models/context_limits.js';
import { missionCapabilities } from './capabilities.js';
import { ToolCatalog, executeTool } from '../commands/tool_registry.js';
import { functionTool, validateArguments, chatText } from '../agents/structured.js';
import { asToolResult, toolResult } from '../tool_result.js';

const string={type:'string'},integer={type:'integer'};
const operations=new AsyncLocalStorage();
const isOpen = m => Boolean(m && !['completed','cancelled'].includes(m.status));
const confirmCompletion = functionTool('finishMission',
    'The mission owner explicitly confirms the entire objective is satisfied. Acknowledge their confirmation in a brief report.',{report:string});
const routingTools=[
    functionTool('assignMission','The player assigned new work. Preserve their complete message as the mission; do not summarise it here.',{}),
    functionTool('amendMission','The player changes, clarifies, or adds requirements to the current mission. Preserve the full message as a source addendum.',{}),
    functionTool('answerPlayer','Answer a question or social chat; the mission continues independently.',{message:string}),
    functionTool('pauseMission','Player explicitly asks to stop/pause current work.',{}),
    functionTool('resumeMission','Player explicitly asks to continue work.',{}),
    functionTool('cancelMission','Player explicitly abandons the current mission.',{}),
];
export const missionTools=[
    functionTool('readMission','Read original player-authored mission by page; never overwrite or summarise away its content.',{page:integer}),
    functionTool('setMissionPlan','Create or replace the working plan. steps_json is a JSON array of {id, description, status?, dependencies?, note?}; status is pending, in_progress, completed, or skipped.',{steps_json:string}),
    functionTool('updateMissionPlan','Add or update plan steps/statuses without replacing unrelated steps. steps_json is a JSON array of {id, description?, status?, dependencies?, note?}. Optional remove_ids deletes obsolete step IDs.',{steps_json:string,remove_ids:{type:'array',items:string}},['steps_json']),
    functionTool('readMissionPlan','Read saved plan steps by offset.',{offset:integer},[]),
    functionTool('missionNote','Save a factual progress note, finding, or recovery observation across restarts and compaction. Notes cannot alter the original mission.',{note:string}),
    functionTool('readMissionNotes','Read older factual notes on demand; none are erased by context compaction.',{offset:integer},[]),
    functionTool('readExecutionJournal','Read the full persistent execution journal by byte offset. Use nextOffset for subsequent pages. Old tool outputs remain available even when prompt previews are compacted.',{offset:integer},[]),
    functionTool('messagePlayer','Send a concise update or answer to the player without pausing or finishing the mission.',{message:string}),
    functionTool('waitForWorld','Wait 1..300 seconds for a world process or cooldown, then reassess actual state; mission stays active.',{seconds:integer,reason:string}),
    functionTool('needPlayer','Pause the mission (needs_input) and ask the player for clarification, permission, or input.',{reason:string,kind:string},['reason']),
    functionTool('finishMission','Complete the mission once your fresh observations satisfy the player request. Provide an optional final report for the player.',{report:string},[]),
];
const hidden=new Set(['goal','endGoal','restart','stfu','stop','stay','newAction','executeCode','generateAugment','taskDone','taskBlocked']);
export class MissionRuntime {
    constructor(agent,{root,now=Date.now,request,execute,store,wait}={}) {
        this.agent=agent;this.now=now;this.root=root||botPath(agent.name, 'missions');
        this._customRequest=Boolean(request);
        this.request=request||((history,prompt,tools,role,options)=>agent.prompter.requestTools(history,prompt,tools,null,agent.prompter.chat_model,role,options));
        this.executeOverride=execute;
        const executeGame=execute||((name,args)=>executeTool(agent,name,args));
        this.execute=(name,args)=>{this.assertCurrent();return executeGame(name,args);};
        this.sleep=wait||delay;this.store=store;this.closed=false;this.generation=0;this.running=null;this.chat=Promise.resolve();this.inbox=[];
        this._runtimeContextTokens=null;
        this._routingContextTokens=null;
    }
    missionModel() {
        return this.agent.prompter?.chat_model||null;
    }
    scope() {
        // Dimension is a place attribute, NOT part of mission identity.
        const world=settings.world_id||this.agent.bot.worldIdentity;
        if(!world)throw new Error('Cannot resume missions without a world identity; configure world_id for this server');
        return `${settings.host}:${settings.port}/${world}`;
    }
    start() {
        if(!this.store)this.store=new MissionStore(this.root,this.scope(),{now:this.now,agentName:this.agent.name});
        fs.mkdirSync(this.store.root,{recursive:true});
        this.releaseLock ??= acquireLock(path.join(this.store.root,'runtime.lock'),'Mission is already owned by another process');
        this.closed=false;
        this.store.printActivity=true;
        if(this.store.mission?.status==='running')this.store.mission.status='active';
        this.store.journal('spawn',{state:observation(this.agent.bot)});this.store.save();
        this.flushInbox();this.pump();
    }
    assertCurrent() {
        const operation=operations.getStore();
        if(this.closed||operation?.cancelled||(operation&&operation.generation!==this.generation))throw new Error('Mission operation cancelled');
    }
    async wait(ms) {this.assertCurrent();await this.sleep(ms);this.assertCurrent();}
    async interrupt({pause=false,cancel=false,reason='world event'}={}) {
        const generation=++this.generation;
        const m=this.store?.mission;
        // Publish the transition before stop yields to idle events or another tick.
        if(isOpen(m) && (pause || cancel || m.status==='active')) {
            if(cancel)m.status='cancelled';
            else if(pause)m.status='paused';
            m.reason=reason;
            m.retryAt=pause||cancel?0:this.now()+1000;
            this.store.save();
            this.store.journal(cancel?'mission_cancelled':pause?'mission_paused':'mission_interrupted',{reason,state:observation(this.agent.bot)});
        }
        this.agent.prompter?.cancelPending?.('mission');
        this.agent.actions?.cancelResume?.();
        await this.agent.actions?.stop?.();
        return generation===this.generation&&!this.closed;
    }
    summary() {
        if (!this.store?.mission) return null;
        const {id, status, reason, plan, revision, actions, requests, createdAt, report, notes} = this.store.mission;
        return {id, status, reason, plan, revision, actions, requests, createdAt, report, notes:notes.slice(-5)};
    }
    async operator(action, text) {
        if (action === 'read') return {mission:this.summary(), text:this.store.mission ? this.store.raw() : ''};
        if (action === 'assign') {
            if (typeof text !== 'string' || !text.trim()) throw new Error('empty');
            if(!await this.interrupt())return {mission:this.summary()};
            this.store.create(text, 'ADMIN');
            this.pump();
        } else {
            if (!['pause','resume','cancel'].includes(action) || !this.store.mission ||
                ['completed','cancelled'].includes(this.store.mission.status)) throw new Error('noMission');
            await this.control(action);
        }
        return {mission:this.summary()};
    }
    async control(action, chinese=false, routed=false) {
        // Direct controls bypass the durable inbox. Earlier messages may still
        // answer questions, but must never start work after a later stop.
        if(!routed && action!=='resume' && this.store?.state.inbox.length) {
            for(const pending of this.store.state.inbox)pending.beforeStop=true;
            this.store.save();
        }
        const m=this.store?.mission;
        if(!isOpen(m))return chinese?'目前沒有進行中的任務。':'No active mission.';
        if(action==='resume') {
            m.status='active';m.retryAt=0;m.reason='';
            this.store.journal('mission_resumed');this.store.save();this.pump();
            return chinese?'已恢復任務，會先確認目前進度。':'Resuming mission after checking current state.';
        }
        const cancel=action==='cancel';
        if(!await this.interrupt({pause:!cancel,cancel,reason:cancel?'Player cancelled':'Player paused'}))return;
        if(chinese)return cancel?'任務已取消。':'任務已暫停，進度已保留。說「繼續」可恢復，或說「取消任務」結束。';
        return cancel?'Mission cancelled.':'Mission paused; say "resume" to continue.';
    }
    async say(source,text) {if(text?.trim())await this.agent.routeResponse(source,text.trim());}
    recordEvent(note, details={}) {
        if(!this.store||!note)return;
        this.store.journal('world_event',{note,...details});
        const m=this.store.mission;
        if(m&&!['completed','cancelled'].includes(m.status)) {
            m.recovery={reason:note,at:this.now(),...details};
        }
        if(details.isDeath&&details.position) {
            const dimension=details.dimension||this.agent.bot?.game?.dimension;
            const p=details.position;
            this.store.state.places=this.store.state.places.filter(x=>x.name!=='last_death_position'||x.dimension!==dimension);
            this.store.state.places.push({name:'last_death_position',kind:'death',dimension,x:p.x,y:p.y,z:p.z,note,at:this.now()});
        }
        this.store.save();
    }
    handle(source,message) {
        const addressed=message.trim().replace(new RegExp(`^${this.agent.name}[,，:： ]*`,'i'),'').trim();
        const chinese=/[\u3400-\u9fff]/.test(addressed);
        if(/^(?:stop|pause|停|停止|暫停|先停止|先停一下)[.!。！\s]*$/i.test(addressed))return this.control('pause',chinese).then(text=>this.say(source,text));
        if(/^(?:resume|continue|繼續|繼續任務|恢復任務)[.!。！\s]*$/i.test(addressed))return this.control('resume',chinese).then(text=>this.say(source,text));
        if(/^(?:cancel mission|取消任務|放棄任務)[.!。！\s]*$/i.test(addressed))return this.control('cancel',chinese).then(text=>this.say(source,text));
        if(/^(?:允許使用MC指令|允許使用作弊指令|mission commands on)$/i.test(addressed)) {
            if(!this.store?.mission)return this.say(source,'Assign a mission before authorizing MC commands for it.');
            this.store.mission.commandsAllowed=true;this.store.journal('player_command_authorization',{source,message});this.store.save();
            return this.say(source,'MC commands enabled for the current mission (still subject to server permissions).');
        }
        if(/^(?:禁止使用MC指令|禁止使用作弊指令|mission commands off)$/i.test(addressed)) {
            if(this.store?.mission){this.store.mission.commandsAllowed=false;this.store.save();}
            return this.say(source,'MC commands disabled for the current mission.');
        }
        // Persist inbox before a model request, including very long original prompts.
        if(!this.store)return Promise.resolve();
        this.store.state.inbox.push({id:digest(`${this.now()}-${source}-${message}`),source,message,at:this.now(),retryAt:0});this.store.save();
        return this.flushInbox();
    }
    flushInbox() {
        if(this.chatBusy||!this.store||this.closed)return this.chat;
        const item=this.store.state.inbox[0];if(!item||item.retryAt>this.now())return this.chat;
        this.chatBusy=true;
        this.chat=this.route(item).then(()=>{
            this.store.state.inbox=this.store.state.inbox.filter(i=>i.id!==item.id);this.store.save();
        }).catch(async error=>{
            item.failures=(item.failures||0)+1;item.retryAt=this.now()+Math.min(60000,1000*2**Math.min(item.failures,6));
            this.store.journal('chat_error',{error:error.message,retryAt:item.retryAt});this.store.save();
            if(item.failures===1)await this.say(item.source,'Model connection temporarily failed; message saved and will retry.');
        }).finally(()=>{
            this.chatBusy=false;
            this.flushInbox();
            this.pump();
        });
        return this.chat;
    }
    languageGuidance() {
        const configured=this.agent.prompter?.profile?.language;
        return configured
            ?`Prefer responding in ${configured} unless the player or mission asks for another language.`
            :`Match the player's language and any style or format requested in the mission.`;
    }
    profileGuidance() {
        const instructions=this.agent.prompter?.profile?.mission_instructions;
        return typeof instructions==='string'&&instructions.trim()
            ?`\nPROFILE PREFERENCES (subordinate to explicit player mission instructions): ${instructions.trim()}`
            :'';
    }
    async route(item) {
        const m=this.store.mission;
        const generation=this.generation,revision=m?.revision;
        const missionText=m&&!m.sourceMissing?this.store.raw():null;
        const canConfirm=isOpen(m)&&(item.source===m.source||item.source==='ADMIN');
        const available=canConfirm?[...routingTools,confirmCompletion]:routingTools;
        if(this.store.state.missions.some(m=>m.originMessageId===item.id))return;
        const model=this.missionModel();
        if(!this._customRequest&&model) await probeModelContextWindow(model,{profile:this.agent.prompter?.profile,settings});
        let text,calls,tools;
        for(let attempt=0;attempt<4;attempt++) {
            const rctx=buildRoutingContext({
                message:item.message,source:item.source,mission:m,missionText,currentAction:this.agent.actions?.currentActionLabel,botObservation:observation(this.agent.bot),
                languageGuidance:this.languageGuidance(),model,profile:this.agent.prompter?.profile,settings,
                tools:available,runtimeLimitTokens:this._routingContextTokens
            });
            tools=rctx.completeObjective?available:routingTools;
            this.store.journal('chat_request',{source:item.source,message:item.message,prompt:rctx.prompt,tools,excerpted:rctx.excerpted,contextBudget:rctx.modelInfo});
            try {
                [text,calls]=await this.request([{role:'user',content:rctx.userContent}],rctx.prompt,tools,'conversation',{includeFreshState:rctx.includeFreshState});
                break;
            } catch(error) {
                if(!isContextLengthError(error)||attempt>=3) throw error;
                const learned=recordContextLimitError(model,error,rctx.estimatedInputTokens,rctx.modelInfo.outputReserve);
                this._routingContextTokens=this._routingContextTokens?Math.min(this._routingContextTokens,learned):learned;
                this.store.journal('context_budget_adjusted',{role:'conversation',error:error.message,learnedTokens:learned});
            }
        }
        this.store.journal('chat_response',{source:item.source,message:item.message,text,calls});
        if(this.closed||generation!==this.generation||this.store.mission!==m||m?.revision!==revision) {
            this.store.journal('chat_superseded',{source:item.source,id:item.id});
            return;
        }
        if(calls.length!==1)throw new Error('Chat routing requires exactly one action');
        const c=calls[0],definition=tools.find(t=>t.function.name===c.name);if(!definition)throw new Error('Invalid routing tool');validateArguments(definition,c.arguments);
        if(item.beforeStop && c.name!=='answerPlayer') {
            this.store.journal('chat_superseded',{source:item.source,id:item.id});
            return;
        }
        if(c.name==='answerPlayer') {await this.say(item.source,c.arguments.message);return;}
        if(c.name==='assignMission') {
            if(!await this.interrupt())return;
            this.store.create(item.message,item.source,item.id);await this.say(item.source,'Mission saved; starting work.');
        }else if(!isOpen(m)) {
            await this.say(item.source,'No active mission.');
        }else if(c.name==='finishMission') {
            const report=await this.tool('finishMission',c.arguments);
            await this.interrupt();
            await this.say(item.source,report);
        }else if(c.name==='amendMission') {
            if(!await this.interrupt())return;
            const marker=`## Player update ${item.id}`;
            if(!this.store.raw().includes(marker))fs.appendFileSync(path.join(this.store.root,m.file),`\n\n${marker}\n${item.message}`);
            this.store.syncEdits();await this.say(item.source,'Saved your mission update; reassessing.');
        }else await this.say(item.source,await this.control({pauseMission:'pause',resumeMission:'resume',cancelMission:'cancel'}[c.name],/[\u3400-\u9fff]/.test(item.message),true));
    }
    pump() {
        if(this.running||this.chatBusy||this.closed||!this.store)return;
        this.store.syncEdits();
        const m=this.store.mission;if(!m||m.status!=='active'||m.retryAt>this.now()||this.agent.bot.health<=0)return;
        const generation=this.generation;
        this.running=this.run(generation).catch(error=>{if(generation===this.generation&&!this.closed)return this.fail(error);}).finally(()=>{this.running=null;});
    }
    tick() {
        if(this.store?.mission&&this.store.syncEdits()) {
            this.interrupt({reason:'Player edited MISSION.md; reassessing mission'}).catch(error=>this.fail(error));
        }
        this.flushInbox();this.pump();
    }
    async fail(error) {
        const m=this.store?.mission;if(!m)return;
        m.errors=(m.errors||0)+1;m.retryAt=this.now()+Math.min(60000,1000*2**Math.min(m.errors,6));m.reason=error.message;
        if(String(error.code||'').startsWith('budget_')){m.status='needs_input';m.reason=`Explicit configured usage budget: ${error.message}`;}
        if(error.code==='context_capacity_insufficient'){m.status='needs_input';m.reason=error.message;}
        this.store.journal('runtime_error',{error:error.stack||error.message,retryAt:m.retryAt,status:m.status});this.store.save();
        if(m.errors===1)await this.say(m.source,m.status==='needs_input'?m.reason:'Mission retained; encountered a connection or runtime error and will retry after backoff.');
    }
    assembleTurnContext({ markActivePageDelivered = false, tools = this.definitions(), terrain } = {}) {
        return buildMissionContext({
            store:this.store,
            bot:this.agent.bot,
            spatialSummary:terrain ? {...this.spatialSummary(),cartography:terrain} : this.spatialSummary(),
            model:this.missionModel(),
            profile:this.agent.prompter?.profile,
            settings,
            tools,
            runtimeLimitTokens:this._runtimeContextTokens,
            languageGuidance:this.languageGuidance(),
            profileGuidance:this.profileGuidance(),
            imageLimit:this.agent.prompter?.profile?.max_context_images??settings.max_context_images??4,
            activeDimension:this.agent.bot?.game?.dimension,
            markActivePageDelivered
        });
    }
    prompt() {
        return this.assembleTurnContext().prompt;
    }
    spatialSummary() {
        if(!this.agent.bot.blockAt||!this.agent.bot.entity.position.floored)return null;
        try{
            const map=survey(this.agent.bot,2);
            return {player:map.player,standingHere:map.standingHere,skyAbove:map.skyAbove,
                localWalkable:map.localWalkable,otherStandingCells:map.otherStandingCells,
                detailTool:'surveyEnvironment / inspectVolume'};
        }catch(error){return {unavailable:error.message};}
    }
    catalog() {
        return new ToolCatalog(this.agent,{hidden, extensions:missionCapabilities(this),executeGame:this.executeOverride});
    }
    definitions(catalog = this.catalog()) {
        return [...missionTools,...catalog.definitions];
    }
    async run(generation) {
        const model=this.missionModel();
        if(!this._customRequest&&model) await probeModelContextWindow(model,{profile:this.agent.prompter?.profile,settings});
        // There is deliberately no step, action-count or wall-clock mission cutoff.
        while(!this.closed&&generation===this.generation) {
            while(this.chatBusy&&!this.closed&&generation===this.generation)await this.chat;
            if(this.closed||generation!==this.generation)return;
            const m=this.store.mission;if(!m||m.status!=='active')return;
            if(this.store.syncEdits())return;
            if(this.agent.bot.health<=0)return;
            if(/^mode:(?:self_preservation|self_defense|cowardice|unstuck)/.test(this.agent.actions?.currentActionLabel||'')) {await this.wait(300);continue;}
            if(m.retryAt>this.now()){await this.wait(Math.min(1000,m.retryAt-this.now()));continue;}
            const terrain = await terrainContext(this.agent);
            if (this.closed || generation !== this.generation) return;
            const catalog=this.catalog();
            const definitions=this.definitions(catalog);
            let ctx,text,calls,usage;
            for(let attempt=0;attempt<5;attempt++) {
                ctx=this.assembleTurnContext({markActivePageDelivered:true,tools:definitions,terrain});
                if(!ctx.fallbackMode&&m.fallbackBudget) m.fallbackBudget=null;
                this.store.journal('model_request',{role:'mission',prompt:ctx.prompt,recent:ctx.recent,tools:definitions,fallbackMode:ctx.fallbackMode,contextBudget:ctx.modelInfo});
                const usageBefore={...(this.agent.prompter?.usage?.byRole?.mission||{})};
                const started=this.now();m.requests++;this.store.save();
                try {
                    [text,calls]=await this.request([{role:'user',attachments:ctx.attachments,content:ctx.userContent}],ctx.prompt,definitions,'mission',{includeFreshState:ctx.includeFreshState});
                    const usageAfter=this.agent.prompter?.usage?.byRole?.mission;
                    usage=usageAfter?Object.fromEntries(Object.entries(usageAfter).filter(([,v])=>typeof v==='number').map(([k,v])=>[k,v-(usageBefore[k]||0)])):null;
                    if(usage?.input>0&&!ctx.includeFreshState&&!ctx.attachments.length) {
                        calibrateTokenEstimator(model,ctx.estimatedInputTokens,usage.input);
                    }
                    this.store.journal('model_response',{role:'mission',durationMs:this.now()-started,text,calls,usage});
                    break;
                } catch(error) {
                    if(!isContextLengthError(error)||attempt>=4) throw error;
                    const learned=recordContextLimitError(model,error,ctx.estimatedInputTokens,ctx.modelInfo.outputReserve);
                    this._runtimeContextTokens=this._runtimeContextTokens?Math.min(this._runtimeContextTokens,learned):learned;
                    this.store.journal('context_budget_adjusted',{role:'mission',error:error.message,learnedTokens:learned,previousEstimatedInputTokens:ctx.estimatedInputTokens});
                }
            }
            while(this.chatBusy&&!this.closed&&generation===this.generation)await this.chat;
            if(this.closed||generation!==this.generation||m.status!=='active')return;
            if(m.errors){m.reason='';m.retryAt=0;}m.errors=0;
            if(!calls.length) {
                m.emptyReplies=(m.emptyReplies||0)+1;m.recovery={reason:'Model returned prose without an executable step. Choose a tool, send messagePlayer, call finishMission, or call needPlayer.',text:chatText(text)};
                this.store.save();await this.wait(Math.min(30000,1000*m.emptyReplies));continue;
            }
            m.emptyReplies=0;
            // Reobserve after each call. Nothing is silently dropped: the journal
            // records deferred calls and the next prompt explicitly explains it.
            const call=calls[0];
            if(calls.length>1)this.store.journal('calls_deferred',{reason:'Execute one call then reobserve',calls:calls.slice(1)});
            const def=definitions.find(d=>d.function.name===call.name);let result;
            try {
                if(!def)throw new Error(`Tool ${call.name} is unavailable`);
                validateArguments(def,call.arguments);
                result=asToolResult(await this.guardedTool(call.name,call.arguments,generation,catalog));
            }catch(error){result=toolResult('failed',error.message,error.code||'tool_error');}
            if(generation!==this.generation)return;
            const state=observation(this.agent.bot),entry={at:this.now(),revision:m.revision,name:call.name,args:call.arguments,result,state};
            m.actions++;m.recent.push(entry);m.recent=m.recent.slice(-128);this.trackFailure(entry,catalog);
            this.store.journal('tool_result',entry);this.store.save();
            if(result.status==='ok'&&call.name==='finishMission'&&result.text.trim()){
                for(const line of result.text.split('\n'))for(const part of line.match(/.{1,115}/gu)||[])await this.say(m.source,part);
            }
            if(m.status!=='active')return;
            await this.wait(25); // yield to chat, cancellation, physics and timers
        }
    }
    trackFailure(entry,catalog=this.catalog()) {
        const m=this.store.mission;
        const p=entry.state.position;
        const fingerprint=digest(JSON.stringify({inventory:entry.state.inventory,dimension:entry.state.dimension,cell:p&&[Math.floor(p.x/4),Math.floor(p.y/4),Math.floor(p.z/4)]}));
        const key=`${entry.name}:${fingerprint}`;
        const failed=['failed','blocked','cancelled'].includes(entry.result.status);
        if(failed) {
            const count=(m.failures[key]||0)+1;m.failures[key]=count;
            m.recovery={reason:entry.result.text,failedAction:entry.name,attempts:count,state:entry.state,instruction:'Change strategy, prerequisites or terrain. A temporary failed step does not cancel the mission.'};
            if(count>=3)m.cooldowns[entry.name]={until:this.now()+60000,reason:entry.result.text};
            return;
        }
        if(m.recovery?.failedAction===entry.name)m.recovery=null;
        if(m.cooldowns[entry.name])delete m.cooldowns[entry.name];
        const isAction=catalog.isAction(entry.name);
        if(!isAction||entry.name==='waitForWorld')return;
        const sig=digest(JSON.stringify(entry.args)),last3=m.recent.slice(-3);
        if(last3.length===3&&last3.every(r=>
            r.revision===entry.revision&&r.name===entry.name&&
            digest(JSON.stringify(r.args))===sig&&
            JSON.stringify(r.state.inventory)===JSON.stringify(entry.state.inventory)&&
            JSON.stringify(r.state.position)===JSON.stringify(entry.state.position)&&
            !(r.result.spatial?.changedCells?.length>0)&&
            !(r.result.spatial?.observedBlockUpdates?.length>0)&&
            r.result.text===entry.result.text
        )) {
            m.cooldowns[entry.name]={until:this.now()+60000,reason:'Repeated consecutive identical actions without observable progress'};
            m.recovery={reason:'No observable progress from repeated consecutive identical action',failedAction:entry.name,instruction:'Use a different action, target, or approach.'};
        }
    }
    async tool(name,args,catalog=this.catalog()) {
        const m=this.store.mission;
        if(name==='readMission'){
            const ctx=this.assembleTurnContext();
            return JSON.stringify(this.store.read(args.page,ctx.fallbackMode?ctx.fallbackBudget:null));
        }
        if(name==='setMissionPlan'||name==='updateMissionPlan'){
            const steps=JSON.parse(args.steps_json);
            const saved=this.store.setPlan(steps,{partial:name==='updateMissionPlan',removeIds:args.remove_ids||[]});
            return JSON.stringify({total:saved.length,next:saved.filter(s=>!['completed','skipped'].includes(s.status)).slice(0,16)});
        }
        if(name==='readMissionPlan'){
            const offset=args.offset||0;if(!Number.isSafeInteger(offset)||offset<0)throw new Error('Offset must be nonnegative');
            const records=m.plan||[];
            return JSON.stringify({records:records.slice(offset,offset+12),total:records.length,nextOffset:offset+12<records.length?offset+12:null});
        }
        if(name==='messagePlayer'){
            if(!args.message?.trim())throw new Error('Message cannot be empty');
            await this.say(m.source,args.message.trim());
            return 'Message sent to player.';
        }
        if(name==='finishMission'){
            if(this.store.syncEdits())throw new Error('Mission changed; inspect updated mission before finishing');
            const ctx=this.assembleTurnContext();
            if(ctx.fallbackMode) {
                const unread=this.store.unreadPages(ctx.fallbackBudget);
                if(unread.length) throw new Error(`Cannot finish mission: the mission exceeds model context capacity and unread pages remain (${unread.join(', ')}). Read all pages with readMission before finishing.`);
            }
            const report=String(args?.report??'').trim();
            this.store.finish(this.agent.bot,report);
            return report;
        }
        if(name==='needPlayer') {
            if(!args.reason?.trim())throw new Error('Provide a reason for needing player input');
            m.status='needs_input';m.reason=args.reason.trim();m.needPlayerKind=args.kind||'input';
            this.store.save();await this.say(m.source,m.reason);return 'Mission saved awaiting player input';
        }
        if(name==='missionNote'){m.notes.push({at:this.now(),text:args.note});this.store.save();return 'Factual note saved; original mission unchanged';}
        if(name==='readMissionNotes'){
            const offset=args.offset||0;if(!Number.isSafeInteger(offset)||offset<0)throw new Error('Offset must be nonnegative');
            return JSON.stringify({notes:m.notes.slice(offset,offset+20),total:m.notes.length,nextOffset:offset+20<m.notes.length?offset+20:null});
        }
        if(name==='readExecutionJournal'){
            const offset=args.offset||0;if(!Number.isSafeInteger(offset)||offset<0)throw new Error('Offset must be nonnegative');
            const file=path.join(this.store.root,'journal.jsonl'),fd=fs.openSync(file,'r'),size=fs.fstatSync(fd).size,buffer=Buffer.alloc(24000);
            let n;try{n=fs.readSync(fd,buffer,0,buffer.length,offset);}finally{fs.closeSync(fd);}
            return JSON.stringify({offset,totalBytes:size,text:buffer.subarray(0,n).toString('utf8'),nextOffset:offset+n<size?offset+n:null});
        }
        if(name==='waitForWorld'){if(args.seconds<1||args.seconds>300)throw new Error('Wait 1..300 seconds then observe again');m.retryAt=this.now()+args.seconds*1000;m.reason=args.reason;this.store.save();await this.wait(args.seconds*1000);return 'Wait ended; verify world state';}
        const commandsAllowed=Boolean(m.commandsAllowed||this.agent.prompter?.profile?.allow_mission_commands===true);
        if(name==='setMode'&&args.mode_name==='cheat'&&args.on&&!commandsAllowed)return toolResult('blocked','Cheat mode requires explicit player or profile authorization for this mission.','command_permission');
        const cooldown=m.cooldowns[name];if(cooldown?.until>this.now())return toolResult('blocked',`Action temporarily cooled down after repeated failures: ${cooldown.reason}. Choose another strategy.`,'strategy_required');
        const action=catalog.isAction(name);
        const run=()=>{this.assertCurrent();return catalog.execute(name,args);};
        if(!action)return run();
        const perform=async()=>{
            const bot=this.agent.bot,targets=[],updates=[];
            const initialDimension=bot.game.dimension;
            const capture=()=>{
                const p=bot.entity.position.floored();
                const centers=[p,...targets.slice(-4)];
                return centers.map(c=>volume(bot,{minX:c.x-1,maxX:c.x+1,minY:c.y-1,maxY:c.y+2,minZ:c.z-1,maxZ:c.z+1}));
            };
            const listener=block=>{
                if(block?.position&&!targets.some(p=>p.equals(block.position)))targets.push(block.position.floored());
            };
            const onMiningTarget=event=>listener({position:event.position});
            const onUpdate=(oldBlock,newBlock)=>{
                if(updates.length<128&&oldBlock?.position&&oldBlock.stateId!==newBlock?.stateId)
                    updates.push({position:oldBlock.position,from:oldBlock.name,to:newBlock?.name,dimension:bot.game.dimension});
            };
            bot.on?.('mining_progress',onMiningTarget);bot.on?.('blockUpdate',onUpdate);bot.on?.('action_dig_target',listener);
            let before;
            try {if(bot.blockAt&&bot.entity.position.floored)before=capture();
                const result=asToolResult(await run());
                if(before) {
                    this.assertCurrent();
                    const after=before.map(v=>volume(bot,v.bounds));
                    const delta=before.flatMap((v,i)=>changes(v,after[i]));
                    result.spatial={position:observation(bot).position,dimension:bot.game.dimension,
                        changedCells:bot.game.dimension===initialDimension?delta:[],observedBlockUpdates:updates,blockUpdatesTruncated:updates.length===128,coverage:'Sampled local volume before action; unseen changes are not included',
                        environment:this.spatialSummary()};
                    if(['failed','blocked'].includes(result.status)) {
                        const p=bot.entity.position.floored();
                        const {cells,...map}=volume(bot,{minX:p.x-2,maxX:p.x+2,minY:p.y-1,maxY:p.y+2,minZ:p.z-2,maxZ:p.z+2});
                        result.spatial.localMap=map;
                        result.spatial.targets=targets.slice(-4).map(p=>interaction(bot,p));
                    }
                }
                return result;
            }finally{bot.off?.('action_dig_target',listener);bot.off?.('blockUpdate',onUpdate);bot.off?.('mining_progress',onMiningTarget);}
        };
        // Existing game actions already own ActionManager. A watchdog interrupts
        // their stale owner, never declares the mission failed or complete.
        const timer=setInterval(()=>{
            const a=this.agent.actions;
            if(a?.executing&&a.progress&&!a.progress.healthy(90000)&&!['smeltItem','followPlayer','stay'].includes(name))a.stop().catch(()=>{});
        },1000);timer.unref?.();
        try {return await withInventory(this,name,args,perform);}finally{clearInterval(timer);}
    }
    async guardedTool(name,args,generation,catalog=this.catalog()) {
        let updatedAt=this.now(),lastInventory=JSON.stringify(observation(this.agent.bot).inventory);
        let timer;const operation={generation,cancelled:false};
        const bot=this.agent.bot;
        // Arm only inside the actual collection, after any inventory preflight.
        // Route attempts, movement and incidental stone are not ore yields.
        let mining;
        const onMining=event=>{
            if(operation.cancelled||this.closed||generation!==this.generation||
                event.type!==args.type.replace(/^minecraft:/,''))return;
            if(!mining) {
                const targets=expected(bot,name,args);
                const count=()=>{const inv=observation(bot).inventory;return targets.reduce((n,k)=>n+(inv[k]||0),0);};
                mining={count,peak:count(),since:this.now(),dimension:bot.game.dimension};
            }
            mining.target=event.position;
            this.store.journal('mining_progress',{...event,dimension:mining.dimension,held:bot.heldItem?.name,amount:mining.count()});
        };
        const watchMiningStall=name==='collectBlocks'&&bot.game?.gameMode!=='creative';
        if(watchMiningStall)bot.on('mining_progress',onMining);
        const expired=new Promise((_,reject)=>{
            timer=setInterval(()=>{
                if(generation!==this.generation||this.closed){operation.cancelled=true;reject(new Error('Action superseded'));return;}
                if(mining&&this.agent.actions?.currentActionLabel==='action:collectBlocks'&&bot.game.dimension===mining.dimension) {
                    const amount=mining.count();
                    if(amount>mining.peak) {
                        mining.peak=amount;mining.since=this.now();
                        this.store.journal('mining_gain',{type:args.type,amount,position:bot.entity.position});
                    }
                    if(this.now()-mining.since>=60000) {
                        operation.cancelled=true;
                        const m=this.store.mission;
                        const {x,y,z}=bot.entity.position;
                        m.lastMiningStall={x,y,z,dimension:mining.dimension,block:args.type,target:mining.target,at:this.now()};
                        const reason=`No inventory gain of ${args.type} for 60s. Use inspectInteraction or surveyEnvironment to inspect the target and surroundings, then choose a different approach or target.`;
                        this.agent.actions.stop().catch(()=>{});
                        reject(Object.assign(new Error(reason),{code:'mining_stalled'}));
                        skipMiningTarget(bot,mining.target,this.now());
                        this.store.save();
                        this.store.journal('mining_stalled',{...m.lastMiningStall,amount});
                        return;
                    }
                }
                const healthy=this.agent.actions?.executing&&this.agent.actions.progress?.healthy(90000);
                const currentInventory=JSON.stringify(observation(this.agent.bot).inventory);
                if(currentInventory!==lastInventory){lastInventory=currentInventory;updatedAt=this.now();}
                // A waiting action is not allowed to monopolise the worker forever.
                // This bounds ONE stalled operation, never total mission duration.
                if(this.now()-updatedAt>120000&&!healthy&&name!=='followPlayer'&&name!=='waitForWorld') {
                    operation.cancelled=true;
                    this.agent.actions?.stop?.().catch(()=>{});
                    reject(new Error('Action stalled without observable progress; replan this step'));
                }
            },250);timer.unref?.();
        });
        try{return await Promise.race([operations.run(operation,()=>this.tool(name,args,catalog)),expired]);}finally{clearInterval(timer);if(watchMiningStall)bot.off('mining_progress',onMining);}
    }
    close() {
        this.closed=true;this.generation++;this.agent.prompter?.cancelPending?.('mission');this.agent.prompter?.cancelPending?.('conversation');
        this.releaseLock?.();
        this.releaseLock=null;
    }
}
