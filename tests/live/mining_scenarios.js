// Opt-in integration check: a separate vanilla world and port, with no model API calls.
// node tests/live/mining_scenarios.js [--port=55918]
import { vanillaFixture, delay, waitFor } from './vanilla_fixture.js';
import Vec3 from 'vec3';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';

const testVersion = process.env.MC_TEST_VERSION || '26.3';
const port = Number(process.argv.find(a => a.startsWith('--port='))?.split('=')[1] || 55918);
const fixture = await vanillaFixture(port);
const {dir,command} = fixture;
let bot;
const results = [];
// Console writes can finish several ticks before the client sees a block.
const observed = (x,y,z,name) => waitFor(
    () => bot.blockAt(new Vec3(x,y,z))?.name === name, 15000,
    () => `Expected ${name} at ${x},${y},${z}, player ${bot.entity.position}. ${fixture.log.slice(-800)}`
);
async function place(x,y,z,name) {
    await command(`setblock ${x} ${y} ${z} ${name}`);
    await observed(x,y,z,name);
}
async function scenario(name, fn) {
    const started=Date.now();
    await fn();
    const result={name,status:'passed',durationMs:Date.now()-started};results.push(result);console.log(JSON.stringify(result));
}
try {
    setSettings({...rootSettings,host:'127.0.0.1',port,minecraft_version:testVersion,auth:'offline'});
    const {initBot}=await import('../../src/utils/mcdata.js');
    const {ActionManager}=await import('../../src/agent/action_manager.js');
    const {collectBlockResult,smeltItem}=await import('../../src/agent/library/skills.js');
    bot=initBot('CEVerification');
    bot.on('error',error=>console.error('Bot error:',error.message));
    await once(bot,'spawn');
    bot.modes={pause:()=>{},unpause:()=>{},isOn:()=>false};
    const agent={bot,clearBotLogs:()=>{bot.output='';bot.interrupt_code=false;},requestInterrupt:()=>{
        bot.interrupt_code=true;bot.stopDigging();bot.pathfinder.setGoal(null);bot.clearControlStates();
    }};
    agent.actions=new ActionManager(agent);
    bot.on('mining_progress',({message})=>agent.actions.reportProgress(message));
    await command('fill -12 69 -12 12 69 12 stone');
    await command('fill -12 70 -12 12 77 12 air');
    await observed(0,69,0,'stone');
    await command('tp CEVerification 0.5 70 0.5');
    await waitFor(()=>bot.entity.position.y === 70 && bot.entity.onGround);
    await command('give CEVerification diamond_pickaxe');
    await command('give CEVerification iron_axe');
    await command('give CEVerification dirt 32');
    await waitFor(()=>bot.inventory.items().some(item=>item.name==='dirt' && item.count===32));
    const mine=(type,n)=>agent.actions.runAction(`verify:${type}`,()=>collectBlockResult(bot,type,n),{timeout:1});
    await scenario('vertical logs: confirmed breaks and collected drops',async()=>{
        await command('fill 2 70 0 2 73 0 oak_log');
        for(let y=70;y<=73;y++) await observed(2,y,0,'oak_log');
        const result=await mine('oak_log',4);
        assert.equal(result.status,'ok',result.text);assert.equal(result.broken,4);assert.ok(result.gains.oak_log>=4,result.text);
    });
    await scenario('a floating log directly above the player is reachable without scaffolding',async()=>{
        await command('tp CEVerification 2.5 70 0.5');await place(2,73,0,'oak_log');
        const result=await mine('oak_log',1);
        assert.equal(result.status,'ok',result.text);assert.equal(result.broken,1);assert.equal(result.gains.oak_log,1);
    });
    await scenario('iron and deepslate iron: visible and buried targets',async()=>{
        await command('tp CEVerification 0.5 70 0.5');
        await place(3,70,0,'iron_ore');
        await command('fill 5 70 -1 7 72 1 stone');
        await place(6,71,0,'deepslate_iron_ore');
        const result=await mine('iron_ore',2);
        assert.equal(result.status,'ok',result.text);assert.equal(result.broken,2);assert.ok(result.gains.raw_iron>=2,result.text);
    });
    await scenario('obsidian with unenchanted diamond pick',async()=>{
        await command('tp CEVerification 0.5 70 0.5');
        await place(2,70,1,'obsidian');
        const result=await mine('obsidian',1);
        assert.equal(result.status,'ok',result.text);assert.equal(result.gains.obsidian,1);
    });
    await scenario('interruption mid-obsidian stays connected and permits a new action',async()=>{
        await place(2,70,1,'obsidian');
        const pending=mine('obsidian',1);
        await waitFor(()=>bot.targetDigBlock?.name==='obsidian');
        await agent.actions.stop();
        assert.equal((await pending).status,'cancelled');
        await delay(500);
        assert.equal(bot._client.state,'play');
        const result=await mine('obsidian',1);assert.equal(result.status,'ok',result.text);
    });
    await scenario('enchanted pick applies its actual mining speed',async()=>{
        await place(2,70,1,'obsidian');
        const target=bot.findBlock({matching:bot.registry.blocksByName.obsidian.id,maxDistance:8});
        await bot.tool.equipForBlock(target);
        await command('enchant CEVerification efficiency 5');
        await delay(300);
        assert.ok(bot.digTime(target)<3000,`Unexpected enchanted dig time: ${bot.digTime(target)}`);
        const result=await mine('obsidian',1);assert.equal(result.status,'ok',result.text);
    });
    await scenario('smelting updates inventory without restarting the bot',async()=>{
        await command('tp CEVerification 0.5 70 0.5');
        await place(1,70,2,'furnace');await command('give CEVerification coal 2');
        const before=bot.inventory.items().filter(i=>i.name==='iron_ingot').reduce((n,i)=>n+i.count,0);
        const result=await agent.actions.runAction('verify:smelt',()=>smeltItem(bot,'raw_iron',2),{timeout:1});
        assert.equal(result.status,'ok',result.text);
        const after=bot.inventory.items().filter(i=>i.name==='iron_ingot').reduce((n,i)=>n+i.count,0);
        assert.equal(after-before,2);assert.equal(bot._client.state,'play');
    });
    console.log(JSON.stringify({status:'passed',scenarios:results.length,resultsDirectory:dir}));
} catch(error) {
    results.push({status:'failed',error:error.stack});console.error(error);process.exitCode=1;
} finally {
    bot?.quit();
    await fixture.stop();
    writeFileSync(path.join(dir,'results.json'),JSON.stringify(results,null,2));
}
