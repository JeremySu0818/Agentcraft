// Run by container.sh inside each replacement container.
const {io} = require('socket.io-client');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {settings,profiles} = require('/data/config.json');
const [{name,model}] = profiles;
const url = 'http://127.0.0.1:' + settings.mindserver_port;
const controlToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const socket = io(url,{auth:{controlToken}});
const deadline = setTimeout(() => {
    console.error('Timeout waiting for a live bot and authenticated dashboard');
    process.exit(1);
},60000);

async function request(...args) {
    const result = await socket.timeout(10000).emitWithAck(...args);
    assert.equal(result.success,true,JSON.stringify(result));
    return result.data;
}

async function check() {
    await once(socket,'connect');
    const result = await fetch(url);
    assert.equal(result.status,200);
    assert.ok(!JSON.stringify(await request('bootstrap')).includes(controlToken));
    socket.emit('listen-to-agents');
    let bot;
    do {
        const [state] = await once(socket,'state-update');
        bot = state?.[name];
    } while (!bot?.gameplay);
    assert.equal(bot.model,model);
    assert.ok(bot.autonomous);
    assert.ok(bot.gameplay.position);
    console.log(name,model,bot.gameplay.position);
    const mission = (...args) => request('mission',name,...args);
    const original = 'Inspect the inventory and report the item count.';
    if (process.env.PHASE === 'assign') {
        assert.equal((await mission('assign',original)).mission.status,'active');
        assert.equal((await mission('pause')).mission.status,'paused');
        const id = (await mission('read')).mission.id;
        fs.writeFileSync('/data/test-mission-id',id,{flag:'wx'});
        console.log('Paused',id);
    } else {
        const state = await mission('read');
        assert.equal(state.mission.status,'paused');
        assert.equal(state.mission.id,fs.readFileSync('/data/test-mission-id','utf8'));
        assert.ok(state.text.includes(original));
        assert.equal((await mission('resume')).mission.status,'active');
        assert.equal((await mission('cancel')).mission.status,'cancelled');
        console.log('Recovered, resumed and cancelled',state.mission.id);
    }
}

check().finally(() => {
    socket.close();
    clearTimeout(deadline);
});
