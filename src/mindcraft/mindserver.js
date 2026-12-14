import { Server } from 'socket.io';
import express from 'express';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { defaults } from '../../settings.js';
import { isAuthorizedControlRequest, isLoopbackBindHost, resolveControlToken, resolveMindServerBindHost } from './security.js';
import { normalize, validateProvider, validateSettings, newProfile, versions, presets, languages } from '../config/workspace.js';
import { requestProvider, providers, ollamaCapabilities } from '../config/providers.js';
import { getServer } from './mcserver.js';
import { cameraIsFair } from '../agent/fairplay/vision_rule.js';
import { prepareVision } from '../agent/vision/browser_viewer.js';

const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
export function sanitizeDisplayText(value) {
    return String(value ?? '').replaceAll('<', '＜');
}

function sameHost(req, local) {
    try {
        const host = req.headers.host;
        const url = new URL('http://' + host);
        if (local && !isLoopbackBindHost(url.hostname.replace(/^\[|\]$/g,''))) return false;
        return !req.headers.origin || new URL(req.headers.origin).host === host;
    } catch { return false; }
}

export function createMindServer(appState, hostPublic = false, port = 8080) {
    const token = resolveControlToken(hostPublic);
    const host = resolveMindServerBindHost(hostPublic);
    const app = express();
    const server = http.createServer(app);
    const {agents, workspace} = appState;
    const web = appState.config?.settings.web_enabled !== false;
    const io = appState.io = new Server(server, {
        allowRequest: (req, accept) => accept(null, sameHost(req, !token))
    });
    app.disable('x-powered-by');
    app.use((req,res,next) => {
        if (!sameHost(req,!token)) return res.sendStatus(403);
        res.set('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; img-src 'self' data:");
        res.set('Referrer-Policy','no-referrer');
        next();
    });
    if (web) {
        app.use(express.static(publicDir));
        app.get('/assets/item/:agent/:name.png', async (req,res) => {
            const name = req.params.name;
            if (!/^[a-z0-9_]+$/.test(name)) return res.sendStatus(400);
            const {default:assets} = await import('minecraft-assets');
            const data = assets('1.21.11')?.textureContent?.[name]?.texture;
            if (!data) return res.sendStatus(404);
            res.type('png').end(Buffer.from(data.split(',')[1],'base64'));
        });
    }

    function status() {
        return [...agents.values()].map(a => ({name:a.name,in_game:!!a.in_game,state:a.state,
            viewerPort:a.settings.render_bot_view ? a.viewerPort : null, socket_connected:!!a.socket}));
    }
    appState.publish = () => io.to(['control','agents']).emit('agents-status', status());

    const listeners = new Set();
    let polling = false;
    const timer = setInterval(async () => {
        if (polling || !listeners.size) return;
        polling = true;
        try {
            const states = Object.create(null);
            await Promise.all([...agents.values()].filter(a => a.in_game && a.socket).map(async a => {
                try { states[a.name] = await a.socket.timeout(3000).emitWithAck('get-full-state'); }
                catch { states[a.name] = {error:'timeout'}; }
            }));
            for (const listener of listeners) listener.emit('state-update',states);
        } finally { polling = false; }
    },1000);
    server.once('close', () => clearInterval(timer));

    io.use((socket,next) => {
        const {agentToken, controlToken} = socket.handshake.auth;
        if (agentToken != null) {
            const entry = [...agents.values()].find(a => isAuthorizedControlRequest(agentToken,a.token));
            if (!entry) return next(new Error('unauthorized'));
            socket.data.entry = entry;
        } else if (!web || (token && !isAuthorizedControlRequest(controlToken,token))) {
            return next(new Error('unauthorized'));
        }
        next();
    });

    io.on('connection', socket => {
        const entry = socket.data.entry;
        if (entry) {
            const valid = name => name === entry.name && agents.get(name) === entry;
            socket.on('get-settings', (name,reply) => reply(valid(name) ? {settings:entry.effective} : {error:'unauthorized'}));
            function connect(name, ready) {
                if (!valid(name)) return;
                entry.socket = socket;
                entry.in_game = ready;
                entry.state = ready ? 'online' : 'starting';
                socket.join('agents');
                appState.publish();
            }
            socket.on('connect-agent-process', name => connect(name,false));
            socket.on('login-agent', name => connect(name,true));
            socket.on('disconnect', () => {
                if (entry.socket !== socket) return;
                entry.socket = null;
                entry.in_game = false;
                entry.state = 'stopped';
                appState.publish();
            });
            socket.on('chat-message', (target,data) => {
                if (valid(entry.name)) agents.get(target)?.socket?.emit('chat-message', entry.name, data);
            });
            socket.on('finish-task', name => {
                if (valid(name) && entry.settings.task && socket === entry.socket) void appState.shutdown();
            });
            socket.on('bot-output', (name,text) => {
                if (!valid(name)) return;
                entry.messages.push({from:name,text:String(text)});
                if (entry.messages.length > 100) entry.messages.shift();
                io.to('control').emit('bot-output',name,sanitizeDisplayText(text));
            });
            return;
        }
        socket.join('control');
        socket.emit('agents-status',status());
        socket.on('disconnect', () => listeners.delete(socket));
        socket.on('listen-to-agents', () => listeners.add(socket));

        function handle(event, fn) {
            socket.on(event, async (...args) => {
                const ack = typeof args.at(-1) === 'function' ? args.pop() : null;
                try {
                    const data = await fn(...args);
                    if (data?.success === false) throw new Error(data.error);
                    ack?.({success:true, data});
                } catch (error) {
                    const result = {success:false, error:error.message};
                    if (ack) ack(result);
                    else socket.emit('control-error',result);
                }
            });
        }
        handle('bootstrap', () => ({
            template:appState.config && newProfile(appState.config.settings,""), config:appState.config, providers, versions, presets, languages,
            history:Object.fromEntries([...agents.values()].map(a => [a.name, {messages:a.messages,logs:a.logs}])),
            port:appState.port
        }));
        if (workspace) {
            handle('configure', async (config,keys) => {
                const next = normalize(config);
                const current = appState.config.settings;
                // Code execution and task inputs are local operator choices.
                for (const field of ['allow_insecure_coding','task','brain_model','task_model','rp_model','model_selection','decisions']) {
                    if (JSON.stringify(next.settings[field]) !== JSON.stringify(current[field])) throw new Error('unauthorized');
                }
                if (cameraIsFair({},next.settings) && (next.settings.allow_vision || next.settings.native_vision || next.settings.render_bot_view))
                    await prepareVision(next.settings.minecraft_version,next.settings.allow_vision || next.settings.native_vision);
                workspace.save(next,keys);
                await appState.reload();
                return appState.config;
            });
            handle('models', async ({provider, key, model, tools, inspect}) => {
                validateProvider(provider);
                const secret = provider.auth ? key || workspace.key(provider) : '';
                if (provider.auth && !secret) throw new Error('key');
                if (inspect) return ollamaCapabilities(provider,secret,model);
                return requestProvider(provider,secret,model,tools);
            });
            handle('ping', ({host,port,minecraft_version}) => {
                validateSettings({host,port,minecraft_version});
                return getServer(host,port,minecraft_version);
            });
        } else {
            handle('create-agent', settings => {
                if (settings.allow_insecure_coding) throw new Error('unauthorized');
                return appState.createAgent(validateSettings({...defaults(),...settings}));
            });
            handle('destroy-agent', name => appState.remove(name));
        }
        for (const action of ['start','stop','restart']) handle(action+'-agent', name => appState.control(name,action));
        handle('stop-all-agents', () => Promise.all([...agents.keys()].map(name => appState.control(name,'stop'))));
        handle('shutdown', () => appState.shutdown());
        handle('send-message', (name, data) => {
            const a = agents.get(name);
            if (!a?.in_game || !a.socket) throw new Error('offline');
            if (typeof data?.message !== 'string' || !data.message.trim()) throw new Error('empty');
            a.socket.emit('send-message',{from:'ADMIN', message:data.message});
            a.messages.push({from:'ADMIN',text:data.message});
            if (a.messages.length > 100) a.messages.shift();
            io.to('control').emit('sent',name,data.message);
        });
        handle('mission', async (name, action, text) => {
            const a = agents.get(name);
            if (!a?.in_game || !a.socket) throw new Error('offline');
            const response = await a.socket.timeout(15000).emitWithAck('mission',action,text);
            if (response.error) throw new Error(response.error);
            return response;
        });
    });
    server.listen(port,host);
    return server;
}
