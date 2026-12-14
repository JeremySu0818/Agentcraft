import {acquireLock} from '../src/config/lock.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {io} from 'socket.io-client';
import {normalize, Workspace, workerSettings, languages} from '../src/config/workspace.js';
import {requestProvider} from '../src/config/providers.js';
import {unattended} from '../src/cli/setup.js';
import {Supervisor} from '../src/mindcraft/mindcraft.js';
import {locales,messages} from '../src/mindcraft/public/i18n.js';
import {GPT} from '../src/models/gpt.js';
import {sendToolRequest} from '../src/models/_tool_request.js';

function fixture(t) {
    const root = mkdtempSync(path.join(tmpdir(),'agentcraft-test-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const workspace = new Workspace(root);
    const config = workspace.load();
    config.providers.push({id:'lab',type:'compatible',url:'http://localhost:18080/v1/',auth:true});
    config.profiles.push({name:'TestBot',provider:'lab',model:'example/model',enabled:false});
    return {config,workspace};
}

test('a crashed writer releases ownership without removing its marker', async t=>{
    const {workspace}=fixture(t);
    const file=workspace.file+'.lock';
    const module=new URL('../src/config/lock.js',import.meta.url);
    const child=spawn(process.execPath,['--input-type=module','-e',`
        import {acquireLock} from '${module}';
        const release=acquireLock(process.argv[1],'busy');
        process.send('locked');
        process.on('message',release);
    `,file],{stdio:['ignore','ignore','inherit','ipc']});
    const exit=once(child,'exit');
    try {
        const [message]=await once(child,'message',{signal:AbortSignal.timeout(10000)});
        assert.equal(message,'locked');
        assert.throws(()=>acquireLock(file,'busy'),/busy/);
    } finally {
        child.kill('SIGKILL');
        await exit;
    }
    assert.equal(JSON.parse(readFileSync(file,'utf8')).pid,child.pid);
    const release=acquireLock(file,'busy');
    try { assert.equal(JSON.parse(readFileSync(file,'utf8')).pid,process.pid); }
    finally { release(); }
});

test('operator secrets are endpoint-bound, separate and never exposed by a stale revision', t=>{
    const {workspace,config} = fixture(t);
    config.settings.cartography_service_url = 'http://localhost:8081';
    const first = workspace.save(config,{lab:'original-key','@map':'map-key'});
    assert.equal(workspace.mapKey(first.settings),'map-key');
    assert.equal(workspace.mapKey({...first.settings,cartography_service_url:'http://localhost:8082'}),'');
    assert.doesNotMatch(readFileSync(workspace.file,'utf8'),/original-key|map-key/);
    if (process.platform !== 'win32') assert.equal(statSync(workspace.keys).mode & 0o777,0o600);
    const changed = workspace.load();
    changed.providers[0].url='https://new.example/v1';
    assert.equal(workspace.key(changed.providers[0]),'');
    assert.throws(()=>workspace.save(changed),/key/);
    const current=workspace.save(changed,{lab:'new-key'});
    assert.throws(()=>workspace.save(first,{lab:'stale-key'}),/conflict/);
    assert.equal(workspace.key(first.providers[0]),'');
    assert.equal(workspace.key(current.providers[0]),'new-key');
    assert.equal(workspace.load().revision,current.revision);
    const release=acquireLock(workspace.file+'.lock','conflict');
    try { assert.throws(()=>workspace.save(current),/conflict/); }
    finally { release(); }
    writeFileSync(workspace.file+'.lock',String(process.pid));
    assert.notEqual(workspace.save(current).revision,current.revision);
});

test('unattended setup merges by identity, preserves preferences and prevents web rebinding of env keys', async t=>{
    const {config,workspace} = fixture(t);
    const env = {...process.env};
    t.after(()=>{process.env=env});
    process.env.AGENTCRAFT_KEY_LAB='environment-key';
    config.profiles[0].instructions='Keep my house intact.';
    process.env.AGENTCRAFT_CONFIG=JSON.stringify(config);
    await unattended(workspace,{offline:true});
    process.env.AGENTCRAFT_CONFIG=JSON.stringify({profiles:[{name:'TestBot',context:8192}]});
    const saved=await unattended(workspace,{language:'ja',offline:true});
    assert.equal(saved.settings.language,'en');
    assert.equal(saved.settings.ui_language,'ja');
    const worker=workerSettings(saved,saved.profiles[0]);
    assert.equal(worker.profile.mission_instructions,'Keep my house intact.');
    assert.equal(worker.profile.model.context_window,8192);
    assert.equal(worker.profile.model.model,'example/model');
    assert.equal(workspace.key(saved.providers[0]),'environment-key');
    assert.doesNotMatch(readFileSync(workspace.keys,'utf8'),/environment-key/);
    saved.providers[0].url='https://other.example/v1';
    assert.equal(workspace.key(saved.providers[0]),'');
    assert.throws(()=>workspace.save(saved),/key/);
});

test('schema rejects incompatible combinations and resolves camera visibility per profile', t=>{
    const {config} = fixture(t);
    for (const patch of [{port:0},{host:'a:1234'},{minecraft_version:'unknown'},{usage_budget:{usd_per_day:-1}},{ui_language:'unknown'},{cartography_token:'plain'}])
        assert.throws(()=>normalize({...config,settings:{...config.settings,...patch}}));
    for (const patch of [{name:'../escape'},{provider:'missing'},{model:''},{context:2},{tools:false,autonomous:true}])
        assert.throws(()=>normalize({...config,profiles:[{...config.profiles[0],...patch}]}));
    config.profiles[0].images=true;
    Object.assign(config.settings,{allow_vision:true,native_vision:true,render_bot_view:true,fair_play:'strict'});
    const data = normalize(config);
    const worker = workerSettings(data,data.profiles[0]);
    assert.equal(worker.native_vision,false);
    assert.equal(worker.render_bot_view,false);
    assert.equal(data.settings.native_vision,true);
});

test('keyless discovery, setup probe and native model call agree on the wire', async t=>{
    const requests=[];
    const server=http.createServer(async (req,res)=>{
        let raw='';
        for await(const part of req) raw+=part;
        requests.push({url:req.url,key:req.headers.authorization,body:raw&&JSON.parse(raw)});
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify(req.method==='GET' ? {data:[{id:'local/model',context_length:32768,supported_parameters:['tools']}]} :
            {choices:[{message:{role:'assistant',content:'OK'}}]}));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    const provider={type:'compatible',auth:false,url:'http://127.0.0.1:'+server.address().port+'/v1'};
    const [model]=await requestProvider(provider,'');
    assert.equal(model.tools,true);
    assert.equal(model.context,32768);
    await requestProvider(provider,'',model.id,true);
    const env={...process.env};
    t.after(()=>{process.env=env});
    process.env.OPENAI_API_KEY='';
    await sendToolRequest(new GPT(model.id,provider.url),[{role:'user',content:'Hello'}],'Test',[],null);
    assert.deepEqual(requests.map(r=>r.url),['/v1/models','/v1/chat/completions','/v1/chat/completions']);
    assert.ok(requests.every(r=>r.key===undefined));
    assert.equal(requests[2].body.model,model.id);
});

test('dashboard authentication, configuration sync and worker isolation',async t=>{
    const {workspace,config}=fixture(t);
    const env={...process.env};
    t.after(()=>{process.env=env});
    process.env.MINDCRAFT_CONTROL_TOKEN='control-test';
    const saved=workspace.save(config,{lab:'model-secret'});
    const supervisor=new Supervisor(workspace,saved);
    await supervisor.listen(0);
    const url='http://127.0.0.1:'+supervisor.port;
    const rejected=io(url,{reconnection:false,auth:{agentToken:'control-test'}});
    const client=io(url,{auth:{controlToken:'control-test'}});
    t.after(async()=>{client.close();rejected.close();await supervisor.shutdown()});
    const [error]=await once(rejected,'connect_error');
    assert.equal(error.message,'unauthorized');
    const call=(...args)=>client.timeout(5000).emitWithAck(...args);
    const response=await call('bootstrap');
    assert.doesNotMatch(JSON.stringify(response),/model-secret|control-test/);
    const next=response.data.config;
    next.settings.allow_insecure_coding=true;
    assert.equal((await call('configure',next)).error,'unauthorized');
    next.settings.allow_insecure_coding=false;
    next.settings.ui_language='zh-TW';
    const worker=supervisor.agents.get('TestBot');
    assert.ok((await call('configure',next)).success);
    assert.equal(workspace.load().settings.ui_language,'zh-TW');
    assert.equal((await call('configure',next)).error,'conflict');
    const event=once(client,'configuration');
    const current=workspace.load();
    current.settings.ui_language='ja';
    workspace.save(current);
    assert.equal((await event)[0].settings.ui_language,'ja');
    assert.equal(supervisor.agents.get('TestBot'),worker);
    assert.equal((await call('mission','TestBot','assign','Explore')).error,'offline');
});

test('every translation row covers the configured interface languages',()=>{
    assert.deepEqual(locales,Object.keys(languages));
    for (const [key,row] of Object.entries(messages)) {
        assert.equal(row.length,locales.length,key);
        assert.ok(row.every(label=>label.trim()),key);
    }
});
