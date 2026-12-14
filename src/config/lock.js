import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';

// The OS releases the exclusive SQLite file lock on process death, including
// SIGKILL and container replacement. Never unlink the database itself. The PID
// marker keeps older workers from starting a second writer during an upgrade.
export function acquireLock(file, busy) {
    const db = new DatabaseSync(file + '.sqlite');
    try {
        try { db.exec('BEGIN EXCLUSIVE'); }
        catch (error) {
            if (error.errcode === 5) throw new Error(busy,{cause:error});
            throw error;
        }
        if (fs.existsSync(file)) {
            const owner = Number(fs.readFileSync(file,'utf8'));
            if (Number.isSafeInteger(owner) && owner > 0 && owner !== process.pid) {
                try {
                    process.kill(owner,0);
                    throw new Error(busy);
                } catch (error) {
                    if (error.code !== 'ESRCH') throw error;
                }
            }
            fs.unlinkSync(file);
        }
        fs.writeFileSync(file,JSON.stringify({pid:process.pid}),{mode:0o600,flag:'wx'});
    } catch (error) {
        db.close();
        throw error;
    }
    return () => {
        try { fs.rmSync(file,{force:true}); }
        finally { db.close(); }
    };
}
