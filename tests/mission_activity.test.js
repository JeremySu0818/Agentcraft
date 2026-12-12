import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {activityLines} from '../src/agent/autonomy/activity.js';
import {MissionStore} from '../src/agent/autonomy/store.js';

test('text, calls and deferred actions use dynamic agent name without repeating model inputs',()=>{
    const text='Planning next route.\n'+'step '.repeat(200);
    const e={at:Date.now(),type:'model_response',agent:'BuilderBot',text,calls:[{name:'useOn',arguments:{tool_name:'bucket',target:'water'}},{name:'nearbyBlocks',arguments:{}}]};
    const lines=activityLines(e,{compact:true});
    assert.equal(lines.length,3);
    assert.ok(lines[0].includes('BuilderBot'));
    assert.ok(lines[0].endsWith(text.replace('\n',' ').trim()));
    assert.match(lines[1],/TOOL  useOn\(tool_name=bucket, target=water\)/);
    assert.match(lines[2],/DEFERRED/);
    assert.deepEqual(activityLines({...e,type:'model_request'}),[]);
    assert.deepEqual(activityLines({...e,text:'',calls:[]}),[]);
});

test('journal keeps mining event names and readable log uses neutral tags without terminal escapes',t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'andy-activity-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const store=new MissionStore(root,'test',{agentName:'TestBot'});
    store.journal('mining_gain',{type:'diamond_ore',amount:3});
    store.journal('tool_result',{name:'mine',result:{status:'failed',text:'\x1b[31merror\nsecond line'}});
    store.journal('mission_completed',{report:'All done'});
    const [gain]=fs.readFileSync(path.join(store.root,'journal.jsonl'),'utf8').split('\n').map(x=>x&&JSON.parse(x));
    assert.equal(gain.type,'mining_gain');assert.equal(gain.block,'diamond_ore');assert.equal(gain.agent,'TestBot');
    const log=fs.readFileSync(path.join(store.root,'activity.log'),'utf8');
    assert.match(log,/GAIN  diamond_ore total=3/);
    assert.match(log,/FAILED  mine  error second line/);
    assert.match(log,/MISSION  Completed/);
    assert.equal(log.trim().split('\n').length,3);
    assert.ok(!log.includes('\x1b'));
});
