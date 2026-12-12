import {activityLines} from './activity.js';
import {remainingUses} from '../library/durability.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const digest = value => createHash('sha256').update(String(value)).digest('hex');
export function atomic(file, value) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    const tmp = `${file}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeFileSync(fd, value); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
}
export function inventory(bot) {
    const counts = {};
    const window=bot.currentWindow;
    if(window&&window.id!==0&&Number.isInteger(window.inventoryStart)) {
        // Container player slots are authoritative until Mineflayer mirrors them
        // back at close. This also keeps furnace progress visible to watchdogs.
        for(const item of window.slots.slice(window.inventoryStart,window.inventoryEnd).filter(Boolean))counts[item.name]=(counts[item.name]||0)+item.count;
        for(const slot of [5,6,7,8,45]) {
            const item=bot.inventory?.slots?.[slot];if(item)counts[item.name]=(counts[item.name]||0)+item.count;
        }
        return counts;
    }
    // inventory.items() excludes equipped armour in some Mineflayer versions.
    const items = bot.inventory?.slots || bot.inventory?.items?.() || [];
    for (const [index,item] of items.entries()) {
        if(!item||(items.length>=46&&index<5))continue; // Exclude crafting-grid/output previews.
        counts[item.name] = (counts[item.name] || 0) + item.count;
    }
    return counts;
}
export function observation(bot) {
    const p = bot.entity?.position;
    return {dimension: bot.game?.dimension, gameMode: bot.game?.gameMode, position: p && {x:p.x,y:p.y,z:p.z},
        health:bot.health, food:bot.food, emptySlots:bot.inventory?.emptySlotCount?.(), inventory:inventory(bot),
        equipped:Object.fromEntries(['head','torso','legs','feet','hand','off-hand'].map(slot=>
            [slot,bot.inventory?.slots?.[bot.getEquipmentDestSlot?.(slot)]?.name??null])),
        durability:(bot.inventory?.slots||[]).flatMap((item,slot)=>{
            const remaining=remainingUses(bot,item);
            return remaining==null?[]:[{slot,item:item.name,remaining}];
        })};
}

const VALID_PLAN_STATUSES = new Set(['pending', 'in_progress', 'completed', 'skipped']);

// Mission authority is independent of conversation memory and its load_memory switch.
export class MissionStore {
    constructor(root, world, {now=Date.now, agentName='Agent'}={}) {
        this.root = path.join(root, digest(world)); this.world=world; this.now=now; this.agentName=agentName;
        this.file=path.join(this.root,'state.json');
        this.state={version:1,world,missions:[],active:null,places:[],explored:[],portalBuilds:[],inbox:[]};
        if(fs.existsSync(this.file)) {
            const state=JSON.parse(fs.readFileSync(this.file,'utf8'));
            if(state.version!==1 || state.world!==world) throw new Error('Mission state version/world mismatch; preserved for recovery');
            state.missions ||= [];
            state.places ||= [];
            state.explored ||= [];
            state.portalBuilds ||= [];
            state.inbox ||= [];
            for(const m of state.missions) {
                if(!Array.isArray(m.plan) && Array.isArray(m.goals)) {
                    m.plan=m.goals.map(g=>({
                        id:g.id,
                        description:g.description,
                        status:g.status==='completed'?'completed':'pending',
                        dependencies:Array.isArray(g.dependencies)?g.dependencies:[],
                        ...(g.note?{note:g.note}:{}),
                        updatedAt:g.verifiedAt||m.createdAt
                    }));
                }
                m.plan ||= [];
                if(Array.isArray(m.portalBuilds) && m.portalBuilds.length) {
                    for(const job of m.portalBuilds) {
                        const duplicate=state.portalBuilds.some(existing=>
                            existing.dimension===job.dimension&&existing.x===job.x&&existing.y===job.y&&existing.z===job.z&&existing.axis===job.axis);
                        if(!duplicate)state.portalBuilds.push(job);
                    }
                }
            }
            this.state=state;
        }
    }
    save() { atomic(this.file, JSON.stringify(this.state,null,2)+'\n'); }
    get mission() { return this.state.missions.find(m=>m.id===this.state.active); }
    journal(type, data={}) {
        fs.mkdirSync(this.root,{recursive:true});
        const entry={at:this.now(),type,mission:this.state.active,agent:this.agentName,...data};
        if(data.type!==undefined){entry.block=data.type;entry.type=type;}
        fs.appendFileSync(path.join(this.root,'journal.jsonl'),JSON.stringify(entry)+'\n',{mode:0o600});
        try {
            const lines=activityLines(entry);
            if(lines.length)fs.appendFileSync(path.join(this.root,'activity.log'),lines.join('\n')+'\n',{mode:0o600});
            if(this.printActivity)for(const line of activityLines(entry,{compact:true}))console.log(line);
        } catch(error) {
            if(!this.activityWarning)console.warn('Activity log:',error.message);
            this.activityWarning=true;
        }
    }
    create(raw, source, originMessageId=null) {
        if(typeof raw!=='string'||!raw.trim()) throw new Error('Mission needs the original player request');
        if(originMessageId) {
            const prior=this.state.missions.find(m=>m.originMessageId===originMessageId);
            if(prior)return prior;
        }
        if(this.mission && !['completed','cancelled'].includes(this.mission.status)) {
            this.mission.status='paused'; this.mission.reason='Superseded by a new player mission; retained';
        }
        const id=randomUUID(), file=path.join(this.root,id,'MISSION.md');
        atomic(file,raw); // No truncation, summarisation, or model rewriting.
        atomic(path.join(this.root,id,'revision-1.md'),raw);
        const m={id,source,originMessageId,file:path.relative(this.root,file),originalHash:digest(raw),createdAt:this.now(),status:'active',
            revision:1,pageSize:32768,readPages:[],plan:[],notes:[],recent:[],failures:{},cooldowns:{},retryAt:0,requests:0,actions:0};
        this.state.missions.push(m);this.state.active=id;this.save();this.journal('mission_created',{hash:m.originalHash,chars:raw.length});return m;
    }
    raw() { return fs.readFileSync(path.join(this.root,this.mission.file),'utf8'); }
    chunks() {
        // Character pages also handle a huge prompt consisting of one long line.
        const raw=this.raw(), pages=[];
        // Retain source IDs for missions created by older clients.
        const size=this.mission.pageSize||2400;
        for(let i=0;i<raw.length;i+=size) pages.push(raw.slice(i,i+size));
        return pages;
    }
    read(page) {
        const pages=this.chunks();
        if(!Number.isInteger(page)||page<1||page>pages.length) throw new Error(`Page must be 1..${pages.length}`);
        this.mission.readPages ||= [];
        if(!this.mission.readPages.includes(page))this.mission.readPages.push(page);
        this.save();
        return {page,pages:pages.length,text:pages[page-1],revision:this.mission.revision};
    }
    syncEdits() {
        const m=this.mission;if(!m)return false;
        if(!fs.existsSync(path.join(this.root,m.file))) {
            if(m.sourceMissing)return false;
            m.sourceMissing=true;m.status='needs_input';m.reason='MISSION.md is missing; restore the original file before resuming';this.save();this.journal('source_missing');return true;
        }
        if(m.sourceMissing){m.sourceMissing=false;this.save();}
        const raw=this.raw();if(digest(raw)===m.originalHash)return false;
        if(!raw.trim()) {m.status='needs_input';m.reason='MISSION.md is empty';this.save();return true;}
        m.pageSize=32768;m.revision++;atomic(path.join(this.root,m.id,`revision-${m.revision}.md`),raw);
        m.originalHash=digest(raw);m.readPages=[];m.plan=[];m.recent=[];m.failures={};m.cooldowns={};
        m.reason='';m.retryAt=0;m.recovery=null;
        if(m.status!=='cancelled')m.status='active';
        this.journal('player_file_revision',{revision:m.revision,hash:m.originalHash});this.save();return true;
    }
    setPlan(steps, {partial=false, removeIds=[]}={}) {
        if(!this.mission)throw new Error('No active mission');
        if(!Array.isArray(steps))throw new Error('Plan steps must be an array');
        if(!Array.isArray(removeIds)||removeIds.some(id=>typeof id!=='string'||!id.trim()))throw new Error('removeIds must be an array of step IDs');
        if(!partial&&!steps.length)throw new Error('Provide a non-empty plan array');
        this.mission.plan ||= [];
        const existingMap=new Map(this.mission.plan.map(s=>[s.id,s]));
        const incomingIds=new Set();
        const removeSet=new Set(removeIds);
        const now=this.now();
        const normalizeStep=s=>{
            if(!s||typeof s!=='object'||Array.isArray(s))throw new Error('Each plan step must be an object');
            if(typeof s.id!=='string'||!s.id.trim())throw new Error('Each plan step requires a non-empty id');
            if(incomingIds.has(s.id))throw new Error(`Duplicate plan step id '${s.id}'`);
            incomingIds.add(s.id);
            const prev=!removeSet.has(s.id)?existingMap.get(s.id):null;
            const description=s.description!==undefined?s.description:prev?.description;
            const status=s.status!==undefined?s.status:(prev?.status??'pending');
            const dependencies=s.dependencies!==undefined?s.dependencies:(prev?.dependencies??[]);
            const note=s.note!==undefined?s.note:prev?.note;
            const unchanged=prev && prev.description===description && prev.status===status &&
                JSON.stringify(prev.dependencies||[])===JSON.stringify(dependencies) && prev.note===note;
            return {
                id:s.id,
                description,
                status,
                dependencies,
                ...(note!==undefined?{note}:{}),
                updatedAt:unchanged?(prev.updatedAt??now):now
            };
        };
        const normalizedIncoming=steps.map(normalizeStep);
        const nextPlan=partial
            ?[...this.mission.plan.filter(s=>!removeSet.has(s.id)&&!incomingIds.has(s.id)),...normalizedIncoming]
            :normalizedIncoming;
        const ids=new Set(nextPlan.map(s=>s.id));
        if(ids.size!==nextPlan.length)throw new Error('Duplicate plan step IDs');
        for(const s of nextPlan) {
            if(typeof s.description!=='string'||!s.description.trim())throw new Error(`Plan step '${s.id}' requires a description`);
            if(!VALID_PLAN_STATUSES.has(s.status))throw new Error(`Invalid status '${s.status}' for plan step '${s.id}'`);
            if(!Array.isArray(s.dependencies)||s.dependencies.some(d=>typeof d!=='string'||!ids.has(d)||d===s.id))
                throw new Error(`Invalid dependency in plan step '${s.id}'`);
            if(s.note!==undefined&&typeof s.note!=='string')throw new Error(`Plan step '${s.id}' note must be a string`);
        }
        const visiting=new Set(), done=new Set(), byId=new Map(nextPlan.map(s=>[s.id,s]));
        const visit=id=>{
            if(visiting.has(id))throw new Error('Cyclic plan dependencies');
            if(done.has(id))return;
            visiting.add(id);
            for(const dep of byId.get(id).dependencies)visit(dep);
            visiting.delete(id);
            done.add(id);
        };
        for(const s of nextPlan)visit(s.id);
        this.mission.plan=nextPlan;
        this.save();
        this.journal('plan_updated',{total:nextPlan.length,partial});
        return this.mission.plan;
    }
    finish(bot, report='') {
        if(!this.mission)throw new Error('No active mission');
        this.mission.status='completed';
        this.mission.completedAt=this.now();
        this.mission.report=String(report||'').trim();
        this.save();
        this.journal('mission_completed',{report:this.mission.report,state:observation(bot)});
    }
}
