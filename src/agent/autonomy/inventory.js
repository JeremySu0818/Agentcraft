import {asToolResult,toolResult} from '../tool_result.js';
import {inventory} from './store.js';

const common=new Set(['cobblestone','cobbled_deepslate','dirt','granite','diorite','andesite','netherrack','gravel']);
const essential=/diamond|ancient_debris|netherite|smithing_template|obsidian|helmet|chestplate|leggings|boots|sword|axe|shovel|hoe|armor|elytra|shield|bow|trident|mace|bucket|totem|torch|crafting_table|^chest$|shulker_box|bundle/;
const supplies=/(_log|_wood|_planks|_stem|coal|stick|blaze_rod|lava_bucket|_ingot|_rod)$/;
const full=text=>toolResult('blocked',text,'inventory_full');
const key=p=>[p.x,p.y,p.z].join(',');
export function protectedNames(m,extra=[]) {
    return new Set([...m?.protectedItems||[],...extra,...(m?.goals||[]).flatMap(g=>
        (g.checks||[]).map(c=>c.item))].filter(Boolean).map(s=>s.replace(/^minecraft:/,'')));
}
export function surplus(bot,protectedItems) {
    const items=bot.inventory.items();
    const totals=inventory(bot);
    return items.filter(i=>common.has(i.name)&&!protectedItems.has(i.name)&&
        !i.nbt&&!i.components?.length&&totals[i.name]-i.count>=64);
}
function candidates(bot,protectedItems) {
    const items=bot.inventory.items();
    const kept=new Set();
    return items.filter(i=>{
        if(protectedItems.has(i.name)||essential.test(i.name)||i.stackSize===1)return false;
        if(common.has(i.name)||supplies.test(i.name)||bot.registry.foodsByName?.[i.name]) {
            if(!kept.has(i.name)){kept.add(i.name);return false;}
        }
        return true;
    }).sort((a,b)=>Number(common.has(b.name))-Number(common.has(a.name)));
}
export async function manage(runtime,bot,{keep=[],minimum=5}={}) {
    const {store}=runtime;
    const free=()=>bot.inventory.emptySlotCount();
    if(bot.currentWindow)return full('Close the open window before sorting.');
    if(free()>=minimum)return 'Enough free inventory space.';
    const protectedItems=protectedNames(store.mission,keep);
    const dimension=bot.game.dimension;
    const ids=['chest','trapped_chest','barrel'].map(n=>bot.registry.blocksByName[n]?.id).filter(Number.isInteger);
    const nearby=()=>bot.findBlocks({matching:ids,maxDistance:5,count:16});
    const seen=new Set();
    let placed=false;
    while(free()<minimum) {
        runtime.assertCurrent?.();
        const positions=nearby();
        const p=positions.find(pos=>!seen.has(key(pos)));
        if(!p) {
            // Re-evaluate the exact slot after each server update. Never toss a reserved stack.
            while(free()<minimum) {
                const item=surplus(bot,protectedItems)[0];
                if(!item)break;
                const before=free();
                await bot.tossStack(item);
                store.journal('inventory_discard',{item:item.name,count:item.count,dimension});
                if(free()<=before)break;
            }
            if(free()>=minimum)break;
            if(placed||!candidates(bot,protectedItems).length)return full('No safe overflow slots. Preserve equipment and mission items; use dedicated storage or obtain more space.');
            if(!bot.inventory.items().some(i=>i.name==='chest')) {
                const result=asToolResult(await runtime.execute('craftRecipe',{recipe_name:'chest',num:1}));
                if(result.status!=='ok'||!bot.inventory.items().some(i=>i.name==='chest'))return full('Need a chest, planks, crafting table and crafting space. '+result.text);
            }
            const origin=bot.entity.position.floored();
            const spot=[[1,0],[0,1],[-1,0],[0,-1],[1,1],[-1,1],[-1,-1],[1,-1]]
                .map(([x,z])=>origin.offset(x,0,z))
                .find(v=>bot.blockAt(v)?.name==='air'&&bot.blockAt(v.offset(0,1,0))?.name==='air'&&
                    bot.blockAt(v.offset(0,-1,0))?.boundingBox==='block');
            if(!spot)return full('Find a clear adjacent space on solid ground for overflow storage.');
            const result=asToolResult(await runtime.execute('placeBlockAt',{type:'chest',x:spot.x,y:spot.y,z:spot.z}));
            store.journal('inventory_place',{spot,result});
            await runtime.wait(250);
            if(bot.blockAt(spot)?.name!=='chest')return full('Chest placement unconfirmed: '+result.text);
            if(result.status!=='ok')return full('Cannot place overflow chest. '+result.text);
            placed=true;
            continue;
        }
        seen.add(key(p));
        const blocks=candidates(bot,protectedItems);
        if(!blocks.length)return full('Only reserved supplies, equipment and protected resources remain.');
        if(bot.entity.position.distanceTo(p)>4)await runtime.execute('goToCoordinates',{x:p.x,y:p.y,z:p.z,closeness:2});
        if(bot.game.dimension!==dimension)return full('Dimension changed during storage.');
        const window=await bot.openContainer(bot.blockAt(p));
        try {
            for(const item of blocks) {
                if(window.emptySlotCount()>=minimum)break;
                const capacity=window.slots.slice(0,window.inventoryStart).reduce((n,s)=>n+(!s?item.stackSize:s.type===item.type&&s.metadata===item.metadata?item.stackSize-s.count:0),0);
                if(capacity>=item.count)await window.deposit(item.type,item.metadata,item.count,item.nbt);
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
    return 'Inventory sorted; '+free()+' free slots. See knownLocations for stored items.';
}

const inputs=new Set(['collectBlocks','digDown','exploreResource','craftRecipe','smeltItem','takeFromChest','viewChest','clearFurnace','smithUpgrade','tradeWithVillager']);
const smelt={ancient_debris:'netherite_scrap',raw_iron:'iron_ingot',raw_gold:'gold_ingot',raw_copper:'copper_ingot',
    sand:'glass',cobblestone:'stone',clay_ball:'brick',potato:'baked_potato',kelp:'dried_kelp'};
function expected(bot,name,args) {
    const clean=s=>s?.replace(/^minecraft:/,'');
    const item=clean(args.item_name);
    if(name==='craftRecipe')return [clean(args.recipe_name)];
    if(name==='takeFromChest')return [item];
    if(name==='smeltItem')return [smelt[item]||(item.endsWith('_log')?'charcoal':'cooked_'+item)];
    if(name!=='collectBlocks')return [];
    const type=clean(args.type);
    const ore=type.replace(/^deepslate_/,'').replace(/_ore$/,'');
    const drops=[type];
    if(type.endsWith('_ore'))drops.push(({iron:'raw_iron',gold:'raw_gold',copper:'raw_copper',lapis:'lapis_lazuli',nether_gold:'gold_nugget',nether_quartz:'quartz'})[ore]||ore);
    const aliases={stone:'cobblestone',grass_block:'dirt',deepslate:'cobbled_deepslate',water:'water_bucket',lava:'lava_bucket'};
    if(aliases[type])drops.push(aliases[type]);
    for(const id of bot.registry?.blocksByName?.[type]?.drops||[])drops.push(bot.registry.items?.[id]?.name);
    return [...new Set(drops.filter(Boolean))];
}
function nearbyDrop(bot,targets) {
    return Object.values(bot.entities||{}).filter(e=>{
        if(e.name!=='item'||e.position.distanceTo(bot.entity.position)>12)return false;
        try{return targets.includes(e.getDroppedItem()?.name);}catch{return false;}
    }).sort((a,b)=>a.position.distanceTo(bot.entity.position)-b.position.distanceTo(bot.entity.position))[0];
}
export async function withInventory(runtime,name,args,perform,sort) {
    const bot=runtime.agent.bot;
    const free=()=>bot.inventory?.emptySlotCount?.();
    if(name==='discard') {
        const item=args.item_name?.replace(/^minecraft:/,'');
        if(!common.has(item)||protectedNames(runtime.store.mission).has(item)||!(args.num>0)||
           !((inventory(bot)[item]||0)-args.num>=64))return toolResult('blocked','Discard denied: keep protected items and one building stack.','protected_item');
    }
    if(!inputs.has(name)||free()===undefined)return perform();
    const targets=expected(bot,name,args);
    const output=bot.registry?.itemsByName?.[targets[0]];
    const recipes=name==='craftRecipe'?bot.registry?.recipes?.[output?.id]||[]:[];
    const ingredients=recipes.flatMap(r=>r.ingredients||r.inShape?.flat()||[]).map(id=>bot.registry.items?.[id]?.name);
    const keep=[...targets,...ingredients,args.item_name,args.item].filter(Boolean).map(s=>s.replace(/^minecraft:/,''));
    const size=output?.stackSize||64;
    const yieldPerCraft=Math.min(...recipes.map(r=>{
        const consumed=(r.ingredients||r.inShape?.flat()||[]).filter(id=>id===output.id).length;
        return Math.max(1,(r.result?.count||1)-consumed);
    }));
    const perCraft=Number.isFinite(yieldPerCraft)?yieldPerCraft:1;
    const required=['takeFromChest','smeltItem','collectBlocks'].includes(name)?Math.ceil((args.num||1)/size):name==='craftRecipe'?Math.ceil(perCraft*(args.num||1)/size):1;
    if(required>36)return full('Split the request into smaller inventory batches.');
    if(free()<Math.max(5,required)&&!(name==='craftRecipe'&&targets[0]==='chest')) {
        const result=asToolResult(await sort({keep,minimum:Math.max(5,required)}));
        if(free()<required&&name!=='viewChest')return full('Insufficient space. '+result.text);
    }
    const before=inventory(bot);
    const result=asToolResult(await perform());
    if(!targets.length||result.status==='cancelled')return result;
    const gain=()=>{const counts=inventory(bot);return targets.reduce((n,t)=>n+Math.max(0,(counts[t]||0)-(before[t]||0)),0);};
    // Fortune and crop yields vary. Require at least one gain per requested
    // block for predictable resources; variable harvests still need a real gain.
    const predictable=/(_log|_ore|_stem|ancient_debris|obsidian|stone|dirt|deepslate|netherrack)$/;
    const requiredGain=name==='collectBlocks'&&!predictable.test(targets[0])?1:perCraft*(args.num||1);
    if(gain()<requiredGain||free()===0)await runtime.wait(250);
    let drop=nearbyDrop(bot,targets);
    if(free()===0){await sort({keep});drop=nearbyDrop(bot,targets)||drop;}
    for(let attempt=0;drop&&attempt<3&&free()>0;attempt++) {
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
