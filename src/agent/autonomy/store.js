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
    return {dimension: bot.game?.dimension, position: p && {x:p.x,y:p.y,z:p.z},
        health:bot.health, food:bot.food, inventory:inventory(bot),
        equipped:Object.fromEntries(['head','torso','legs','feet','hand','off-hand'].map(slot=>
            [slot,bot.inventory?.slots?.[bot.getEquipmentDestSlot?.(slot)]?.name??null])),
        durability:(bot.inventory?.slots||[]).flatMap((item,slot)=>{
            const remaining=remainingUses(bot,item);
            return remaining==null?[]:[{slot,item:item.name,remaining}];
        })};
}

// Mission authority is independent of conversation memory and its load_memory switch.
export class MissionStore {
    constructor(root, world, {now=Date.now}={}) {
        this.root = path.join(root, digest(world)); this.world=world; this.now=now;
        this.file=path.join(this.root,'state.json'); this.state={version:1,world,missions:[],active:null,places:[],explored:[],inbox:[]};
        if(fs.existsSync(this.file)) {
            const state=JSON.parse(fs.readFileSync(this.file,'utf8'));
            if(state.version!==1 || state.world!==world) throw new Error('Mission state version/world mismatch; preserved for recovery');
            this.state=state;
        }
    }
    save() { atomic(this.file, JSON.stringify(this.state,null,2)+'\n'); }
    get mission() { return this.state.missions.find(m=>m.id===this.state.active); }
    journal(type, data={}) {
        fs.mkdirSync(this.root,{recursive:true});
        const entry={at:this.now(),type,mission:this.state.active,...data};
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
            revision:1,pageSize:32768,specs:[],reviewed:[],goals:[],notes:[],recent:[],failures:{},cooldowns:{},retryAt:0,requests:0,actions:0};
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
        m.originalHash=digest(raw);m.readPages=[];m.reviewed=[];m.specs=[];m.goals=[];m.recent=[];m.failures={};m.cooldowns={};
        if(m.status!=='cancelled')m.status='active';
        this.journal('player_file_revision',{revision:m.revision,hash:m.originalHash});this.save();return true;
    }
    compile(page, requirements) {
        if(!this.mission.readPages?.includes(page))throw new Error('Read the original page before reviewing its requirements');
        if(!Array.isArray(requirements)||!requirements.length) throw new Error('List the requirements or explicitly record this page as contextual background');
        for(const r of requirements) {
            if(!r||!['constraint','objective','context','acceptance'].includes(r.kind)||typeof r.text!=='string'||!r.text.trim()) throw new Error('Each requirement needs kind and text');
        }
        const m=this.mission;m.specs=m.specs.filter(s=>s.page!==page);
        requirements.forEach((r,i)=>m.specs.push({id:`p${page}r${i+1}`,page,kind:r.kind,text:r.text}));
        if(!m.reviewed.includes(page))m.reviewed.push(page);
        this.save();return {reviewed:m.reviewed.length,total:this.chunks().length};
    }
    get compiled() { return this.mission?.reviewed.length===this.chunks().length; }
    plan(goals, {partial=false}={}) {
        if(!this.compiled)throw new Error('Read and compile every source page before planning');
        if(!Array.isArray(goals)||!goals.length)throw new Error('Provide a nonempty goal graph');
        const ids=new Set(goals.map(g=>g.id));if(ids.size!==goals.length)throw new Error('Duplicate goal IDs');
        const specs=new Set(this.mission.specs.map(s=>s.id));
        for(const g of goals) {
            if(typeof g.id!=='string'||!g.id||typeof g.description!=='string'||!g.description.trim()||!Array.isArray(g.dependencies)||!Array.isArray(g.sources)||!g.sources.length||g.sources.some(s=>!specs.has(s)))throw new Error('Each goal needs id, description, dependencies and valid source requirement IDs');
            if(g.dependencies.some(d=>!ids.has(d)||d===g.id))throw new Error('Invalid goal dependency');
            if(!Array.isArray(g.checks)||!g.checks.length)throw new Error('Each goal requires verifiable completion checks');
            if(g.final!==undefined&&typeof g.final!=='boolean')throw new Error('final must be boolean');
            for(const c of g.checks)validateCheck(c);
        }
        const visiting=new Set(),done=new Set(),byId=new Map(goals.map(g=>[g.id,g]));
        const visit=id=>{if(visiting.has(id))throw new Error('Cyclic goal dependencies');if(done.has(id))return;visiting.add(id);byId.get(id).dependencies.forEach(visit);visiting.delete(id);done.add(id);};
        goals.forEach(g=>visit(g.id));
        for(const s of this.mission.specs.filter(s=>!partial&&['objective','acceptance'].includes(s.kind)))
            if(!goals.some(g=>g.sources.includes(s.id)))throw new Error(`Requirement ${s.id} has no goal`);
        if(!partial&&!goals.some(g=>g.final!==false))throw new Error('At least one final outcome must be verified');
        const old=new Map(this.mission.goals.map(g=>[g.id,g]));
        this.mission.goals=goals.map(g=>{
            const previous=old.get(g.id),same=previous&&JSON.stringify(previous.checks)===JSON.stringify(g.checks)&&previous.description===g.description&&JSON.stringify(previous.dependencies)===JSON.stringify(g.dependencies);
            return {id:g.id,description:g.description,checks:g.checks,dependencies:g.dependencies,sources:g.sources,final:g.final??true,status:same?previous.status:'pending',...(same?{evidence:previous.evidence,verifiedAt:previous.verifiedAt}:{})};
        });
        this.save();return this.mission.goals;
    }
    verifyGoal(id, bot) {
        const g=this.mission.goals.find(g=>g.id===id);if(!g)throw new Error('Unknown goal');
        if(g.status==='completed'&&g.final===false&&g.evidence)return g;
        if(g.dependencies.some(id=>this.mission.goals.find(g=>g.id===id).status!=='completed'))throw new Error('Finish dependencies first');
        const missing=g.checks.filter(c=>!this.check(c,bot));
        if(missing.length)throw new Error(`Completion evidence missing: ${JSON.stringify(missing)}`);
        g.status='completed';g.verifiedAt=this.now();
        g.evidence={state:observation(bot),actions:this.mission.recent.filter(r=>g.checks.some(c=>c.type==='tool'&&c.name===r.name&&r.result.status==='ok'&&(!c.contains||r.result.text.includes(c.contains))))};
        this.save();this.journal('goal_verified',{goal:id,checks:g.checks,evidence:g.evidence});return g;
    }
    check(c,bot) {
        const state=observation(bot);
        if(c.type==='inventory')return (state.inventory[c.item.replace(/^minecraft:/,'')]||0)>=c.count;
        if(c.type==='equipment')return bot.inventory?.slots?.[bot.getEquipmentDestSlot(c.slot)]?.name===c.item.replace(/^minecraft:/,'');
        if(c.type==='dimension')return String(state.dimension).replace(/^minecraft:/,'')===c.dimension.replace(/^minecraft:/,'');
        if(c.type==='position')return this.check({type:'dimension',dimension:c.dimension},bot)&&state.position&&Math.hypot(state.position.x-c.x,state.position.y-c.y,state.position.z-c.z)<=c.radius;
        if(c.type==='block')return this.check({type:'dimension',dimension:c.dimension},bot)&&bot.blockAt(new bot.entity.position.constructor(c.x,c.y,c.z))?.name===c.item.replace(/^minecraft:/,'');
        if(c.type==='tool')return this.mission.recent.some(r=>r.name===c.name&&r.result.status==='ok'&&r.at>this.mission.createdAt&&(!c.contains||r.result.text.includes(c.contains)));
        return false;
    }
    validateFinish(bot) {
        if(!this.compiled||!this.mission.goals.length||this.mission.goals.some(g=>g.status!=='completed'))throw new Error('All source pages and goals must be verified first');
        if(!this.mission.goals.some(g=>g.final!==false))throw new Error('At least one final outcome must be verified');
        for(const s of this.mission.specs.filter(s=>['objective','acceptance'].includes(s.kind)))
            if(!this.mission.goals.some(g=>g.sources.includes(s.id)))throw new Error(`Original requirement ${s.id} still has no verified goal`);
        // Item/equipment/position outcomes must still be true at mission completion.
        for(const g of this.mission.goals.filter(g=>g.final!==false))
            for(const c of g.checks) {
                const historical=c.type==='tool'&&g.evidence?.actions?.some(r=>r.name===c.name&&r.result.status==='ok'&&(!c.contains||r.result.text.includes(c.contains)));
                if(!historical&&!this.check(c,bot))throw new Error(`Final condition no longer true for ${g.id}: ${JSON.stringify(c)}`);
            }
        return true;
    }
    finish(bot) {
        this.validateFinish(bot);
        this.mission.status='completed';this.save();this.journal('mission_completed');
    }
}
function validateCheck(c) {
    if(!c||!['inventory','equipment','dimension','position','block','tool'].includes(c.type))throw new Error('Unsupported evidence check');
    if(['inventory','equipment','block'].includes(c.type)&&typeof c.item!=='string')throw new Error('Evidence needs item/block name');
    if(c.type==='inventory'&&(!Number.isSafeInteger(c.count)||c.count<1))throw new Error('Inventory count must be positive');
    if(c.type==='equipment'&&!['head','torso','legs','feet','hand','off-hand'].includes(c.slot))throw new Error('Invalid equipment slot');
    if(['position','dimension','block'].includes(c.type)&&typeof c.dimension!=='string')throw new Error('Evidence needs dimension');
    if(['position','block'].includes(c.type)&&!['x','y','z'].every(k=>Number.isFinite(c[k])))throw new Error('Invalid evidence coordinates');
    if(c.type==='position'&&(!Number.isFinite(c.radius)||c.radius<0||c.radius>16))throw new Error('Position radius must be 0..16');
    if(c.type==='tool'&&typeof c.name!=='string')throw new Error('Tool evidence needs a name');
    if(c.type==='tool'&&c.contains!==undefined&&typeof c.contains!=='string')throw new Error('Tool evidence contains must be a string, e.g. "Broke 2/2 oak_log"');
}
