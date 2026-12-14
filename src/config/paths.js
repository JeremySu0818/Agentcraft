import path from 'node:path';
import os from 'node:os';

export function home() {
    return path.resolve(process.env.AGENTCRAFT_HOME || path.join(os.homedir(), '.agentcraft'));
}

export function botPath(name, ...parts) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Invalid bot directory');
    const root = path.join(home(), 'bots', name);
    const file = path.resolve(root, ...parts);
    if (file !== root && !file.startsWith(root + path.sep)) throw new Error('Invalid bot path');
    return file;
}
