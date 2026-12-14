import { io } from 'socket.io-client';
import { mindServerClientUrl } from '../mindcraft/security.js';

// agent's individual connection to the mindserver
// connect to the configured local MindServer address

export class MindServerProxy {
    constructor() {
        this.socket = null;
        this.connected = false;
        this.agents = [];
        this.convoManager = null;
        this.getFullState = null;

    }

    async connect(name, port) {
        if (this.connected) return;

        this.name = name;
        const agentToken = process.env.MINDCRAFT_AGENT_TOKEN;
        if (!agentToken) {
            throw new Error('Missing MINDCRAFT_AGENT_TOKEN for MindServer agent authentication.');
        }
        this.socket = io(mindServerClientUrl(port), {
            auth: { agentToken },
        });

        await new Promise((resolve, reject) => {
            this.socket.once('connect', resolve);
            this.socket.once('connect_error', reject);
        });

        // Load this process's per-agent settings before importing the Agent
        // runtime. Several runtime modules snapshot settings during module
        // evaluation, so importing them before this handshake can freeze the
        // root/default values instead of the settings for this agent.
        const response = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Settings request timed out after 5 seconds'));
            }, 5000);

            this.socket.emit('get-settings', name, (settingsResponse) => {
                clearTimeout(timeout);
                if (settingsResponse.error) {
                    reject(new Error(settingsResponse.error));
                    return;
                }
                resolve(settingsResponse);
            });
        });

        return response.settings;
    }

    attach(agent, getFullState) {
        this.agent = agent;
        this.convoManager = agent.conversations;
        this.getFullState = getFullState;

        this._registerSocketHandlers();
        this.connected = true;
        console.log(this.name, 'connected to MindServer');

        this.socket.emit('connect-agent-process', this.name);
    }

    _registerSocketHandlers() {
        this.socket.on('disconnect', () => {
            console.log('Disconnected from MindServer');
            this.connected = false;
            if (this.agent) {
                this.agent.cleanKill('Disconnected from MindServer. Killing agent process.');
            }
        });

        this.socket.on('agent-auth-error', ({ error } = {}) => {
            console.error(error || 'MindServer rejected agent authentication.');
        });

        this.socket.on('chat-message', (agentName, json) => {
            this.convoManager.receiveFromBot(agentName, json).catch(error => console.error(error));
        });

        this.socket.on('agents-status', (agents) => {
            this.agents = agents;
            this.convoManager.updateAgents(agents);
            if (this.agent?.task) {
                console.log(this.agent.name, 'updating available agents');
                this.agent.task.updateAvailableAgents(agents);
            }
        });

        this.socket.on('mission', async (action, text, reply) => {
            try {
                const runtime = this.agent.agentSystem?.autonomy;
                if (!runtime?.store) throw new Error('noMission');
                reply(await runtime.operator(action, text));
            } catch (error) { reply({error:error.message}); }
        });

        this.socket.on('send-message', (data) => {
            try {
                this.agent.handleMessage('ADMIN', data.message).catch(error => console.error(error.message));
            } catch (error) {
                console.error('Error: ', JSON.stringify(error, Object.getOwnPropertyNames(error)));
            }
        });

        this.socket.on('get-full-state', (callback) => {
            try {
                if (!this.agent || !this.getFullState) {
                    callback(null);
                    return;
                }
                const state = this.getFullState(this.agent);
                callback(state);
            } catch (error) {
                console.error('Error getting full state:', error);
                callback(null);
            }
        });
    }


    getAgents() {
        return this.agents;
    }

    getNumOtherAgents() {
        return this.agents.length - 1;
    }

    login() {
        this.socket.emit('login-agent', this.agent.name);
    }

    shutdown() {
        this.socket.emit('finish-task', this.name);
    }

    sendChat(target, envelope) {
        this.socket.emit('chat-message', target, envelope);
    }

    output(message) {
        this.socket.emit('bot-output', this.name, message);
    }
}
