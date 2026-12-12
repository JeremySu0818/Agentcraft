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
    const tolerance=Math.min(5,Math.max(1,args.closeness??2));
    const distance=()=>bot.entity.position.distanceTo(end);
    // One bounded segment per observation. Never route through unknown unloaded terrain.
    if(distance()<=tolerance)return 'Already at destination '+end;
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
                .find(p=>safeFloor(bot.blockAt(p.offset(0,-1,0)))&&air(bot.blockAt(p))&&air(bot.blockAt(p.offset(0,1,0))));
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

export async function scout(runtime,bot,remember) {
    const dimension=bot.game.dimension;
    if(!/^(minecraft:)?the_nether$/.test(dimension))return blocked('Enter the Nether before scouting bastions.');
    const names=['polished_blackstone_bricks','cracked_polished_blackstone_bricks','gilded_blackstone','chiseled_polished_blackstone','chest','magma_cube_spawner','spawner','gold_block'];
    const ids=names.map(n=>bot.registry.blocksByName[n]?.id).filter(Number.isInteger);
    const hits=bot.findBlocks({matching:ids,maxDistance:72,count:512}).map(p=>({p,name:bot.blockAt(p)?.name}));
    const candidates=hits.filter(h=>['chest','gilded_blackstone','gold_block','spawner'].includes(h.name)).map(h=>{
        const local=new Set(hits.filter(o=>o.p.distanceTo(h.p)<24).map(o=>o.name));
        const masonry=[...local].some(n=>n?.includes('blackstone'));
        const score=(local.has('gilded_blackstone')?5:0)+(local.has('gold_block')?4:0)+(local.has('spawner')?2:0)+(h.name==='chest'?3:0);
        return {...h,score:masonry?score:0};
    }).filter(h=>h.score>0).sort((a,b)=>b.score-a.score);
    if(candidates.length) {
        const p=candidates[0].p;
        await remember({name:'堡壘候選 '+p,kind:'candidate',...coords(p),note:'尚待確認，檢查附近箱子與結構'});
        return JSON.stringify({dimension,confirmed:false,candidates:candidates.slice(0,12),instruction:'Inspect the structure and loot chest before recording a verified bastion.'});
    }
    const explored=runtime.store.state.explored;
    const sectors=explored.filter(e=>e.dimension===dimension&&e.block==='bastion');
    const origin=sectors[0]?.from||coords(bot.entity.position);
    const last=sectors.at(-1);
    const continuing=last?.moving&&last.attempts<5;
    const index=continuing?last.index:(last?.index??-1)+1;
    const angle=index*2.399963229728653,radius=48+24*Math.floor(index/6);
    const target=continuing?last.target:{x:Math.round(origin.x+radius*Math.cos(angle)),y:Math.round(Math.max(35,Math.min(85,origin.y))),z:Math.round(origin.z+radius*Math.sin(angle))};
    const sector={dimension,block:'bastion',index,from:coords(bot.entity.position),target,at:Date.now(),attempts:continuing?last.attempts+1:1};
    explored.push(sector);runtime.store.save();
    const result=await travel(runtime,bot,target);
    sector.moving=result.status==='partial';runtime.store.save();
    return result.status==='blocked'?result:partial('No confirmed bastion. Survey again from '+bot.entity.position+' toward '+JSON.stringify(target));
}

