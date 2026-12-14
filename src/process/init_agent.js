import { parseArgs } from 'node:util';
import { MindServerProxy } from '../agent/mindserver_proxy.js';
import { setSettings } from '../agent/settings.js';

const {values} = parseArgs({options:{
    n:{type:'string'}, p:{type:'string'}, c:{type:'string'},
    l:{type:'boolean'}, init_message:{type:'string'}
}});
const serverProxy = new MindServerProxy();
let agent;
async function stop() {
    try {
        agent?.agentSystem?.autonomy?.close();
        agent?.prompter?.cancelPending?.();
        await agent?.actions?.stop?.();
        await agent?.history?.save();
        await agent?.vision_interpreter?.camera?.close();
        agent?.bot?.quit();
        process.exit(0);
    } catch (error) {
        console.error(error);
        process.exit(1);
    }
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
try {
    const settings = await serverProxy.connect(values.n, Number(values.p));
    setSettings(settings,{lock:true});
    const [{Agent}, {getFullState}] = await Promise.all([
        import('../agent/agent.js'), import('../agent/library/full_state.js')
    ]);
    agent = new Agent(serverProxy);
    serverProxy.attach(agent, getFullState);
    await agent.start(values.l,values.init_message,Number(values.c));
} catch (error) {
    console.error(error);
    process.exit(1);
}
