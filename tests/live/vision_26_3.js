import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {vanillaFixture,delay} from './vanilla_fixture.js';
import cfg from '../../settings.js';
import {setSettings} from '../../src/agent/settings.js';
import {createModel} from '../../src/models/_model_map.js';
import {Workspace,workerSettings} from '../../src/config/workspace.js';
import {sendToolRequest} from '../../src/models/_tool_request.js';
import {MissionRuntime} from '../../src/agent/autonomy/runtime.js';
import {MissionStore} from '../../src/agent/autonomy/store.js';
import {Camera} from '../../src/agent/vision/camera.js';
const fixture=await vanillaFixture(55934),screens=path.join(fixture.dir,'screenshots');
let bot,camera;
try{
 setSettings({...cfg,host:'127.0.0.1',port:fixture.port,auth:'offline'});
 const {initBot}=await import('../../src/utils/mcdata.js');
 bot=initBot('Vision263');await once(bot,'spawn');
 await fixture.command('forceload add -16 -16 16 16');await delay(500);
 await fixture.command('fill -10 69 -10 10 69 10 stone');
 await fixture.command('fill -10 70 -10 10 78 10 air');
 await fixture.command('fill -4 70 -5 -1 73 -5 red_wool');
 await fixture.command('fill 1 70 -5 4 73 -5 blue_wool');
 await fixture.command('setblock 0 70 -3 chest');
 await fixture.command('setblock -2 70 -2 oak_stairs[facing=north]');
 await fixture.command('fill -4 69 -4 -3 69 -3 water');
 await fixture.command('time set day');
 await fixture.command('tp Vision263 .5 70 1.5');
 await delay(800);await bot.look(0,0,true);
 camera=new Camera(bot,screens,{nativeVision:true,width:800,height:512,quality:90,maxContextImages:4});
 await camera.ready;
 const shot=await camera.capture();const file=path.join(screens,shot+'.jpg');
 assert.ok(fs.statSync(file).size>5000);
 console.log('SCREENSHOT',path.resolve(file),camera.lastPose);
 const report={version:bot.version,images:[path.resolve(file)],pose:camera.lastPose};
 // Validate that meshing below Y=0 uses the same version data and camera.
 await fixture.command('fill -10 -41 -10 10 -41 10 deepslate');
 await fixture.command('fill -10 -40 -10 10 -32 10 air');
 await fixture.command('fill -4 -40 -5 -1 -37 -5 red_wool');
 await fixture.command('fill 1 -40 -5 4 -37 -5 blue_wool');
 await fixture.command('setblock 0 -40 -3 chest');
 await fixture.command('tp Vision263 .5 -40 1.5');await delay(500);await bot.look(0,0,true);
 const underground=await camera.capture();
 const undergroundFile=path.join(screens,underground+'.jpg');
 assert.ok(fs.statSync(undergroundFile).size>5000);
 report.images.push(path.resolve(undergroundFile));
 console.log('UNDERGROUND',path.resolve(undergroundFile));
 if(process.argv.includes('--model')){
  const workspace = new Workspace();
  const data = workspace.load();
  const selected = data.profiles.find(b => b.images && b.enabled);
  assert.ok(selected, 'Use agentcraft setup to enable an image-capable model');
  const provider = data.providers.find(p => p.id === selected.provider);
  const native = provider.type === 'ollama';
  process.env[native ? 'AGENTCRAFT_OLLAMA_KEY' : 'OPENAI_API_KEY'] = workspace.key(provider);
  const {profile} = workerSettings(data,selected);
  const model = createModel(profile.model);
  let imageSent=false;
  if (native) {
    const send=model.send.bind(model);
    model.send=(route,body,options)=>{
      imageSent=body.messages.some(m=>m.images?.some(image=>Buffer.from(image,'base64').equals(fs.readFileSync(undergroundFile))));
      return send(route,body,options);
    };
  } else {
    const create=model.openai.chat.completions.create.bind(model.openai.chat.completions);
    model.openai.chat.completions.create=(pack,options)=>{
      imageSent=pack.messages.some(m=>Array.isArray(m.content)&&m.content.some(c=>c.type==='image_url'));
      return create(pack,options);
    };
  }
  const store=new MissionStore(path.join(fixture.dir,'vision-mission'),'test');store.create('描述截圖中左右兩面牆的顏色與中央物件，使用繁體中文。','Tester');
  store.read(1);store.setPlan([{id:'see',description:'描述圖片'}]);
  store.mission.recent.push({at:Date.now(),name:'observePosition',args:{},result:{status:'ok',text:'First-person screenshot',attachments:[{type:'image',mimeType:'image/jpeg',path:undergroundFile}]},state:{dimension:bot.game.dimension}});
  const runtime=new MissionRuntime({name:'Vision263',bot,prompter:{profile},actions:{}},{store,request:async(history)=>{
    const [text]=await sendToolRequest(model,[{...history[0],content:'請只看所附圖片，指出左側和右側牆壁的顏色，以及中央物件。請用繁體中文簡短描述。'}],'You describe a screenshot.',[],null,{nativeVision:true});
    assert.ok(imageSent);assert.match(text,/紅/);assert.match(text,/藍/);assert.match(text,/箱/);
    report.model={name:profile.model.model,response:text,imageSent};console.log('MODEL',text);
    runtime.close();return [text,[]];
  }});
  await runtime.run(0);
 }
 fs.writeFileSync(path.join(fixture.dir,'vision-results.json'),JSON.stringify(report,null,2));

}catch(e){console.error(e);process.exitCode=1;}
finally{
 try{await camera?.close();}finally{bot?.quit();await fixture.stop();}
}
