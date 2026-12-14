import { worldQueries } from '../library/world_queries.js';
import {asToolResult,toolResult} from '../tool_result.js';
import {inventory} from './store.js';
import {getSmeltOutput} from '../../utils/mcdata.js';

const full=text=>toolResult('blocked',text,'inventory_full');
const key=p=>[p.x,p.y,p.z].join(',');
const clean=s=>s?.replace(/^minecraft:/,'');

export async function manage(runtime,bot,{items=[],targetFreeSlots=null,craftChest=true}={}) {
    const {store}=runtime;
    const free=()=>bot.inventory.emptySlotCount();
    if(bot.currentWindow)return full('Close the open window before storing items.');
    if(!Array.isArray(items)||!items.length)
        return toolResult('blocked','Specify item names to store with manageInventory(items=[...]), or use discard for unneeded items.','inventory_decision',{emptySlots:free(),inventory:inventory(bot)});
    if(targetFreeSlots!=null) {
        if(!Number.isSafeInteger(targetFreeSlots)||targetFreeSlots<1||targetFreeSlots>36)
            throw new Error('targetFreeSlots must be an integer between 1 and 36.');
        if(free()>=targetFreeSlots)return toolResult('ok',`Inventory already has ${free()} free slots.`);
    }
    const selected=new Set(items.map(name=>clean(String(name))));
    const candidates=()=>bot.inventory.items().filter(item=>selected.has(item.name));
    if(!candidates().length)return full('None of the selected items are currently in the inventory.');
    const dimension=bot.game.dimension;
    const ids=['chest','trapped_chest','barrel'].map(n=>bot.registry.blocksByName[n]?.id).filter(Number.isInteger);
    const nearby=()=>worldQueries().findBlocks(bot, {matching:ids,maxDistance:5,count:16});
    const seen=new Set();
    let placed=false, storedItems=0, blocker='';
    while(candidates().length>0&&(targetFreeSlots==null||free()<targetFreeSlots)) {
        runtime.assertCurrent?.();
        const positions=nearby();
        const p=positions.find(pos=>!seen.has(key(pos)));
        if(!p) {
            if(placed||!craftChest)break;
            if(!bot.inventory.items().some(i=>i.name==='chest')) {
                const result=asToolResult(await runtime.execute('craftRecipe',{recipe_name:'chest',num:1}));
                if(result.status!=='ok'||!bot.inventory.items().some(i=>i.name==='chest')) {
                    blocker='Need a chest, planks, crafting table and crafting space. '+result.text;
                    break;
                }
            }
            const origin=bot.entity.position.floored();
            const spot=[[1,0],[0,1],[-1,0],[0,-1],[1,1],[-1,1],[-1,-1],[1,-1]]
                .map(([x,z])=>origin.offset(x,0,z))
                .find(v=>worldQueries().blockAt(bot, v)?.name==='air'&&worldQueries().blockAt(bot, v.offset(0,1,0))?.name==='air'&&
                    worldQueries().blockAt(bot, v.offset(0,-1,0))?.boundingBox==='block');
            if(!spot){blocker='Find a clear adjacent space on solid ground to place a chest.';break;}
            const result=asToolResult(await runtime.execute('placeBlockAt',{type:'chest',x:spot.x,y:spot.y,z:spot.z}));
            store.journal('inventory_place',{spot,result});
            await runtime.wait(250);
            if(worldQueries().blockAt(bot, spot)?.name!=='chest'){blocker='Chest placement unconfirmed: '+result.text;break;}
            if(result.status!=='ok'){blocker='Cannot place storage chest. '+result.text;break;}
            placed=true;
            continue;
        }
        seen.add(key(p));
        const blocks=candidates();
        if(!blocks.length)break;
        if(bot.entity.position.distanceTo(p)>4)await runtime.execute('goToCoordinates',{x:p.x,y:p.y,z:p.z,closeness:2});
        if(bot.game.dimension!==dimension)return full('Dimension changed during storage.');
        const window=await bot.openContainer(worldQueries().blockAt(bot, p));
        try {
            const windowFree=()=>Number.isInteger(window.inventoryStart)&&Number.isInteger(window.inventoryEnd)
                ?window.slots.slice(window.inventoryStart,window.inventoryEnd).filter(s=>!s).length
                :free();
            for(const item of blocks) {
                if(targetFreeSlots!=null&&windowFree()>=targetFreeSlots)break;
                const stackSize=item.stackSize||64;
                const capacity=window.slots.slice(0,window.inventoryStart).reduce((n,s)=>n+(!s?stackSize:s.type===item.type&&s.metadata===item.metadata?stackSize-s.count:0),0);
                const amount=Math.min(item.count,capacity);
                if(amount>0) {
                    await window.deposit(item.type,item.metadata,amount,item.nbt);
                    storedItems+=amount;
                }
            }
        }finally{
            try {
                const contents=window.slots.slice(0,window.inventoryStart).flatMap((i,slot)=>i?[{slot,name:i.name,count:i.count}]:[]);
                const name='storage-'+dimension+'-'+key(p);
                store.state.places=store.state.places.filter(s=>s.name!==name);
                store.state.places.push({name,kind:'storage',dimension,x:p.x,y:p.y,z:p.z,contents,at:Date.now()});
                store.save();
                store.journal('inventory_storage',{dimension,position:p,contents});
            }finally{window.close();}
        }
    }
    if(storedItems===0)return full(blocker||'Could not store the selected items in any nearby container.');
    if(targetFreeSlots!=null&&free()<targetFreeSlots) {
        return toolResult('partial',`Stored ${storedItems} item(s); ${free()} free slots (target ${targetFreeSlots}).${blocker?' '+blocker:''} See knownLocations for stored items.`,'inventory_partial');
    }
    if(candidates().length>0&&targetFreeSlots==null) {
        return toolResult('partial',`Stored ${storedItems} item(s), but some selected items remain (${free()} free slots).${blocker?' '+blocker:''} See knownLocations for stored items.`,'inventory_partial');
    }
    return toolResult('ok',`Stored ${storedItems} item(s); ${free()} free slots. See knownLocations for stored items.`);
}

