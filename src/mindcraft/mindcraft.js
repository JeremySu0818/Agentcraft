import { randomBytes, createHash } from 'node:crypto';
import { once } from 'node:events';
import { watchFile, unwatchFile } from 'node:fs';
import open from 'open';
import { createMindServer } from './mindserver.js';
import { AgentProcess } from '../process/agent_process.js';
import { getServer } from './mcserver.js';
import { mindServerClientUrl, resolveControlToken } from './security.js';
import { workerSettings } from '../config/workspace.js';
import { providers } from '../config/providers.js';

export async function waitForServerListening(server) {
    if (!server.listening) await once(server, 'listening');
}

export class Supervisor {
    agents = new Map();
    pending = Promise.resolve();
    closed = false;

    constructor(workspace, config) {
        this.workspace = workspace;
        this.config = config;
    }

    async listen(port, autoOpen = false, hostPublic = false) {
        this.server = createMindServer(this, hostPublic, port);
        await waitForServerListening(this.server);
        this.port = this.server.address().port;
        const url = new URL(mindServerClientUrl(this.port, hostPublic));
        console.log('Agentcraft', url.origin);
        if (autoOpen && this.config?.settings.web_enabled !== false) {
            const token = resolveControlToken(hostPublic);
            if (token) url.hash = token;
            void open(url.href).catch(error => console.error(error.message));
        }
        if (this.workspace) {
            watchFile(this.workspace.file, {interval:750}, () => {
                this.reload().catch(error => console.error('Configuration:',error.message));
            });
            await this.reload();
        }
        return this;
    }

    serialize(task) {
        const next = this.pending.then(() => {
            if (this.closed) throw new Error('closed');
            return task();
        });
        this.pending = next.catch(() => {});
        return next;
    }

    reload() {
        return this.serialize(async () => {
            const data = this.workspace.load();
            if (this.applied && this.config.revision === data.revision) return;
            this.config = data;
            for (const name of this.agents.keys()) {
                if (!data.profiles.some(p => p.name === name)) await this.remove(name);
            }
            for (const bot of data.profiles) {
                const provider = data.providers.find(p => p.id === bot.provider);
                const settings = workerSettings(data, bot);
                const key = this.workspace.key(provider);
                const env = {CARTOGRAPHY_TOKEN:this.workspace.mapKey(settings),CARTOGRAPHY_SERVICE_URL:settings.cartography_service_url,
                    OPENAI_API_KEY:'', OPENAI_ORG_ID:'', OPENAI_PROJECT_ID:'',
                    [provider.type === 'ollama' ? 'AGENTCRAFT_OLLAMA_KEY' : providers[provider.type].api === 'anthropic' ? 'ANTHROPIC_API_KEY':'OPENAI_API_KEY']:key};
                const {ui_language, auto_open_ui, web_enabled, mindserver_port, ...effective} = settings;
                const hash = createHash('sha256').update(JSON.stringify([effective, env, bot.enabled])).digest('hex');
                const prior = this.agents.get(bot.name);
                if (prior?.hash === hash) continue;
                const start = bot.enabled && (!prior || !prior.manualStop || !prior.enabled);
                if (prior) await this.remove(bot.name);
                await this.createAgent(settings, {env, hash, start, enabled:bot.enabled, index:prior?.index});
            }
            this.applied = true;
            this.io.to('control').emit('configuration', this.config);
            this.publish();
        });
    }

    async createAgent(input, {env = {}, hash, start = true, enabled = true, index} = {}) {
        const settings = structuredClone(input);
        const name = settings.profile?.name;
        if (!/^[A-Za-z0-9_]{3,16}$/.test(name ?? '') || this.agents.has(name))
            return {success:false,error:'name'};
        const used = new Set([...this.agents.values()].map(a => a.index));
        index ??= 0;
        while (used.has(index)) index++;
        const entry = {name, index, settings, hash, enabled, manualStop:!start, logs:[], messages:[], state:'stopped',
            token:randomBytes(32).toString('hex'), viewerPort:3000 + index};
        this.agents.set(name, entry);
        const log = line => {
            for (const [key,secret] of Object.entries(env)) if (secret && /KEY|TOKEN/.test(key)) line = line.replaceAll(secret, '•••');
            line = line.replaceAll(entry.token, '•••').slice(0, 4000);
            console.log('[' + name + ']', line);
            entry.logs.push(line);
            if (entry.logs.length > 300) entry.logs.shift();
            this.io.to('control').emit('log', name, line);
        };
        entry.process = new AgentProcess(name, this.port, entry.token, {
            env, log, onExit:({code,signal,stopped,uptime}) => {
                if (this.agents.get(name) !== entry || this.closed) return;
                entry.in_game = false;
                entry.socket?.disconnect();
                entry.state = stopped || code === 0 ? 'stopped' : 'failed';
                log('Exit ' + (signal ?? code));
                this.publish();
                if (stopped || !code && !signal) return;
                if (code > 1 && settings.task) {
                    process.exitCode = code;
                    void this.shutdown();
                } else if (uptime >= 10000) {
                    entry.retry = setTimeout(() => {
                        if (!entry.manualStop && !this.closed && this.agents.get(name) === entry)
                            void this.control(name,'restart').catch(error => log(error.message));
                    }, 2000);
                }
            }
        });
        entry.log = log;
        if (start) return this.launch(entry);
        return {success:true};
    }

    async launch(entry, restart = false) {
        entry.state = 'starting';
        entry.manualStop = false;
        this.publish();
        const settings = entry.settings;
        entry.effective = structuredClone(settings);
        try {
            const server = await getServer(settings.host, settings.port, settings.minecraft_version, settings.ui_language);
            entry.effective.port = server.port;
            entry.effective.host = server.host;
            if (settings.minecraft_version === 'auto') entry.effective.minecraft_version = server.version;
        } catch (error) {
            entry.log(error.message);
            if (settings.port === -1) {
                entry.state = 'failed';
                this.publish();
                return {success:false,error:error.message};
            }
        }
        if (this.closed || entry.manualStop) return {success:false,error:'stopped'};
        entry.process.start(restart || settings.load_memory, restart ? null : settings.init_message, entry.index);
        return {success:true};
    }

    control(name, action) {
        return this.serialize(async () => {
            const entry = this.agents.get(name);
            if (!entry) throw new Error('name');
            if (action === 'start' && entry.process.child) throw new Error('running');
            clearTimeout(entry.retry);
            entry.manualStop = true;
            await entry.process.stop();
            if (action === 'stop') return {success:true};
            return this.launch(entry, action === 'restart');
        });
    }

    async remove(name) {
        const entry = this.agents.get(name);
        if (!entry) return;
        this.agents.delete(name);
        clearTimeout(entry.retry);
        await entry.process.stop();
        entry.socket?.disconnect();
        this.publish();
    }

    async shutdown() {
        if (this.closed) return;
        this.closed = true;
        if (this.workspace) unwatchFile(this.workspace.file);
        await this.pending;
        await Promise.all([...this.agents.keys()].map(name => this.remove(name)));
        await this.io.close();
    }
}

export async function init(hostPublic = false, port = 8080, autoOpen = true) {
    return new Supervisor().listen(port, autoOpen, hostPublic);
}
