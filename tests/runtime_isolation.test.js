import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {initModes} from '../src/agent/modes.js';
import {ConversationManager} from '../src/agent/conversation.js';
import {enableAutoEating,bestFood} from '../src/agent/library/food.js';
import {MissionRuntime} from '../src/agent/autonomy/runtime.js';
import {sendToolRequest} from '../src/models/_tool_request.js';
import {articleText,rssResults,searchResults} from '../src/utils/page_text.js';

test('mode changes and peer lists belong to one bot, even when embedded',()=>{
    const make=()=>{
        const agent={bot:{},prompter:{getInitModes:()=>({cheat:false})}};
        initModes(agent);
        agent.conversations=new ConversationManager(agent);
        return agent;
    };
    const first=make(),second=make();
    first.bot.modes.setOn('cheat',true);
    first.conversations.updateAgents([{name:'constructor',in_game:true}]);
    assert.equal(second.bot.modes.isOn('cheat'),false);
    assert.deepEqual(second.conversations.getInGameAgents(),[]);
    assert.equal(first.conversations._getConvo('constructor').name,'constructor');
    assert.ok(first.conversations.otherAgentInGame('constructor'));
});

test('the turn catalog applies exclusions to mission capabilities and game commands',async()=>{
    const runtime=new MissionRuntime({name:'Bot',blocked_actions:['!travelRoute','!goToCoordinates']});
    const catalog=runtime.catalog();
    const names=runtime.definitions(catalog).map(d=>d.function.name);
    assert.equal(new Set(names).size,names.length);
    for (const name of ['travelRoute','goToCoordinates','walkToCoordinates']) {
        assert.ok(!names.includes(name));
        await assert.rejects(catalog.execute(name,{}),/disabled/);
    }
    assert.equal(catalog.isAction('exploreResource'),true);
    assert.equal(catalog.isAction('surveyEnvironment'),false);
    await assert.rejects(catalog.execute('inventory',JSON.parse('{"__proto__":1}')),/Unknown argument/);
});

test('automatic eating handles reentrant ticks, avoids unsafe food and restores the held item',async()=>{
    const items=['stone','apple','chicken','bread'].map((name,type)=>({name,type}));
    const bot=Object.assign(new EventEmitter(),{
        inventory:{items:()=>items},heldItem:items[0],health:20,food:6,
        registry:{foodsByName:{apple:{foodPoints:4},chicken:{foodPoints:8},bread:{foodPoints:5}}},
        async equip(i){this.heldItem=i;},
        async consume(){assert.equal(this.heldItem.name,'bread'); this.food+=5;this.emit('physicsTick');}
    });
    assert.equal(bestFood(bot).name,'bread');
    enableAutoEating(bot);
    bot.emit('physicsTick');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(bot.food,11);
    assert.equal(bot.heldItem.name,'stone');
    bot.emit('end');
    assert.equal(bot.listenerCount('physicsTick'),0);
});

test('web tools keep article and result text without scripts and navigation',()=>{
    assert.equal(articleText('<main><script>ignore</script>Title<nav>not content</nav></main>'),'Title');
    assert.equal(articleText('<div class="mw-parser-output">Stone<table class="navbox">skip</table></div>',true),'Stone');
    assert.equal(rssResults('<rss><item><title>Blocks</title></item></rss>')[0].title,'Blocks');
    assert.equal(searchResults('<div class="result"><a class="result__a" href="/?uddg=https%3A%2F%2Fexample.org">A</a></div>')[0].url,'https://example.org');
});

test('Anthropic receives image blocks in its native format only when configured',async t=>{
    const dir=mkdtempSync(path.join(tmpdir(),'image-blocks-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const image=path.join(dir,'sample.png');
    writeFileSync(image,'fixture');
    let request;
    const model={constructor:{prefix:'anthropic'},model_name:'configured',capabilities:{tool_image_input:true},
        anthropic:{messages:{create:async body=>{request=body;return {content:[{type:'text',text:'seen'}]}}}}};
    const turns=[{role:'user',content:'Look',attachments:[{type:'image',path:image,mimeType:'image/png'}]}];
    await sendToolRequest(model,turns,'Describe',[],null,{nativeVision:true});
    assert.deepEqual(request.messages[0].content[1],{type:'image',source:{type:'base64',media_type:'image/png',data:Buffer.from('fixture').toString('base64')}});
    model.capabilities.tool_image_input=false;
    await sendToolRequest(model,turns,'Describe',[],null,{nativeVision:true});
    assert.equal(typeof request.messages[0].content,'string');
    assert.equal(turns[0].attachments.length,1);
});