const inputs=new Set(['collectBlocks','craftRecipe','smeltItem','takeFromChest']);
export function expected(bot,name,args) {
    const item=clean(args.item_name);
    if(name==='craftRecipe')return [clean(args.recipe_name)].filter(Boolean);
    if(name==='takeFromChest')return [item].filter(Boolean);
    if(name==='smeltItem'){const out=getSmeltOutput(item);return out?[out]:[];}
    if(name!=='collectBlocks')return [];
    const type=clean(args.type);
    const ore=type.replace(/^deepslate_/,'').replace(/_ore$/,'');
    const drops=[type];
    if(type.endsWith('_ore')&&!type.startsWith('deepslate_'))drops.push('deepslate_'+type);
    if(type.endsWith('_ore'))drops.push(({iron:'raw_iron',gold:'raw_gold',copper:'raw_copper',lapis:'lapis_lazuli',nether_gold:'gold_nugget',nether_quartz:'quartz'})[ore]||ore);
    const aliases={stone:'cobblestone',grass_block:'dirt',deepslate:'cobbled_deepslate',water:'water_bucket',lava:'lava_bucket'};
    if(aliases[type])drops.push(aliases[type]);
    for(const id of bot.registry?.blocksByName?.[type]?.drops||[])drops.push(bot.registry.items?.[id]?.name);
    return [...new Set(drops.filter(Boolean))];
}
function nearbyDrop(bot,targets) {
    return worldQueries().entities(bot).filter(e=>{
        if(e.name!=='item'||e.position.distanceTo(bot.entity.position)>12)return false;
        try{return targets.includes(e.getDroppedItem()?.name);}catch{return false;}
    }).sort((a,b)=>a.position.distanceTo(bot.entity.position)-b.position.distanceTo(bot.entity.position))[0];
}
export async function withInventory(runtime,name,args,perform) {
    const bot=runtime.agent.bot;
    const free=()=>bot.inventory?.emptySlotCount?.();
    if(!inputs.has(name)||bot.game?.gameMode==='creative'||free()===undefined)return perform();
    const targets=expected(bot,name,args);
    const output=targets.length?bot.registry?.itemsByName?.[targets[0]]:null;
    const recipes=name==='craftRecipe'&&output?bot.registry?.recipes?.[output.id]||[]:[];
    const ingredients=recipes.flatMap(r=>r.ingredients||r.inShape?.flat()||[]).map(id=>bot.registry.items?.[id]?.name).filter(Boolean);
    const size=output?.stackSize||64;
    const yieldPerCraft=recipes.length?Math.min(...recipes.map(r=>{
        const consumed=(r.ingredients||r.inShape?.flat()||[]).filter(id=>id===output.id).length;
        return Math.max(1,(r.result?.count||1)-consumed);
    })):1;
    const perCraft=Number.isFinite(yieldPerCraft)?yieldPerCraft:1;
    const required=['takeFromChest','smeltItem','collectBlocks'].includes(name)?Math.ceil((args.num||1)/size):name==='craftRecipe'?Math.ceil(perCraft*(args.num||1)/size):1;
    if(required>36)return full('Split the request into smaller inventory batches.');
    const partialCapacity=targets.length?(bot.inventory?.items?.()||[]).filter(i=>targets.includes(i.name)).reduce((n,i)=>n+Math.max(0,(i.stackSize||size)-i.count),0):0;
    const availableCapacity=free()*size+partialCapacity;
    const freesInputSlot=(name==='smeltItem'&&(bot.inventory?.items?.()||[]).some(i=>i.name===clean(args.item_name)&&i.count<=(args.num||1)))||
        (name==='craftRecipe'&&ingredients.some(ing=>(bot.inventory?.items?.()||[]).some(i=>i.name===ing&&i.count<=1)));
    if(availableCapacity===0&&!freesInputSlot) {
        return full('Inventory has no space for expected output (0 free slots). Store or discard items first.');
    }
    const before=inventory(bot);
    const result=asToolResult(await perform());
    if(!targets.length||result.status==='cancelled')return result;
    if(name==='collectBlocks') {
        const type=clean(args.type);
        const def=bot.registry?.blocksByName?.[type];
        if(def&&Array.isArray(def.drops)&&def.drops.length===0&&targets.length===1&&targets[0]===type&&
            !type.endsWith('_ore')&&!['stone','cobblestone','grass_block','dirt','deepslate','water','lava'].includes(type)) {
            return result;
        }
    }
    const gain=()=>{const counts=inventory(bot);return targets.reduce((n,t)=>n+Math.max(0,(counts[t]||0)-(before[t]||0)),0);};
    // Fortune and crop yields vary. Require at least one gain per requested
    // block for predictable resources; variable harvests still need a real gain.
    const predictable=/(_log|_ore|_stem|ancient_debris|obsidian|stone|dirt|deepslate|netherrack)$/;
    const requiredGain=name==='collectBlocks'&&!predictable.test(targets[0])?1:perCraft*(args.num||1);
    if(gain()<requiredGain||free()===0)await runtime.wait(250);
    let drop=nearbyDrop(bot,targets);
    const canPickUp=()=>free()>0||(bot.inventory?.items?.()||[]).some(i=>targets.includes(i.name)&&i.count<(i.stackSize||64));
    for(let attempt=0;drop&&attempt<3&&canPickUp();attempt++) {
        runtime.assertCurrent?.();
        const {x,y,z}=drop.position;
        await runtime.execute('goToCoordinates',{x,y,z,closeness:0.8});
        await runtime.wait(450);
        drop=nearbyDrop(bot,targets);
    }
    const count=gain();
    const proof=' Inventory gain ('+targets.join('/')+'): '+count+'.';
    if(count<requiredGain||drop)return {...result,status:count?'partial':result.status==='ok'?'blocked':result.status,
        code:'pickup_unverified',text:result.text+proof+' Missing output or nearby drops remain. Recover before continuing.'};
    return {...result,text:result.text+proof};
}