export function frame(origin) {
    const corners=[],required=[],opening=[],order=[];
    for(let y=0;y<5;y++)for(let x=0;x<4;x++) {
        const p=origin.offset(x,y,0);
        if(y>0&&y<4&&x>0&&x<3){opening.push(p);continue;}
        const corner=(x===0||x===3)&&(y===0||y===4);
        (corner?corners:required).push(p);
        order.push({p,corner});
    }
    return {corners,required,opening,order};
}
function clearSite(bot,origin) {
    const top=(bot.game.minY??-64)+(bot.game.height??384);
    if(origin.y+5>=top)return false;
    for(let x=0;x<4;x++)for(const z of [-1,0,1]) {
        const p=origin.offset(x,0,z);
        if(!safeFloor(bot.blockAt(p.offset(0,-1,0))))return false;
        for(let y=z===0?5:0;y<top-origin.y;y++)if(!air(bot.blockAt(p.offset(0,y,0))))return false;
    }
    const {order,opening}=frame(origin);
    return order.every(({p,corner})=>{
        const b=bot.blockAt(p);
        return air(b)||b?.name==='obsidian'||(corner&&safeFloor(b));
    })&&opening.every(p=>air(bot.blockAt(p))||bot.blockAt(p)?.name==='nether_portal');
}
export async function buildPortal(runtime,bot,args,remember) {
    if(!/^(minecraft:)?overworld$/.test(bot.game.dimension))return blocked('Build at the Overworld surface.');
    const given=['x','y','z'].filter(k=>args[k]!=null);
    if(given.length&&given.length!==3)return blocked('Provide all three origin coordinates or none.');
    const here=bot.entity.position.floored();
    let origin=given.length?new Vec3(args.x,args.y,args.z):null;
    const saved=runtime.store.mission.portalOrigin;
    if(!origin&&saved)origin=new Vec3(saved.x,saved.y,saved.z);
    if(!origin) {
        for(const dz of [2,-2,3,-3,4,-4,5,-5]) {
            origin=[-1,-2,0,-3,1,-4,2,-5].map(x=>here.offset(x,0,dz)).find(p=>clearSite(bot,p));
            if(origin)break;
        }
    }
    if(!origin||origin.distanceTo(here)>9||!clearSite(bot,origin))return blocked('Move to a flat sky-open 4×3 site. For a saved frame return to '+(origin||'the surface')+' or specify a new origin.');
    const {order,opening,required}=frame(origin);
    runtime.store.mission.portalOrigin=coords(origin);
    await remember({name:'主世界傳送門施工基準',kind:'portal_site',...coords(origin),note:'沿 X 軸，向上 5 格，Z 固定'});
    const active=()=>opening.every(p=>bot.blockAt(p)?.name==='nether_portal');
    const intact=()=>required.every(p=>bot.blockAt(p)?.name==='obsidian');
    if(!active()) {
        const missing=required.filter(p=>air(bot.blockAt(p))).length;
        if((inventory(bot).obsidian||0)<missing)return blocked('Need '+missing+' obsidian for remaining frame.');
        for(const {p,corner} of order) {
            runtime.assertCurrent();
            if(!air(bot.blockAt(p)))continue;
            const inv=inventory(bot);
            const left=required.filter(q=>air(bot.blockAt(q))).length;
            const type=!corner?'obsidian':['cobblestone','dirt','cobbled_deepslate','stone','netherrack'].find(n=>inv[n])||(inv.obsidian>left?'obsidian':null);
            if(!type)return blocked('Bring solid corner supports or extra obsidian. Resume from '+origin);
            if(bot.entity.position.distanceTo(p)>4.2)await runtime.execute('goToCoordinates',{x:p.x,y:origin.y,z:p.z+(here.z<p.z?-1:1),closeness:1});
            await runtime.execute('placeBlockAt',{type,...coords(p)});
            await runtime.wait(100);
            if(bot.blockAt(p)?.name!==type)return blocked('Placement not confirmed at '+p+'. Change approach and resume from '+origin);
        }
        if(!intact()||!opening.every(p=>air(bot.blockAt(p))))return blocked('Frame or opening failed verification.');
        const lighter=bot.inventory.items().find(i=>i.name==='flint_and_steel');
        if(!lighter)return blocked('Craft flint_and_steel then resume.');
        const base=origin.offset(1,0,0);
        if(bot.entity.position.distanceTo(base)>3)await runtime.execute('goToCoordinates',{...coords(base.offset(0,0,here.z<origin.z?-1:1)),closeness:1});
        await bot.equip(lighter,'hand');
        await bot.activateBlock(bot.blockAt(base),new Vec3(0,1,0),new Vec3(.5,1,.5));
        for(let n=0;n<20&&!active();n++)await runtime.wait(100);
    }
    if(!intact()||!active())return blocked('Ignition not confirmed. Recheck the frame and retry.');
    await remember({name:'主世界傳送門',kind:'portal',...coords(opening[0])});
    return 'Verified 10 obsidian and 6 nether_portal blocks at '+origin;
}
