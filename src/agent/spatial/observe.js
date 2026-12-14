import { worldQueries } from '../library/world_queries.js';
import {Vec3} from 'vec3';
import pf from 'mineflayer-pathfinder';
const pos=p=>({x:p.x,y:p.y,z:p.z});
const key=p=>p.toString();
const airNames=new Set(['air','cave_air','void_air']);
export function cell(bot,p) {
    const b=worldQueries().blockAt(bot, p);
    if(!b)return {position:pos(p),loaded:false};
    return {position:pos(p),loaded:true,name:b.name,state:b.stateId,
        properties:b.getProperties?.()||{},shapes:b.shapes|| (b.boundingBox==='block'?[[0,0,0,1,1,1]]:[]),
        fluid:/^(water|lava)$/.test(b.name),fluidSource:/^(water|lava)$/.test(b.name)?Number(b.getProperties?.().level)===0:undefined,hazard:/lava|fire|magma|cactus|campfire|powder_snow/.test(b.name)};
}
export function stand(bot,p) {
    // Conservative full standing body, 0.6 wide and 1.8 high.
    const box=[p.x+.2,p.y,p.z+.2,p.x+.8,p.y+1.8,p.z+.8];
    const problems=[];
    for(let x=Math.floor(box[0]);x<Math.ceil(box[3]);x++)
    for(let y=Math.floor(box[1]-.01);y<Math.ceil(box[4]);y++)
    for(let z=Math.floor(box[2]);z<Math.ceil(box[5]);z++){
        const c=cell(bot,new Vec3(x,y,z));
        if(!c.loaded){problems.push({reason:'unloaded',...c.position});continue;}
        if(c.fluid||c.hazard)problems.push({reason:c.name,...c.position});
        for(const s of c.shapes)if(s[0]+x<box[3]&&s[3]+x>box[0]&&s[1]+y<box[4]&&s[4]+y>box[1]+.001&&s[2]+z<box[5]&&s[5]+z>box[2])
            problems.push({reason:'collision',name:c.name,...c.position});
    }
    const floor=cell(bot,p.offset(0,-1,0));
    const supported=floor.loaded&&floor.shapes.some(s=>s[4]>=.999&&s[0]<=.2&&s[3]>=.8&&s[2]<=.2&&s[5]>=.8);
    return {position:pos(p),standing:!problems.length&&supported,supported,problems};
}
export function sky(bot,p) {
    const top=(bot.game.minY??-64)+(bot.game.height??384);
    for(let y=p.y;y<top;y++){
        const c=cell(bot,new Vec3(p.x,y,p.z));
        if(!c.loaded)return {status:'unknown',at:c.position};
        if(!airNames.has(c.name))return {status:'blocked',block:c.name,at:c.position};
    }
    return {status:'open'};
}
export function interaction(bot,p,reach=4.5) {
    const target=cell(bot,p),eye=bot.entity.position.offset(0,bot.entity.eyeHeight??(bot.entity.isSneaking?1.27:1.62),0);
    const faces=[];
    if(!target.loaded)return {target,faces,reason:'unloaded'};
    for(const shape of (target.shapes.length?target.shapes:[[0,0,0,1,1,1]]).slice(0,8))
    for(const [axis,sign,label] of [[0,-1,'west'],[0,1,'east'],[1,-1,'down'],[1,1,'up'],[2,-1,'north'],[2,1,'south']]) {
        const q=p.offset((shape[0]+shape[3])/2,(shape[1]+shape[4])/2,(shape[2]+shape[5])/2);
        q[['x','y','z'][axis]]=p[['x','y','z'][axis]]+(sign>0?shape[axis+3]-.001:shape[axis]+.001);
        const distance=eye.distanceTo(q);
        let visible=null,obstruction=null;
        if(bot.world?.raycast) {
            const hit=bot.world.raycast(eye,q.minus(eye).normalize(),distance+.02);
            visible=(Boolean(hit?.position?.equals(p))||(target.fluid&&!hit))&&(eye[['x','y','z'][axis]]-q[['x','y','z'][axis]])*sign>0;
            if(hit&&!visible)obstruction={position:pos(hit.position),name:hit.name};
        }
        faces.push({face:label,point:pos(q),distance:+distance.toFixed(2),withinReach:distance<=reach,visible,obstruction});
    }
    const adjacent=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].map(d=>cell(bot,p.offset(...d)));
    return {target,faces,adjacent,canInteract:faces.some(f=>f.withinReach&&f.visible===true),
        note:'A nearby coordinate does not imply a reachable face. Fluid samples are aim points, not solid support. fluidSource distinguishes source blocks from flowing liquid. Null visibility means raycast unavailable.'};
}
export function volume(bot,bounds) {
    const {minX,minY,minZ,maxX,maxY,maxZ}=bounds;
    const sizes=[maxX-minX+1,maxY-minY+1,maxZ-minZ+1];
    if(!Object.values(bounds).every(Number.isSafeInteger)||sizes.some(n=>n<1||n>24)||sizes.reduce((a,b)=>a*b,1)>4096)throw new Error('Use integer inclusive bounds, maximum 24 per axis and 4096 cells');
    const cells=[],palette=[],index=new Map(),layers=[];
    for(let y=minY;y<=maxY;y++){
        const rows=[];
        for(let z=minZ;z<=maxZ;z++){
            const row=[];
            for(let x=minX;x<=maxX;x++){
                const c=cell(bot,new Vec3(x,y,z));cells.push(c);
                const {position,...entry}=c,s=JSON.stringify(entry);
                if(!index.has(s)){index.set(s,palette.length);palette.push(entry);}
                row.push(index.get(s).toString(36));
            }
            rows.push(row.join(' '));
        }
        layers.push({y,rows});
    }
    return {bounds,dimension:bot.game.dimension,at:Date.now(),format:'Absolute coordinates. +X east, +Y up, +Z south. Each layer has fixed Y, rows advance Z, columns advance X. Base36 IDs reference palette. Unknown is not air.',palette,layers,cells};
}
export function survey(bot,radius=4) {
    radius=Math.max(1,Math.min(6,radius));
    const p=bot.entity.position.floored(),region=volume(bot,{minX:p.x-radius,maxX:p.x+radius,minY:p.y-2,maxY:p.y+3,minZ:p.z-radius,maxZ:p.z+radius});
    const stands=new Map();
    for(let x=p.x-radius;x<=p.x+radius;x++)for(let z=p.z-radius;z<=p.z+radius;z++)for(let y=p.y-1;y<=p.y+1;y++){
        const q=new Vec3(x,y,z);if(stand(bot,q).standing)stands.set(key(q),q);
    }
    const start=stands.get(key(p)),visited=new Set(start?[key(start)]:[]),queue=start?[start]:[];
    while(queue.length){
        const q=queue.shift();
        for(const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]])for(const y of [0,-1]){
            // Same level or one-block drop. Step-ups require a path query.
            const next=q.offset(x,y,z),k=key(next);
            if(stands.has(k)&&!visited.has(k)&&(y===0||stand(bot,q.offset(x,0,z)).problems.length===0)){visited.add(k);queue.push(next);}
        }
    }
    const {cells,...grid}=region;
    return {...grid,player:{position:pos(bot.entity.position),yaw:bot.entity.yaw,pitch:bot.entity.pitch},
        skyAbove:sky(bot,p.offset(0,2,0)),standingHere:stand(bot,p),
        localWalkable:[...visited].map(k=>pos(stands.get(k))),otherStandingCells:[...stands].filter(([k])=>!visited.has(k)).map(([,v])=>pos(v)),
        note:'Walkable is conservative local geometry, not a global path proof. Other standing cells may need steps, swimming, digging or bridging. Unknown chunks remain unknown.'};
}
export function routePreview(bot,args) {
    if(!['x','y','z'].every(k=>Number.isFinite(args[k]))||args.radius!=null&&(!Number.isFinite(args.radius)||args.radius<0||args.radius>4))throw new Error('Finite target and radius 0..4 required');
    const movements=new pf.Movements(bot);
    movements.canDig=Boolean(args.allowDig);movements.allow1by1towers=Boolean(args.allowPlace);
    if(!args.allowPlace)movements.scafoldingBlocks=[];
    const goal=new pf.goals.GoalNear(args.x,args.y,args.z,args.radius??1);
    const gen=bot.pathfinder.getPathFromTo(movements,bot.entity.position,goal,{timeout:200,tickTimeout:40,searchRadius:48});
    const {result}=gen.next().value;gen.return?.();
    return {status:result.status,complete:result.status==='success',computedOnly:true,
        nodes:result.visitedNodes,cost:result.cost,path:(result.path||[]).slice(0,80).map(n=>({x:n.x,y:n.y,z:n.z,break:n.toBreak,place:n.toPlace})),
        targetStanding:stand(bot,new Vec3(args.x,args.y,args.z).floored()),note:'Partial path is not proof of arrival. Query is bounded to avoid blocking physics.'};
}
export function changes(before,after) {
    const old=new Map(before.cells.map(c=>[JSON.stringify(c.position),c]));
    return after.cells.flatMap(c=>{
        const a=old.get(JSON.stringify(c.position));
        return JSON.stringify(a)===JSON.stringify(c)?[]:[{position:c.position,before:a,after:c}];
    });
}
