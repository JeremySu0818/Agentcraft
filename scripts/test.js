import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const home=mkdtempSync(join(tmpdir(),'agentcraft-regression-'));
try {
    const result=spawnSync(process.execPath,['--test','tests/**/*.test.js'], {
        stdio:'inherit',env:{...process.env,AGENTCRAFT_HOME:home}
    });
    if (result.error) throw result.error;
    process.exitCode=result.status ?? 1;
} finally { rmSync(home,{recursive:true,force:true}); }
