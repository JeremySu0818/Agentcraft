// End-to-end MindServer -> Agent -> MissionRuntime, with actual game actions.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {io} from 'socket.io-client';
import {vanillaFixture,delay,waitFor} from './vanilla_fixture.js';
const fixture=await vanillaFixture(55930),name=`Mission${Date.now()%100000000}`,mindPort=8084;
let child,socket,log='';const results=[];
const call=(role,name,args={})=>({role,calls:[{id:`${name}-${Math.random()}`,name,arguments:args}]});
const root=path.resolve('bots',name,'missions');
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
 const goal={id:'wood',description:'Mine two logs and keep them',dependencies:[],sources:['p1r1'],final:true,checks:[{type:'inventory',item:'oak_log',count:2},{type:'tool',name:'collectBlocks',contains:'Broke 2/2'}]};
 fs.writeFileSync(transcript,JSON.stringify([
  call('conversation','assignMission'),call('conversation','answerPlayer',{message:'正在進行原木任務，沒有取消。'}),
  call('mission','readMission',{page:1}),call('mission','reviewMissionPage',{page:1,requirements_json:JSON.stringify([{kind:'objective',text:raw}])}),
  call('mission','setMissionPlan',{goals_json:JSON.stringify([goal])}),call('mission','waitForWorld',{seconds:30,reason:'Test a persistent waiting operation'}),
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
  call('mission','collectBlocks',{type:'oak_log',num:2}),call('mission','verifyGoal',{id:'wood'}),call('mission','finishMission'),
  call('mission_verifier','auditResult',{satisfied:true,reason:'Original two logs actually mined and present'}),
 ]));
 log='';start();await waitFor(()=>log.includes(`${name} spawned.`),30000,()=>log.slice(-2000));await delay(1000);
 assert.equal(mission().status,'paused','A restart must not undo an explicit pause');
 socket=io(`http://127.0.0.1:${mindPort}`,{reconnection:false});await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
 socket.emit('send-message',name,{from:'ADMIN',message:'繼續'});
 await waitFor(()=>mission()?.status==='completed',45000,()=>log.slice(-2200));assert.equal(mission().id,id);
 assert.equal(fs.readFileSync(path.join(root,fs.readdirSync(root)[0],mission().file),'utf8'),raw);
 results.push({name:'full process restart with load_memory=false preserves pause and resumes real mining',status:'passed'});
 console.log(JSON.stringify({status:'passed',results,dir:fixture.dir}));
}catch(error){console.error(error);results.push({status:'failed',error:error.stack});process.exitCode=1;}
finally{socket?.close();await stop();await fixture.stop();fs.writeFileSync(path.join(fixture.dir,'harness-results.json'),JSON.stringify(results,null,2));}
