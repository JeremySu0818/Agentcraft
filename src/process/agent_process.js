import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const worker = fileURLToPath(new URL('./init_agent.js', import.meta.url));

export class AgentProcess {
    constructor(name, port, token, {env, onExit, log}) {
        this.name = name;
        this.port = port;
        this.process_token = token;
        this.env = env;
        this.onExit = onExit;
        this.log = log;
    }

    start(restore, message, index) {
        if (this.child) throw new Error('running');
        const env = {...process.env, ...this.env, MINDCRAFT_AGENT_TOKEN:this.process_token};
        for (const key of Object.keys(env)) {
            if (Object.hasOwn(this.env,'OPENAI_API_KEY') && !Object.hasOwn(this.env,key) &&
                (key === 'AGENTCRAFT_KEYS_FILE' || key.endsWith('_API_KEY') || key.endsWith('_TOKEN') && key !== 'MINDCRAFT_AGENT_TOKEN')) delete env[key];
            if (key.startsWith('AGENTCRAFT_KEY_') || ['MINDCRAFT_CONTROL_TOKEN','SETTINGS_JSON','AGENTCRAFT_CONFIG'].includes(key)) delete env[key];
        }
        const args = [worker, '-n', this.name, '-p', String(this.port), '-c', String(index)];
        if (restore) args.push('-l');
        if (message) args.push('--init_message=' + message);
        const child = spawn(process.execPath, args, {env, stdio:['ignore','pipe','pipe']});
        this.child = child;
        this.stopping = false;
        const began = Date.now();
        for (const input of [child.stdout, child.stderr]) {
            createInterface({input}).on('line', line => this.log(line));
        }
        child.on('error', err => this.log(err.message));
        this.done = new Promise(resolve => child.once('close', (code, signal) => {
            this.child = null;
            clearTimeout(this.killTimer);
            resolve();
            this.onExit({code, signal, stopped:this.stopping, uptime:Date.now() - began});
        }));
    }

    stop() {
        if (this.child && !this.stopping) {
            this.stopping = true;
            const child = this.child;
            child.kill('SIGTERM');
            this.killTimer = setTimeout(() => child.kill('SIGKILL'), 8000);
        }
        return this.done;
    }
}
