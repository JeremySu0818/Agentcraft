import { worldQueries } from '../library/world_queries.js';
import {provisionPortal,SUPPORT_BLOCKS} from './portal_materials.js';
import WalkToCoordinates from '../commands/tools/walk_to_coordinates.js';
import {sky,stand,interaction} from '../spatial/observe.js';
import {Vec3} from 'vec3';
import {toolResult} from '../tool_result.js';
import {inventory} from './store.js';

const blocked=text=>toolResult('blocked',text,'expedition_blocked');
const partial=text=>toolResult('partial',text,'continue_exploration');
const air=b=>['air','cave_air','void_air'].includes(b?.name);
const safeFloor=b=>b?.boundingBox==='block'&&!/magma|campfire|cactus|powder_snow/.test(b.name);
const coords=p=>({x:p.x,y:p.y,z:p.z});

export async function travel(runtime,bot,args) {
    const end=new Vec3(args.x,args.y,args.z),dimension=bot.game.dimension;
    const tolerance=Math.min(5,Math.max(.25,args.closeness??1));
    const distance=()=>bot.entity.position.distanceTo(end);
    // One bounded segment per observation. Never route through unknown unloaded terrain.
    if(distance()<=tolerance)return 'Within requested radius '+tolerance+' of '+end+'; no movement performed. This does not prove block-face access. Position '+bot.entity.position;
    const start=bot.entity.position.clone(),delta=end.minus(start);
    const direction=Math.atan2(delta.z,delta.x);
    const length=Math.min(24,Math.hypot(delta.x,delta.z));
    const tried=[];
    for(const turn of [0,0.65,-0.65,1.2,-1.2]) {
        runtime.assertCurrent();
        if(bot.game.dimension!==dimension)return blocked('Dimension changed. Recheck destination.');
        let target=end;
        if(distance()>26||turn!==0) {
            const angle=direction+turn;
            const waypoint=start.offset(Math.cos(angle)*length,Math.max(-8,Math.min(8,delta.y)),Math.sin(angle)*length).floored();
            target=[0,1,-1,2,-2,3,-3,4,-4,5,-5,6,-6,7,-7,8,-8].map(y=>waypoint.offset(0,y,0))
                .find(p=>safeFloor(worldQueries().blockAt(bot, p.offset(0,-1,0)))&&air(worldQueries().blockAt(bot, p))&&air(worldQueries().blockAt(bot, p.offset(0,1,0))));
            if(!target)continue;
        }
        tried.push(coords(target));
        try{await runtime.execute('goToCoordinates',{...coords(target),closeness:target===end?tolerance:1});}
        catch(error){runtime.assertCurrent();tried.push(error.message);}
        runtime.assertCurrent();
        if(bot.game.dimension!==dimension)return blocked('Dimension changed. Recheck destination.');
        if(distance()<=tolerance)return 'Reached '+end;
        if(bot.entity.position.distanceTo(start)>3)return partial('Reached waypoint '+bot.entity.position+'; continue to '+end);
    }
    return blocked('No safe progress. Bridge, tunnel or change elevation. Attempts: '+JSON.stringify(tried));
}

