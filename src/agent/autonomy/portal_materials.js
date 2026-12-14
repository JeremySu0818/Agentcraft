import { worldQueries } from '../library/world_queries.js';
// Internal buildPortal provisioning. This module has no model-facing tool.
import {Vec3} from 'vec3';
import {toolResult,asToolResult} from '../tool_result.js';
import {inventory} from './store.js';
import {interaction,stand} from '../spatial/observe.js';
import {remainingUses} from '../library/durability.js';
import {pickupNearbyItems} from '../library/skills.js';
import WalkToCoordinates from '../commands/tools/walk_to_coordinates.js';

const xyz=p=>({x:p.x,y:p.y,z:p.z});
const solid=b=>b?.shapes?.some(s=>s[4]===1&&s[0]===0&&s[3]===1&&s[2]===0&&s[5]===1);
const block=(text,details={})=>toolResult('blocked',text,'portal_material',details);
export const SUPPORT_BLOCKS=[
    'cobblestone','cobbled_deepslate','stone','dirt','netherrack',
    'blackstone','basalt','deepslate','sandstone','red_sandstone','end_stone',
    'andesite','diorite','granite','tuff',
    'oak_planks','spruce_planks','birch_planks','jungle_planks','acacia_planks',
    'dark_oak_planks','mangrove_planks','cherry_planks','bamboo_planks','crimson_planks','warped_planks'
];
const GATHERABLE_SUPPORT=['dirt','cobblestone','stone','cobbled_deepslate','netherrack'];

