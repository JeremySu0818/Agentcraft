import {activityLines} from './activity.js';
import {remainingUses} from '../library/durability.js';
import {estimateTokens} from '../../models/context_limits.js';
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

function mergeRanges(ranges = []) {
    const valid = ranges
        .filter(r => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] > r[0])
        .map(([s, e]) => [Math.floor(s), Math.floor(e)])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    for (const [s, e] of valid) {
        const last = merged[merged.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e);
        else merged.push([s, e]);
    }
    return merged;
}

function rangeCovered(start, end, ranges = []) {
    if (end <= start) return true;
    return ranges.some(([s, e]) => s <= start && e >= end);
}

function avoidSurrogateSplit(text, start, end) {
    if (end <= start + 1 || end >= text.length) return end;
    const prev = text.charCodeAt(end - 1);
    return prev >= 0xd800 && prev <= 0xdbff ? end - 1 : end;
}

/**
 * Split raw mission text dynamically according to actual model capacity.
 * When no capacity constraint applies or the full text fits, returns a single verbatim range.
 */
export function chunkTextByCapacity(raw, { maxTokens = null, maxChars = null, calibration = 1, estimator = estimateTokens } = {}) {
    const text = String(raw ?? '');
    if (!text) return [{ page: 1, pages: 1, start: 0, end: 0, text: '' }];
    const tokenLimit = Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : null;
    const charLimit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : null;
    const fits = slice => {
        if (charLimit && slice.length > charLimit) return false;
        if (tokenLimit && estimator(slice, calibration) > tokenLimit) return false;
        return true;
    };
    if ((!tokenLimit && !charLimit) || fits(text)) {
        return [{ page: 1, pages: 1, start: 0, end: text.length, text }];
    }
    const ranges = [];
    let start = 0;
    while (start < text.length) {
        let hi = charLimit ? Math.min(text.length, start + charLimit) : text.length;
        if (tokenLimit) {
            // Fast upper-bound clamp using max possible density (~0.25 tokens/char min) then binary search.
            hi = Math.min(hi, start + Math.max(1, tokenLimit * 4));
        }
        let lo = start + 1;
        let best = lo;
        if (fits(text.slice(start, hi))) {
            best = hi;
        } else {
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (fits(text.slice(start, mid))) {
                    best = mid;
                    lo = mid + 1;
                } else {
                    hi = mid - 1;
                }
            }
        }
        let end = avoidSurrogateSplit(text, start, best);
        if (end < text.length && end - start > 64) {
            const windowStart = start + Math.floor((end - start) * 0.85);
            const nl = text.lastIndexOf('\n', end - 1);
            if (nl >= windowStart) end = nl + 1;
        }
        if (end <= start) end = Math.min(text.length, start + 1);
        ranges.push({ start, end, text: text.slice(start, end) });
        start = end;
    }
    const pages = ranges.length;
    return ranges.map((r, i) => ({ page: i + 1, pages, ...r }));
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
                m.readPages ||= [];
                m.readRanges ||= [];
                m.activePage ||= 1;
                delete m.pageSize;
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
            revision:1,activePage:1,readPages:[],readRanges:[],fallbackBudget:null,plan:[],notes:[],recent:[],failures:{},cooldowns:{},retryAt:0,requests:0,actions:0};
        this.state.missions.push(m);this.state.active=id;this.save();this.journal('mission_created',{hash:m.originalHash,chars:raw.length});return m;
    }
    raw() { return fs.readFileSync(path.join(this.root,this.mission.file),'utf8'); }
    chunkRanges(options = null) {
        const raw=this.raw();
        const opts=options||(this.mission?.fallbackBudget?{...this.mission.fallbackBudget}:null);
        return chunkTextByCapacity(raw, opts || {});
    }
    chunks(options = null) {
        return this.chunkRanges(options).map(r=>r.text);
    }
    unreadPages(options = null) {
        const m=this.mission;if(!m)return [];
        const ranges=this.chunkRanges(options);
        if(ranges.length<=1)return [];
        const covered=mergeRanges(m.readRanges||[]);
        if(covered.length) return ranges.filter(r=>!rangeCovered(r.start,r.end,covered)).map(r=>r.page);
        const read=new Set(m.readPages||[]);
        return ranges.filter(r=>!read.has(r.page)).map(r=>r.page);
    }
    recordReadRange(start, end, options = null) {
        const m=this.mission;if(!m)return;
        m.readRanges=mergeRanges([...(m.readRanges||[]),[start,end]]);
        const ranges=this.chunkRanges(options);
        m.readPages=ranges.filter(r=>rangeCovered(r.start,r.end,m.readRanges)).map(r=>r.page);
    }
    read(page, options = null) {
        const raw=this.raw();
        const ranges=this.chunkRanges(options);
        if(!Number.isInteger(page)||page<1||page>ranges.length) throw new Error(`Page must be 1..${ranges.length}`);
        const entry=ranges[page-1];
        if(options&&(options.maxTokens||options.maxChars)) {
            this.mission.fallbackBudget={...(options.maxTokens?{maxTokens:options.maxTokens}:{}),...(options.maxChars?{maxChars:options.maxChars}:{}),...(options.calibration?{calibration:options.calibration}:{})};
        }
        this.mission.activePage=page;
        this.recordReadRange(entry.start,entry.end,options);
        if(!this.mission.readPages.includes(page))this.mission.readPages.push(page);
        this.save();
        return {page,pages:ranges.length,start:entry.start,end:entry.end,totalChars:raw.length,text:entry.text,revision:this.mission.revision};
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
        delete m.pageSize;m.fallbackBudget=null;m.activePage=1;
        for(const entry of m.recent)entry.revision ??= m.revision;
        m.revision++;atomic(path.join(this.root,m.id,`revision-${m.revision}.md`),raw);
        m.originalHash=digest(raw);m.readPages=[];m.readRanges=[];m.plan=[];m.failures={};m.cooldowns={};
        m.retryAt=0;m.recovery=null;
        if(!['cancelled','paused'].includes(m.status)){
            m.reason='';m.status='active';delete m.completedAt;delete m.report;
        }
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
        this.mission.reason='';this.mission.retryAt=0;this.mission.recovery=null;
        this.mission.completedAt=this.now();
        this.mission.report=String(report||'').trim();
        this.save();
        this.journal('mission_completed',{report:this.mission.report,state:observation(bot)});
    }
}
