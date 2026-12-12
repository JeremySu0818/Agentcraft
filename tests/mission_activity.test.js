import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {activityLines} from '../src/agent/autonomy/activity.js';
import {MissionStore} from '../src/agent/autonomy/store.js';

test('text, calls and deferred actions stay readable without repeating model inputs',()=>{
 const text='我準備找水。\n'+'繼續'.repeat(500);
 const e={at:Date.now(),type:'model_response',text,calls:[{name:'useOn',arguments:{tool_name:'bucket',target:'water'}},{name:'nearbyBlocks',arguments:{}}]};
 const lines=activityLines(e,{compact:true});
 assert.equal(lines.length,3);assert.ok(lines[0].endsWith(text.replace('\n',' ')));
 assert.match(lines[1],/工具  useOn\(tool_name=bucket, target=water\)/);
 assert.match(lines[2],/延後/);
 assert.deepEqual(activityLines({...e,type:'model_request'}),[]);
 assert.deepEqual(activityLines({...e,text:'',calls:[]}),[]);
});
test('journal keeps mining event names and readable log preserves long text, without terminal escapes',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'andy-activity-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new MissionStore(root,'test');
 store.journal('mining_gain',{type:'diamond_ore',amount:3});
 store.journal('tool_result',{name:'mine',result:{status:'failed',text:'\x1b[31merror\nsecond line'}});
 const [gain]=fs.readFileSync(path.join(store.root,'journal.jsonl'),'utf8').split('\n').map(x=>x&&JSON.parse(x));
 assert.equal(gain.type,'mining_gain');assert.equal(gain.block,'diamond_ore');
 const log=fs.readFileSync(path.join(store.root,'activity.log'),'utf8');
 assert.match(log,/diamond_ore 目前 3/);assert.match(log,/失敗  mine  error second line/);
 assert.equal(log.trim().split('\n').length,2);assert.ok(!log.includes('\x1b'));
});
