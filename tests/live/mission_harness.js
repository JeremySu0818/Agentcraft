import {botPath} from '../../src/config/paths.js';
// End-to-end MindServer -> Agent -> MissionRuntime, with actual game actions.
import {createBot} from 'mineflayer';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {io} from 'socket.io-client';
import {vanillaFixture,delay,waitFor} from './vanilla_fixture.js';
const fixture=await vanillaFixture(55930),name=`Mission${Date.now()%100000000}`,mindPort=8084;
let child,socket,recipient,log='';const results=[];
const call=(role,name,args={})=>({role,calls:[{id:`${name}-${Math.random()}`,name,arguments:args}]});
const root=botPath(name,'missions');
function state(){try{for(const dir of fs.readdirSync(root)){const f=path.join(root,dir,'state.json');if(fs.existsSync(f))return JSON.parse(fs.readFileSync(f));}}catch{}return null;}
function mission(){const s=state();return s?.missions.find(m=>m.id===s.active);}
const transcript=path.join(fixture.dir,'replies.json'),profilePath=path.join(fixture.dir,'profile.json');
function start(){
    child=spawn(process.execPath,['main.js','--profiles',profilePath],{detached:true,env:{...process.env,SETTINGS_JSON:JSON.stringify({host:'127.0.0.1',port:fixture.port,mindserver_port:mindPort,minecraft_version:'26.3',auth:'offline',init_message:'',num_examples:0,load_memory:false})},stdio:['ignore','pipe','pipe']});
    const record=data=>{log+=data;fs.appendFileSync(path.join(fixture.dir,'harness.log'),data);};child.stdout.on('data',record);child.stderr.on('data',record);
}
async function stop(){if(child&&child.exitCode===null){process.kill(-child.pid,'SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}child=null;await delay(500);}
try{
    await fixture.command('forceload add -16 -16 16 16');await delay(1000);
    await fixture.command('fill -12 69 -12 12 69 12 stone');await fixture.command('fill -12 70 -12 12 78 12 air');await fixture.command('fill 2 70 0 2 72 0 oak_log');
    const raw='親手挖兩個橡木原木並保留背包，不可以使用生成指令。';
    const step={id:'wood',description:'Mine two oak logs and keep them',status:'in_progress'};
    fs.writeFileSync(transcript,JSON.stringify([
        call('conversation','assignMission'),call('conversation','answerPlayer',{message:'正在進行原木任務，沒有取消。'}),
        call('mission','readMission',{page:1}),
        call('mission','setMissionPlan',{steps_json:JSON.stringify([step])}),
        call('mission','waitForWorld',{seconds:30,reason:'Test a persistent waiting operation'}),
    ]));
    fs.writeFileSync(profilePath,JSON.stringify({name,model:{api:'replay',model:transcript},embedding:false,autonomous_missions:true,use_function_calling:true,tool_narration:'none'}));
    start();await waitFor(()=>log.includes(`${name} spawned.`),30000,()=>log.slice(-1600));await delay(1000);
    await fixture.command(`tp ${name} .5 70 .5`);await fixture.command(`give ${name} iron_axe`);
    socket=io(`http://127.0.0.1:${mindPort}`,{reconnection:false});await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
    socket.emit('send-message',name,{from:'ADMIN',message:raw});
    await waitFor(()=>mission()?.reason==='Test a persistent waiting operation',30000,()=>log.slice(-1500));
    const id=mission().id;
    socket.emit('send-message',name,{from:'ADMIN',message:'現在在做什麼？'});
    await waitFor(()=>fixture.log.includes('正在進行原木任務'),10000,()=>log.slice(-1200));assert.equal(mission().id,id);assert.equal(mission().status,'active');
    results.push({name:'chat responds during ongoing work without cancelling mission',status:'passed'});
    socket.emit('send-message',name,{from:'ADMIN',message:'先停止'});await waitFor(()=>mission()?.status==='paused');
    await delay(500);assert.equal(mission().status,'paused');results.push({name:'explicit Chinese pause is durable',status:'passed'});
    socket.close();await stop();
    fs.writeFileSync(transcript,JSON.stringify([
        call('mission','collectBlocks',{type:'oak_log',num:2}),
        call('mission','updateMissionPlan',{steps_json:JSON.stringify([{id:'wood',status:'completed'}])}),
        call('mission','finishMission',{report:'已親手挖取兩個橡木原木並保留在背包。'}),
        call('conversation','assignMission'),
        call('mission','givePlayer',{player_name:'Recipient',item_name:'obsidian',num:1}),
        call('mission','needPlayer',{reason:'有收到嗎？'}),
        call('conversation','finishMission',{report:'收到，已完成交付。'}),
    ]));
    log='';start();await waitFor(()=>log.includes(`${name} spawned.`),30000,()=>log.slice(-2000));await delay(1000);
    assert.equal(mission().status,'paused','A restart must not undo an explicit pause');
    socket=io(`http://127.0.0.1:${mindPort}`,{reconnection:false});await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
    socket.emit('send-message',name,{from:'ADMIN',message:'繼續'});
    await waitFor(()=>mission()?.status==='completed',45000,()=>log.slice(-2200));assert.equal(mission().id,id);
    assert.equal(fs.readFileSync(path.join(root,fs.readdirSync(root)[0],mission().file),'utf8'),raw);
    results.push({name:'full process restart with load_memory=false preserves pause and resumes real mining',status:'passed'});
    recipient=createBot({host:'127.0.0.1',port:fixture.port,username:'Recipient',auth:'offline',version:'26.3'});
    await once(recipient,'spawn');
    await fixture.command(`tp ${name} .5 70 .5`);
    await fixture.command('tp Recipient .5 70 3.5');
    await fixture.command(`give ${name} obsidian 1`);
    await delay(500);
    const chat=message=>socket.emit('send-message',name,{from:'ADMIN',message});
    chat('給 Recipient 一塊黑曜石');
    await waitFor(()=>mission()?.status==='needs_input',30000,()=>log.slice(-1800));
    const delivery=mission();
    assert.equal(delivery.recent[0].name,'givePlayer');
    assert.equal(recipient.inventory.items().find(i=>i.name==='obsidian')?.count,1,JSON.stringify(delivery.recent[0].result));
    chat('有了');
    await waitFor(()=>mission()?.status==='completed',10000,()=>log.slice(-1800));
    chat('繼續');
    await delay(1000);
    assert.equal(mission().id,delivery.id);
    assert.equal(mission().status,'completed');
    assert.equal(mission().revision,1);
    assert.equal(mission().actions,delivery.actions);
    assert.equal(mission().report,'收到，已完成交付。');
    results.push({name:'single obsidian delivery and owner confirmation',status:'passed',pickup:delivery.recent[0].result.status});
    console.log(JSON.stringify({status:'passed',results,dir:fixture.dir}));
}catch(error){console.error(error);results.push({status:'failed',error:error.stack});process.exitCode=1;}
finally{recipient?.end();socket?.close();await stop();await fixture.stop();fs.writeFileSync(path.join(fixture.dir,'harness-results.json'),JSON.stringify(results,null,2));fs.rmSync(botPath(name),{recursive:true,force:true});}