export async function exploreStructure(runtime,bot,args,remember) {
    const cleanName=String(args?.name||'').trim();
    if(!cleanName)throw new Error('Specify a structure name.');
    if(!Array.isArray(args?.markers)||!args.markers.length||args.markers.length>16)
        throw new Error('Provide 1 to 16 block marker names.');
    const markerNames=[...new Set(args.markers.map(m=>String(m).replace(/^minecraft:/,'').trim()).filter(Boolean))];
    const ids=markerNames.map(n=>bot.registry?.blocksByName?.[n]?.id).filter(Number.isInteger);
    if(!ids.length)throw new Error('No provided block markers exist in this Minecraft version.');
    const dimension=bot.game.dimension;
    const radius=Math.max(16,Math.min(96,args.radius??72));
    const hits=worldQueries().findBlocks(bot, {matching:ids,maxDistance:radius,count:512})
        .map(p=>({p,name:worldQueries().blockAt(bot, p)?.name}));
    const botPos=bot.entity.position;
    const scored=hits.map(h=>{
        const local=hits.filter(o=>o.p.distanceTo(h.p)<24);
        const matchedMarkers=[...new Set(local.map(o=>o.name).filter(Boolean))];
        const score=matchedMarkers.length*10+Math.min(local.length,20);
        return {...h,matchedMarkers,score,dist:h.p.distanceTo(botPos)};
    }).sort((a,b)=>b.score-a.score||a.dist-b.dist);
    const candidates=[];
    for(const c of scored) {
        if(candidates.every(kept=>kept.p.distanceTo(c.p)>=12))candidates.push(c);
    }
    if(candidates.length) {
        const top=candidates[0];
        if(remember) {
            await remember({
                name:`candidate-${cleanName}-${top.p.x}-${top.p.y}-${top.p.z}`,
                kind:'candidate',
                ...coords(top.p),
                note:`Markers: ${top.matchedMarkers.join(', ')}. Unconfirmed until inspected.`
            });
        }
        return JSON.stringify({
            dimension,
            name:cleanName,
            confirmed:false,
            candidates:candidates.slice(0,8).map(c=>({position:coords(c.p),block:c.name,matchedMarkers:c.matchedMarkers,score:c.score})),
            note:'Candidates are unconfirmed until inspected.'
        });
    }
    const explored=runtime.store.state.explored;
    const tag=`structure:${cleanName}`;
    const sectors=explored.filter(e=>e.dimension===dimension&&e.block===tag);
    const origin=sectors[0]?.from||coords(botPos);
    const last=sectors.at(-1);
    const continuing=last?.moving&&last.attempts<5;
    const index=continuing?last.index:(last?.index??-1)+1;
    const angle=index*2.399963229728653,range=48+24*Math.floor(index/6);
    const hasYRange=args.minY!=null||args.maxY!=null;
    const targetY=hasYRange
        ?Math.round(Math.max(args.minY??-64,Math.min(args.maxY??320,origin.y)))
        :Math.round(origin.y);
    const target=continuing?last.target:{x:Math.round(origin.x+range*Math.cos(angle)),y:targetY,z:Math.round(origin.z+range*Math.sin(angle))};
    const sector={dimension,block:tag,index,from:coords(botPos),target,at:Date.now(),attempts:continuing?last.attempts+1:1};
    explored.push(sector);runtime.store.save();
    const result=await travel(runtime,bot,target);
    sector.moving=result.status==='partial';runtime.store.save();
    return result.status==='blocked'?result:partial(`No ${cleanName} markers found nearby. Survey again from ${bot.entity.position} toward ${JSON.stringify(target)}`);
}

