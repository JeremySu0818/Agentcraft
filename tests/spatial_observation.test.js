import test from 'node:test';
import assert from 'node:assert/strict';
import {Vec3} from 'vec3';
import {cell,stand,volume,survey,interaction,changes} from '../src/agent/spatial/observe.js';
import {frame,portalSite} from '../src/agent/autonomy/expedition.js';
const full=[[0,0,0,1,1,1]];
function fixture(){
 const blocks=new Map();
 const bot={game:{dimension:'overworld',minY:0,height:100},entity:{position:new Vec3(.5,1,.5),height:1.8,yaw:0,pitch:0},
 blockAt:p=>{
 const name=blocks.has(p.toString())?blocks.get(p.toString()):(p.y===0?'stone':'air');
 if(name===null)return null;
 return {name,boundingBox:name==='stone'?'block':'empty',stateId:name==='air'?0:1,shapes:name==='stone'?full:[],getProperties:()=>({})};
 }};
 return {blocks,bot};
}
test('collision, unknown, water, low ceilings and disconnected floors are explicit',()=>{
 const {bot,blocks}=fixture(),p=new Vec3(0,1,0);
 assert.equal(stand(bot,p).standing,true);
 blocks.set('(0, 2, 0)','stone');assert.equal(stand(bot,p).standing,false);
 blocks.set('(0, 2, 0)',null);assert.equal(stand(bot,p).problems[0].reason,'unloaded');
 blocks.set('(0, 2, 0)','water');assert.ok(stand(bot,p).problems.some(p=>p.reason==='water'));
 blocks.delete('(0, 2, 0)');
 for(let z=-2;z<=2;z++)blocks.set(new Vec3(1,1,z).toString(),'stone');
 const map=survey(bot,2);
 assert.ok(map.localWalkable.some(p=>p.x===0));assert.ok(!map.localWalkable.some(p=>p.x===2));
 assert.ok(map.otherStandingCells.some(p=>p.x===2));
});
test('volume is absolute reversible geometry and unloaded cells never become air',()=>{
 const {bot,blocks}=fixture();
 const bounds={minX:-1,maxX:1,minY:0,maxY:2,minZ:-1,maxZ:1};
 blocks.set('(1, 1, 1)',null);
 const before=volume(bot,bounds);
 assert.ok(before.palette.some(p=>!p.loaded));
 blocks.set('(0, 1, 0)','stone');
 const after=volume(bot,bounds),delta=changes(before,after);
 assert.equal(delta.length,1);assert.equal(delta[0].after.name,'stone');
 assert.equal(before.layers.length,3);assert.equal(before.layers[1].rows.length,3);
 assert.throws(()=>volume(bot,{...bounds,maxX:99}));
});
test('interaction distinguishes occlusion from distance and standing nearby',()=>{
 const {bot,blocks}=fixture(),p=new Vec3(2,1,0);
 blocks.set(p.toString(),'stone');
 bot.world={raycast:()=>({position:new Vec3(1,1,0),name:'stone'})};
 const blocked=interaction(bot,p);
 assert.equal(blocked.canInteract,false);
 assert.ok(blocked.faces.some(f=>f.obstruction?.position.x===1));
 bot.world.raycast=()=>({position:p,name:'stone'});
 assert.equal(interaction(bot,p).canInteract,true);
 bot.entity.position=new Vec3(30,1,0);
 assert.equal(interaction(bot,p).canInteract,false);
});
test('portal axis, sizes, partial frames and underground requirements remain independent',()=>{
 const {bot,blocks}=fixture(),origin=new Vec3(0,1,0);
 const f=frame(origin,'z',5,6);
 assert.equal(f.required.length,14);assert.equal(f.opening.length,12);
 assert.ok(f.required.every(p=>p.x===0));
 blocks.set('(-1, 3, 0)','stone');
 let site=portalSite(bot,origin,{axis:'z',width:5,height:6,requireSky:false});
 assert.equal(site.valid,true); // Side obstruction outside body clearance
 site=portalSite(bot,origin,{axis:'z',width:5,height:6,requireSky:true});
 assert.ok(site.problems.some(p=>p.reason==='sky_blocked'));
});
test('liquid aiming does not invent a solid collision face or confuse flow with a source',()=>{
 const {bot}=fixture(),p=new Vec3(2,1,0);
 bot.blockAt=q=>q.equals(p)?{name:'lava',stateId:40,shapes:[],getProperties:()=>({level:0})}:{name:'air',shapes:[]};
 bot.world={raycast:()=>null};
 let r=interaction(bot,p);
 assert.equal(r.canInteract,true);assert.equal(r.target.fluidSource,true);assert.equal(r.target.shapes.length,0);
 bot.world.raycast=()=>({name:'stone',position:new Vec3(1,1,0)});
 assert.equal(interaction(bot,p).canInteract,false);
});
