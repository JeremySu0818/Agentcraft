// Install the release archive offline outside the checkout. This CI test exercises
// setup, real status packets and HTTP requests, settings sync and shutdown.
// tests/live/dashboard.js additionally requires a running Java server and model.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {io} from 'socket.io-client';
import mc from 'minecraft-protocol';
import pkg from '../package.json' with {type:'json'};

if (!process.argv[2]) throw new Error('npm run test:package -- FILE.tgz');
const archive=path.resolve(process.argv[2]);
const cwd=mkdtempSync(path.join(tmpdir(),'agentcraft-package-'));
const options={cwd,env:{...process.env,AGENTCRAFT_HOME:path.join(cwd,'data'),MINDCRAFT_BIND_HOST:'127.0.0.1',
    MINDCRAFT_CONTROL_TOKEN:'integration-test',AGENTCRAFT_CONFIG:'',PROFILES:'',SETTINGS_JSON:''}};
const cli=path.join(cwd,'node_modules/.bin/agentcraft');
const run=async (...args)=>(await promisify(execFile)(cli,args,options)).stdout.trim();
let dashboard,game,child,model,requests=0;
try {
    writeFileSync(path.join(cwd,'package.json'),'{}');
    execFileSync('npm',['install','--ignore-scripts','--offline',archive],{...options,stdio:'inherit'});
    const app=path.join(cwd,'node_modules',pkg.name);
    const require=createRequire(path.join(app,'main.js'));
    assert.equal(require('minecraft-data')('26.3').version.minecraftVersion,'26.3');
    assert.ok(require('minecraft-protocol').supportedVersions.includes('26.3'));
    assert.equal(require('prismarine-viewer/viewer/lib/version').getVersion('26.3'),'26.3');
    for (const file of ['NOTICES.txt','THIRD_PARTY.md','bots/execTemplate.js','src/mindcraft/public/index.html'])
        assert.ok(existsSync(path.join(app,file)),file);
    for (const file of ['keys.json','config.json','credentials.json','andy.json','server_data','src/models/logs'])
        assert.equal(existsSync(path.join(app,file)),false,file);
    const installed=JSON.parse(readFileSync(path.join(cwd,'package-lock.json'))).packages;
    for (const [dir,entry] of Object.entries(installed)) {
        if (!dir || dir === 'node_modules/'+pkg.name) continue;
        assert.ok(entry.inBundle,dir);
        if (dir.endsWith('/mineflayer') || dir.endsWith('/minecraft-data'))
            assert.equal(dir,'node_modules/'+pkg.name+'/node_modules/'+dir.split('/').at(-1));
    }
    model=createServer(async (req,res)=>{
        assert.equal(req.url,'/v1/chat/completions');
        assert.equal(req.headers.authorization,undefined);
        let body='';
        for await (const bytes of req) body+=bytes;
        assert.equal(JSON.parse(body).model,'test/model');
        requests++;
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'OK'}}]}));
    });
    model.listen(0,'127.0.0.1');
    await once(model,'listening');
    game=mc.createServer({version:'26.3',host:'127.0.0.1',port:0,'online-mode':false});
    await once(game,'listening');
    const probe=createServer().listen(0,'127.0.0.1');
    await once(probe,'listening');
    const port=probe.address().port;
    await new Promise(resolve=>probe.close(resolve));
    writeFileSync(path.join(cwd,'setup.json'),JSON.stringify({
        settings:{mindserver_port:port,port:game.socketServer.address().port,minecraft_version:'26.3'},
        providers:[{id:'provider',type:'compatible',url:'http://127.0.0.1:'+model.address().port+'/v1',auth:false}],
        profiles:[{name:'TestBot',model:'test/model',provider:'provider',enabled:false}]
    }));
    await run('setup','--non-interactive','--config','setup.json');
    await run('doctor');
    assert.equal(requests,2);
    child=spawn(cli,['start'],{...options,stdio:'inherit'});
    const url='http://127.0.0.1:'+port;
    dashboard=io(url,{auth:{controlToken:options.env.MINDCRAFT_CONTROL_TOKEN}});
    await once(dashboard,'connect',{signal:AbortSignal.timeout(20000)});
    const result=await dashboard.timeout(5000).emitWithAck('bootstrap');
    assert.equal(result.data.config.profiles[0].model,'test/model');
    assert.match(await (await fetch(url)).text(),/Agentcraft/);
    const changed=once(dashboard,'configuration',{signal:AbortSignal.timeout(15000)});
    await run('language','ja');
    assert.equal((await changed)[0].settings.ui_language,'ja');
    console.log('Installed archive passed integration checks');
} finally {
    dashboard?.close();
    if (child && child.exitCode===null && !child.signalCode) {
        const exit=once(child,'close');
        child.kill('SIGTERM');
        const [code]=await exit;
        assert.equal(code,0);
    }
    game?.close();
    model?.close();
    rmSync(cwd,{recursive:true,force:true});
}
