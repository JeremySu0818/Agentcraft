import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
if (!process.env.MC_TEST_SERVER_JAR) throw new Error('Set MC_TEST_SERVER_JAR to the licensed Minecraft Java 26.3 server jar.');
const home=mkdtempSync(path.join(tmpdir(),'agentcraft-live-'));
const suites=['mission_harness','autonomous_missions','fairplay_scenarios','agent_scenarios','narration_scenarios',
    'mining_scenarios','portal_materials','perception_smoke','auto_eat','vision_26_3'];
const failed=[];
console.log('Test workspace',home);
for (const name of suites) {
    console.log('Starting',name);
    const result=spawnSync(process.execPath,['tests/live/'+name+'.js'],{
        stdio:'inherit',env:{...process.env,AGENTCRAFT_HOME:home,MC_TEST_VERSION:'26.3'}
    });
    if (result.error) throw result.error;
    if (result.status !== 0) failed.push(name);
    console.log('Finished',name,result.status,result.signal);
}
if (failed.length) throw new Error('Failed suites: '+failed.join(', '));
