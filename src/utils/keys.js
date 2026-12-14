import { readFileSync } from 'node:fs';

// Legacy adapter keys are opt-in. Never trust a keys.json in the launch directory.
const keys = process.env.AGENTCRAFT_KEYS_FILE
    ? JSON.parse(readFileSync(process.env.AGENTCRAFT_KEYS_FILE,'utf8')) : {};
export function hasKey(name) {
    return process.env[name] ?? keys[name];
}
export function getKey(name) {
    const value = hasKey(name);
    if (!value) throw new Error('Missing credential ' + name);
    return value;
}