export function frame(origin,axis='x',width=4,height=5) {
    const corners=[],required=[],opening=[],order=[];
    for(let y=0;y<height;y++)for(let u=0;u<width;u++) {
        const p=axis==='x'?origin.offset(u,y,0):origin.offset(0,y,u);
        if(y>0&&y<height-1&&u>0&&u<width-1){opening.push(p);continue;}
        const corner=(u===0||u===width-1)&&(y===0||y===height-1);
        (corner?corners:required).push(p);order.push({p,corner});
    }
    return {corners,required,opening,order};
}
export function portalSite(bot,origin,options) {
    const {axis,width,height,requireSky}=options;
    const problems=[],geometry=frame(origin,axis,width,height);
    const required=new Set(geometry.required.map(String));
    for(const {p,corner} of geometry.order) {
        const b=worldQueries().blockAt(bot, p);
        if(!b)problems.push({position:coords(p),reason:'unloaded'});
        else if(!air(b)&&!(required.has(String(p))&&b.name==='obsidian')&&!(corner&&safeFloor(b)))
            problems.push({position:coords(p),reason:'frame_obstructed',block:b.name});
    }
    for(const p of geometry.opening){
        const b=worldQueries().blockAt(bot, p);
        if(!b||!air(b)&&b.name!=='nether_portal')problems.push({position:coords(p),reason:b?'opening_obstructed':'unloaded',block:b?.name});
    }
    for(let u=0;u<width;u++)for(const side of [-1,1]){
        const p=axis==='x'?origin.offset(u,0,side):origin.offset(side,0,u);
        const standing=stand(bot,p);
        if(!standing.standing)problems.push({position:coords(p),reason:'approach_unavailable',details:standing});
        if(requireSky) {
            const evidence=sky(bot,p.offset(0,2,0));
            if(evidence.status!=='open')problems.push({position:coords(p),reason:'sky_'+evidence.status,evidence});
        }
    }
    for(const {p} of geometry.order.filter(v=>v.p.y===origin.y))
        if(!safeFloor(worldQueries().blockAt(bot, p.offset(0,-1,0))))problems.push({position:coords(p),reason:'foundation_missing'});
    if(requireSky)for(const {p} of geometry.order.filter(v=>v.p.y===origin.y+height-1)){
        const evidence=sky(bot,p.offset(0,1,0));if(evidence.status!=='open')problems.push({position:coords(p),reason:'sky_'+evidence.status,evidence});
    }
    return {valid:problems.length===0,problems};
}
export async function buildPortal(runtime,bot,args,remember) {
    const dim=bot.game.dimension;
    if(/^(minecraft:)?the_end$/.test(dim))return blocked('Nether portals cannot activate in the End.');
    const provided=['x','y','z'].filter(k=>args[k]!=null);
    if(provided.length&&provided.length!==3)throw new Error('Provide all origin coordinates or none.');
    const targetStore=runtime.store.state||runtime.store.mission;
    const jobs=targetStore.portalBuilds||=[];
    const explicit=provided.length===3;
    const saved=jobs.findLast(j=>j.dimension===dim&&(!explicit||(j.x===args.x&&j.y===args.y&&j.z===args.z))&&
        (!args.axis||args.axis===j.axis)&&(!args.width||args.width===j.width)&&(!args.height||args.height===j.height));
    const options={axis:args.axis||saved?.axis||'x',width:args.width??saved?.width??4,
        height:args.height??saved?.height??5,requireSky:args.requireSky??saved?.requireSky??false};
    if(!['x','z'].includes(options.axis)||![options.width,options.height].every(Number.isSafeInteger)||
        options.width<4||options.width>23||options.height<5||options.height>23)throw new Error('Axis x or z; outer width 4..23, height 5..23.');
    let origin=explicit?new Vec3(args.x,args.y,args.z):saved?new Vec3(saved.x,saved.y,saved.z):null;
    const here=bot.entity.position.floored();
    if(!origin){
        for(const axis of args.axis?[args.axis]:['x','z']){
            options.axis=axis;
            for(const dx of [-2,2,-4,4,0])for(const dz of [-2,2,-4,4,0]){
                const p=here.offset(dx,0,dz);if(portalSite(bot,p,options).valid){origin=p;break;}
                if(origin)break;
            }
            if(origin)break;
        }
    }
    if(!origin)return toolResult('blocked','No suitable nearby site. Use surveyEnvironment, select a site, prepare terrain and specify x,y,z.','portal_site');
    const site=portalSite(bot,origin,options);
    if(!site.valid)return toolResult('blocked','Site needs preparation. Inspect reported coordinates; obstacles are left for the planner.','portal_site',{site,origin:coords(origin),options});
    const {order,required,opening}=frame(origin,options.axis,options.width,options.height);
    let job=saved;
    if(!job){job={dimension:dim,...coords(origin),...options,placed:[],status:'building'};jobs.push(job);}
    Object.assign(job,options);job.status='building';
    targetStore.portalBuilds=jobs;runtime.store.save?.();
    await remember({name:`portal-site-${origin.x}-${origin.y}-${origin.z}-${options.axis}`,kind:'portal_site',...coords(origin),note:JSON.stringify(options)});
    const intact=()=>required.every(p=>worldQueries().blockAt(bot, p)?.name==='obsidian');
    const active=()=>opening.every(p=>worldQueries().blockAt(bot, p)?.name==='nether_portal'&&
        (!worldQueries().blockAt(bot, p).getProperties?.().axis||worldQueries().blockAt(bot, p).getProperties().axis===options.axis));
    const missing=required.filter(p=>worldQueries().blockAt(bot, p)?.name!=='obsidian').length;
    const creative=bot.game?.gameMode==='creative';
    if(!creative&&args.gatherMaterials!==false&&!active()) {
        const excluded=new Set(jobs.filter(j=>j.dimension===dim).flatMap(j=>frame(new Vec3(j.x,j.y,j.z),j.axis,j.width,j.height).order.map(v=>v.p.toString())));
        // Preserve each construction foundation and both approach strips too.
        for(const j of jobs.filter(j=>j.dimension===dim))for(let u=-1;u<=j.width;u++)
            for(let side=-2;side<=2;side++)for(let y=-2;y<=j.height;y++){
                const p=new Vec3(j.x,j.y,j.z).offset(j.axis==='x'?u:side,y,j.axis==='x'?side:u);
                excluded.add(p.toString());
            }
        const materials=await provisionPortal(runtime,bot,{obsidian:missing,
            cornerCount:order.filter(v=>v.corner&&air(worldQueries().blockAt(bot, v.p))).length,
            excluded,radius:Math.max(4,Math.min(64,args.materialRadius??32)),job});
        runtime.assertCurrent();
        if(materials.status!=='ok')return {...materials,job};
        const recheck=portalSite(bot,origin,options);
        if(!recheck.valid)return toolResult('blocked','Materials acquired; the site changed during provisioning. Inspect and prepare it before resuming.','portal_site',{site:recheck,job});
    }
    if(!creative&&(inventory(bot).obsidian||0)<missing)return toolResult('blocked','Need '+missing+' more frame obsidian.','portal_material',{origin:coords(origin),options});
    const normal=options.axis==='x'?new Vec3(0,0,1):new Vec3(1,0,0);
    const approach=async p=>{
        const candidates=[];
        for(let dy=-4;dy<=0;dy++)for(const side of [-1,1])for(const distance of [1,2]) {
            const q=p.plus(normal.scaled(side*distance)).offset(0,dy,0);
            if(stand(bot,q).standing)candidates.push(q);
        }
        candidates.sort((a,b)=>a.distanceTo(bot.entity.position)-b.distanceTo(bot.entity.position));
        for(const q of candidates.slice(0,6)) {
            if((runtime.agent?.blocked_actions||[]).some(n=>['walkToCoordinates','goToCoordinates'].includes(n.replace(/^!/,''))))
                return false;
            // A standard skill may compose the walking primitive even when
            // the model-facing building tool group is disabled.
            const result=runtime.agent?.actions?
                await new WalkToCoordinates().execute(runtime.agent,q.x,q.y,q.z,0,12000):
                await runtime.execute('walkToCoordinates',{...coords(q),closeness:0,timeoutMs:12000});
            runtime.assertCurrent();
            if(bot.entity.position.distanceTo(q.offset(.5,0,.5))<1.5)return true;
            if(result.status==='cancelled')return false;
        }
        return false;
    };
    if(!active()){
        for(const {p,corner} of order){
            runtime.assertCurrent();
            if(!air(worldQueries().blockAt(bot, p)))continue;
            const inv=inventory(bot),left=required.filter(q=>worldQueries().blockAt(bot, q)?.name!=='obsidian').length;
            const type=!corner?'obsidian':creative?(SUPPORT_BLOCKS.find(n=>bot.registry?.blocksByName?.[n])||'cobblestone'):(SUPPORT_BLOCKS.find(n=>inv[n])||(inv.obsidian>left?'obsidian':null));
            if(!type)return toolResult('blocked','Supply solid corner supports or extra obsidian.','portal_support',{job});
            if(!await approach(p))return toolResult('blocked','No usable approach for placement. Prepare an access platform.','portal_approach',{target:coords(p),job});
            const result=await runtime.execute('placeBlockAt',{type,...coords(p)});
            await runtime.wait(120);
            if(worldQueries().blockAt(bot, p)?.name!==type)return toolResult('blocked','Placement not confirmed. Inspect exact target and support faces, then resume.','portal_place',{target:coords(p),result,interaction:interaction(bot,p),job});
            job.placed.push(coords(p));runtime.store.save?.();
        }
        if(!intact()||!opening.every(p=>air(worldQueries().blockAt(bot, p))))return toolResult('blocked','Frame/opening changed. Inspect and repair before ignition.','portal_geometry',{job});
        const lighter=bot.inventory.items().find(i=>i.name==='flint_and_steel');
        if(!lighter&&!creative)return blocked('Need flint_and_steel to ignite.');
        const base=options.axis==='x'?origin.offset(1,0,0):origin.offset(0,0,1);
        if(!await approach(base))return blocked('No ignition approach.');
        if(lighter)await bot.equip(lighter,'hand');
        const face=interaction(bot,base).faces.find(f=>f.face==='up'&&f.withinReach&&f.visible);
        if(!face)return toolResult('blocked','Top face for ignition is occluded or out of reach.','portal_ignition',{interaction:interaction(bot,base),job});
        await bot.lookAt(new Vec3(face.point.x,face.point.y,face.point.z));
        await bot.activateBlock(worldQueries().blockAt(bot, base),new Vec3(0,1,0),new Vec3(.5,1,.5));
        for(let n=0;n<30&&!active();n++)await runtime.wait(100);
    }
    if(!intact()||!active())return toolResult('blocked','Ignition not confirmed.','portal_ignition',{job});
    job.status='complete';runtime.store.save?.();
    await remember({name:`portal-${origin.x}-${origin.y}-${origin.z}-${options.axis}`,kind:'portal',...coords(opening[0]),note:JSON.stringify(options)});
    return 'Verified '+required.length+' obsidian and '+opening.length+' nether_portal blocks at '+origin;
}