async function approach(runtime,bot,p) {
    if(interaction(bot,p,4).canInteract)return true;
    const candidates=[];
    for(let dx=-2;dx<=2;dx++)for(let dz=-2;dz<=2;dz++)for(let dy=-1;dy<=1;dy++){
        const q=p.offset(dx,dy,dz);
        if(stand(bot,q).standing)candidates.push(q);
    }
    candidates.sort((a,b)=>a.distanceTo(bot.entity.position)-b.distanceTo(bot.entity.position));
    for(const q of candidates.slice(0,4)){
        await new WalkToCoordinates().execute(runtime.agent,q.x,q.y,q.z,0,10000);
        runtime.assertCurrent?.();
        if(interaction(bot,p,4).canInteract)return true;
    }
    return false;
}
async function useWater(runtime,bot,p,action) {
    return runtime.agent.actions.runAction('action:portal-water',async()=>{
        runtime.assertCurrent?.();
        const name=action==='pour'?'water_bucket':'bucket';
        const item=bot.inventory.items().find(i=>i.name===name);
        if(!item)return block('Missing '+name);
        const view=interaction(bot,p,4),face=view.faces.find(f=>f.visible&&f.withinReach);
        if(!face)return block('Water operation occluded',{diagnostic:view});
        await bot.equip(item,'hand');
        await bot.lookAt(new Vec3(face.point.x,face.point.y,face.point.z));
        await bot.activateItem();
        await runtime.wait(400);
        return toolResult('partial','Bucket used; verify actual inventory and world.');
    });
}
export async function provisionPortal(runtime,bot,{obsidian,cornerCount,excluded,radius=32,job={}}) {
    if(bot.game?.gameMode==='creative')return toolResult('ok','Creative mode: portal materials available.');
    const dimension=bot.game.dimension;
    job.materialRequirements={obsidian,cornerCount,radius};runtime.store.save?.();
    const stock=()=>inventory(bot);
    const update=(phase,extra={})=>{
        runtime.store.journal?.('portal_material_progress',{phase,dimension,...extra,inventory:stock()});
    };
    if((runtime.agent.blocked_actions||[]).some(n=>['goToCoordinates','walkToCoordinates'].includes(n.replace(/^!/,''))))
        return block('Portal material navigation is disabled by the profile.');
    if(!stock().flint_and_steel){
        const result=asToolResult(await runtime.execute('craftRecipe',{recipe_name:'flint_and_steel',num:1}));
        if(!stock().flint_and_steel)return block('Need flint_and_steel, or iron_ingot and flint to craft it.',{result});
    }
    const supportCount=()=>SUPPORT_BLOCKS.reduce((n,k)=>n+(stock()[k]||0),0)+Math.max(0,(stock().obsidian||0)-obsidian);
    if((stock().obsidian||0)>=obsidian&&supportCount()>=cornerCount)return toolResult('ok','Frame materials already available.');
    // Try crafting a suitable pickaxe from available ingredients before reporting a prerequisite.
    let picks=()=>bot.inventory.items().filter(i=>/^(diamond|netherite)_pickaxe$/.test(i.name)&&(remainingUses(bot,i)??1)>=1)
        .sort((a,b)=>(remainingUses(bot,b)??1)-(remainingUses(bot,a)??1));
    if((stock().obsidian||0)<obsidian&&!picks().length)await runtime.execute('craftRecipe',{recipe_name:'diamond_pickaxe',num:1});
    if((stock().obsidian||0)<obsidian&&!picks().length)return block('Need a usable diamond/netherite pickaxe or materials to craft one.');
    const id=n=>bot.registry.blocksByName[n]?.id;
    const find=name=>id(name)==null?[]:worldQueries().findBlocks(bot, {matching:id(name),maxDistance:radius,count:256});
    const attempted=new Set();
    const waterPlaced=job.materialWaterSources||=[];
    job.materialWaterSources=waterPlaced;
    const protectedFrame=p=>excluded.has(p.toString())||
        [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].some(d=>worldQueries().blockAt(bot, p.offset(...d))?.name==='nether_portal');
    let lastReason;
    while((stock().obsidian||0)<obsidian||supportCount()<cornerCount){
        runtime.assertCurrent?.();
        if(bot.game.dimension!==dimension)return block('Dimension changed during provisioning.');
        const gatheringSupport=(stock().obsidian||0)>=obsidian;
        const canHoldTarget=gatheringSupport
            ?bot.inventory.emptySlotCount()>=1||bot.inventory.items().some(i=>SUPPORT_BLOCKS.includes(i.name)&&i.count<(i.stackSize||64))
            :bot.inventory.emptySlotCount()>=1||bot.inventory.items().some(i=>i.name==='obsidian'&&i.count<(i.stackSize||64));
        if(!canHoldTarget)return block('Free at least one inventory slot before provisioning.');
        const target=(gatheringSupport?GATHERABLE_SUPPORT.flatMap(find):find('obsidian'))
            .find(p=>!protectedFrame(p)&&!attempted.has(p.toString()));
        if(target){
            attempted.add(target.toString());
            if(!await approach(runtime,bot,target)){lastReason={target:xyz(target),diagnostic:interaction(bot,target)};continue;}
            const below=worldQueries().blockAt(bot, target.offset(0,-1,0));
            if(!below||below.name==='lava'&&!worldQueries().findBlock(bot, {matching:id('water'),point:target,maxDistance:2})){
                lastReason={target:xyz(target),reason:'Unknown or lava below without protective water'};continue;
            }
            const before=gatheringSupport?supportCount():stock().obsidian||0;
            const result=await runtime.agent.actions.runAction('action:portal-obsidian',async()=>{
                runtime.assertCurrent?.();
                const pick=(gatheringSupport
                    ?bot.inventory.items().filter(i=>i.name.endsWith('_pickaxe')&&(remainingUses(bot,i)??1)>=1)
                        .sort((a,b)=>(remainingUses(bot,b)??1)-(remainingUses(bot,a)??1))
                    :picks())[0];
                if(!pick&&!gatheringSupport)return block('Replace depleted diamond/netherite pickaxe.');
                const actual=worldQueries().blockAt(bot, target);
                if(!actual||(gatheringSupport?!GATHERABLE_SUPPORT.includes(actual.name):actual.name!=='obsidian'))return block('Target changed; inspect again.');
                const face=interaction(bot,target,4).faces.find(f=>f.visible&&f.withinReach);
                if(!face)return block('Target face is no longer accessible.');
                if(pick)await bot.equip(pick,'hand');
                await bot.lookAt(new Vec3(face.point.x,face.point.y,face.point.z));
                if(!actual.canHarvest(pick?.type??bot.heldItem?.type))return block('Tool cannot harvest target.');
                await bot.dig(actual,true,'raycast');
                // Dig completion precedes both entity spawn and inventory
                // acknowledgement. A current can also move the item while
                // pathfinder is approaching its original position.
                for (let attempt=0;attempt<3;attempt++) {
                    runtime.assertCurrent?.();
                    await pickupNearbyItems(bot,false);
                    for (let tick=0;tick<5;tick++) {
                        const count = gatheringSupport ? supportCount() : stock().obsidian || 0;
                        if (count > before) return toolResult('ok','Confirmed material pickup.');
                        await runtime.wait(100);
                    }
                }
                return block('Mining ended without a confirmed material pickup.');
            });
            runtime.assertCurrent?.();
            const gained=(gatheringSupport?supportCount():stock().obsidian||0)-before;
            update('mine',{target:xyz(target),gained,result});
            if(gained<=0)lastReason={target:xyz(target),reason:'No confirmed inventory gain',result};
            if(!gatheringSupport&&!picks().length)return block('Pickaxe needs replacement.',{lastReason});
            continue;
        }
        if(gatheringSupport)break;
        // Produce more only from verified source lava. Never pour into flowing lava.
        const lava=find('lava').find(p=>Number(worldQueries().blockAt(bot, p)?.getProperties?.().level)===0&&!attempted.has(p.toString()));
        if(!lava)break;
        attempted.add(lava.toString());
        if(!/^(minecraft:)?overworld$/.test(dimension))return block('Water conversion is supported here only in the Overworld. Mine existing obsidian or provide materials.');
        if(!stock().water_bucket){
            if(!stock().bucket)await runtime.execute('craftRecipe',{recipe_name:'bucket',num:1});
            const water=find('water').find(p=>Number(worldQueries().blockAt(bot, p)?.getProperties?.().level)===0);
            if(!water||!stock().bucket)return block('Need water_bucket, or an empty bucket and a reachable source of water.',{lastReason});
            if(!await approach(runtime,bot,water)){lastReason={target:xyz(water),reason:'Water source inaccessible'};continue;}
            await useWater(runtime,bot,water,'fill');
            if(!stock().water_bucket)return block('Water pickup was not confirmed.',{lastReason});
        }
        // Place water on a nearby full solid top face, above and adjacent to the source.
        const supports=[[1,0],[-1,0],[0,1],[0,-1]].map(([x,z])=>lava.offset(x,0,z))
            .filter(p=>solid(worldQueries().blockAt(bot, p))&&worldQueries().blockAt(bot, p.offset(0,1,0))?.name==='air');
        let poured=false;
        for(const support of supports){
            if(!await approach(runtime,bot,support))continue;
            const top=interaction(bot,support,4).faces.find(f=>f.face==='up'&&f.visible&&f.withinReach);
            if(!top)continue;
            // Force the top face to place the source above the support.
            await runtime.agent.actions.runAction('action:portal-water',async()=>{
                const bucket=bot.inventory.items().find(i=>i.name==='water_bucket');
                if(!bucket)return;
                await bot.equip(bucket,'hand');await bot.lookAt(new Vec3(top.point.x,top.point.y,top.point.z));
                await bot.activateItem();await runtime.wait(500);
            });
            if(worldQueries().blockAt(bot, support.offset(0,1,0))?.name==='water'){
                waterPlaced.push(xyz(support.offset(0,1,0)));runtime.store.save?.();poured=true;break;
            }
        }
        for(let n=0;poured&&n<30&&worldQueries().blockAt(bot, lava)?.name==='lava';n++)await runtime.wait(100);
        update('convert',{source:xyz(lava),actual:worldQueries().blockAt(bot, lava)?.name});
        if(worldQueries().blockAt(bot, lava)?.name==='obsidian') {
            attempted.delete(lava.toString());
            // Collect our source before breaking a converted ground block.
            // Leave protective water in place above further lava.
            const below = worldQueries().blockAt(bot,lava.offset(0,-1,0));
            if (solid(below) && waterPlaced.length && stock().bucket) {
                const {x,y,z} = waterPlaced.at(-1);
                const source = new Vec3(x,y,z);
                if (worldQueries().blockAt(bot,source)?.name === 'water' && await approach(runtime,bot,source)) {
                    await useWater(runtime,bot,source,'fill');
                    if (stock().water_bucket) {
                        waterPlaced.pop();
                        runtime.store.save?.();
                        for (let i=0; i<20 && worldQueries().blockAt(bot,lava.offset(0,1,0))?.name==='water';i++) await runtime.wait(100);
                    }
                }
            }
        }
        else lastReason={target:xyz(lava),reason:'Source conversion not confirmed; need a reachable water placement face or different source'};
    }
    // Recover only sources placed by this provisioning operation.
    for(const stored of [...waterPlaced]){
        const p=new Vec3(stored.x,stored.y,stored.z);
        if(stock().bucket&&Number(worldQueries().blockAt(bot, p)?.getProperties?.().level)===0&&await approach(runtime,bot,p))
            await useWater(runtime,bot,p,'fill');
        if(worldQueries().blockAt(bot, p)?.name!=='water') {
            waterPlaced.splice(waterPlaced.indexOf(stored),1);runtime.store.save?.();
        }
    }
    const obtained=stock().obsidian||0;
    if(obtained<obsidian)return block('Need '+(obsidian-obtained)+' more obsidian; no further usable local source within '+radius+' blocks.',{lastReason,have:obtained,required:obsidian});
    if(SUPPORT_BLOCKS.reduce((n,k)=>n+(stock()[k]||0),0)<cornerCount&&obtained<obsidian+cornerCount)
        return block('Frame material ready; need '+cornerCount+' solid corner support blocks or extra obsidian.');
    return toolResult('ok','Portal materials confirmed in inventory.');
}
