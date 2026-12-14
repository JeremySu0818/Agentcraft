import settings from './settings.js';
import { containsCommand } from './commands/syntax.js';

function runDetached(operation, context) {
    Promise.resolve(operation).catch(error => {
        console.error(`${context}:`, error);
    });
}

export class Conversation {
    constructor(name, agent) {
        this.agent = agent;
        this.name = name;
        this.active = false;
        this.ignore_until_start = false;
        this.blocked = false;
        this.in_queue = [];
        this.inMessageTimer = null;
        this.responseGeneration = 0;
    }

    clearTimer() {
        // Invalidate decisions still waiting on a model or self-prompter pause.
        this.responseGeneration++;
        if (this.inMessageTimer) {
            clearTimeout(this.inMessageTimer);
            this.inMessageTimer = null;
        }
    }

    reset() {
        this.clearTimer();
        this.active = false;
        this.ignore_until_start = false;
        this.in_queue = [];
    }

    end() {
        this.clearTimer();
        this.active = false;
        this.ignore_until_start = true;
        const full_message = compileInMessages(this);
        if (full_message.message.trim().length > 0) {
            runDetached(
                this.agent.history.add(this.name, full_message.message),
                `Failed to archive queued conversation with ${this.name}`
            );
        }
        // add the full queued messages to history, but don't respond

        if (this.agent.last_sender === this.name)
            this.agent.last_sender = null;
    }

    queue(message) {
        this.in_queue.push(message);
    }
}

const WAIT_TIME_START = 30000;
export class ConversationManager {
    constructor(agent) {
        this.agent = agent;
        this.names = new Set();
        this.online = new Set();
        this.convos = Object.create(null);
        this.activeConversation = null;
        this.awaiting_response = false;
        this.connection_timeout = null;
        this.wait_time_limit = WAIT_TIME_START;
    }

    _getConvo(name) {
        if (!this.convos[name])
            this.convos[name] = new Conversation(name,this.agent);
        return this.convos[name];
    }

    _startMonitor() {
        clearInterval(this.connection_monitor);
        let wait_time = 0;
        let last_time = Date.now();
        this.connection_monitor = setInterval(() => {
            if (!this.activeConversation) {
                this._stopMonitor();
                return; // will clean itself up
            }

            let delta = Date.now() - last_time;
            last_time = Date.now();
            let convo_partner = this.activeConversation.name;

            if (this.awaiting_response && this.agent.isIdle()) {
                wait_time += delta;
                if (wait_time > this.wait_time_limit) {
                    runDetached(
                        this.agent.handleMessage('system', `${convo_partner} hasn't responded in ${this.wait_time_limit/1000} seconds, respond with a message to them or your own action.`),
                        `Failed to prompt for stalled conversation with ${convo_partner}`
                    );
                    wait_time = 0;
                    this.wait_time_limit*=2;
                }
            }
            else if (!this.awaiting_response){
                this.wait_time_limit = WAIT_TIME_START;
                wait_time = 0;
            }

            if (!this.otherAgentInGame(convo_partner) && !this.connection_timeout) {
                this.connection_timeout = setTimeout(() => {
                    if (this.otherAgentInGame(convo_partner)){
                        this._clearMonitorTimeouts();
                        return;
                    }
                    if (!this.agent.self_prompter.isPaused()) {
                        this.endConversation(convo_partner);
                        runDetached(
                            this.agent.handleMessage('system', `${convo_partner} disconnected, conversation has ended.`),
                            `Failed to report disconnected conversation partner ${convo_partner}`
                        );
                    }
                    else {
                        this.endConversation(convo_partner);
                    }
                }, 10000);
            }
        }, 1000);
    }

    _stopMonitor() {
        clearInterval(this.connection_monitor);
        this.connection_monitor = null;
        this._clearMonitorTimeouts();
    }

    _clearMonitorTimeouts() {
        this.awaiting_response = false;
        clearTimeout(this.connection_timeout);
        this.connection_timeout = null;
    }

    async startConversation(send_to, message) {
        const convo = this._getConvo(send_to);
        convo.reset();
        const generation = convo.responseGeneration;

        if (this.agent.self_prompter.isActive()) {
            await this.agent.self_prompter.pause();
        }
        if (convo.responseGeneration !== generation || convo.active)
            return;
        convo.active = true;
        this.activeConversation = convo;
        this._startMonitor();
        this.sendToBot(send_to, message, true, false);
    }

    startConversationFromOtherBot(name) {
        const convo = this._getConvo(name);
        convo.active = true;
        this.activeConversation = convo;
        this._startMonitor();
    }

    sendToBot(send_to, message, start=false, open_chat=true) {
        if (!this.isOtherAgent(send_to)) {
            console.warn(`${this.agent.name} tried to send bot message to non-bot ${send_to}`);
            return;
        }
        const convo = this._getConvo(send_to);

        if (settings.chat_bot_messages && open_chat)
            runDetached(this.agent.openChat(`(To ${send_to}) ${message}`), `Failed to mirror message to ${send_to}`);

        if (convo.ignore_until_start)
            return;
        convo.active = true;

        const end = message.includes('!endConversation');
        const json = {
            'message': message,
            start,
            end,
        };

        this.awaiting_response = true;
        this.agent.control.sendChat(send_to, json);
    }

    async receiveFromBot(sender, received) {
        const convo = this._getConvo(sender);

        if (convo.ignore_until_start && !received.start)
            return;

        // check if any convo is active besides the sender
        if (this.inConversation() && !this.inConversation(sender)) {
            this.sendToBot(sender, `I'm talking to someone else, try again later. !endConversation("${sender}")`, false, false);
            this.endConversation(sender);
            return;
        }

        if (received.start) {
            convo.reset();
            this.startConversationFromOtherBot(sender);
        }

        this._clearMonitorTimeouts();
        convo.clearTimer();
        const generation = convo.responseGeneration;
        convo.queue(received);

        // responding to conversation takes priority over self prompting
        if (this.agent.self_prompter.isActive()){
            await this.agent.self_prompter.pause();
        }

        if (convo.responseGeneration !== generation)
            return;
        await this._scheduleProcessInMessage(sender, received, convo, generation);
    }

    responseScheduledFor(sender) {
        if (!this.isOtherAgent(sender) || !this.inConversation(sender))
            return false;
        const convo = this._getConvo(sender);
        return !!convo.inMessageTimer;
    }

    isOtherAgent(name) {
        return this.names.has(name);
    }

    otherAgentInGame(name) {
        return this.online.has(name);
    }

    updateAgents(agents) {
        this.names = new Set(agents.map(a => a.name));
        this.online = new Set(agents.filter(a => a.in_game).map(a => a.name));
    }

    getInGameAgents() {
        return [...this.online];
    }

    inConversation(other_agent=null) {
        if (other_agent)
            return this.convos[other_agent]?.active;
        return Object.values(this.convos).some(c => c.active);
    }

    endConversation(sender) {
        const convo = this.convos[sender];
        if (!convo)
            return;

        convo.end();
        if (this.activeConversation?.name === sender) {
            this._stopMonitor();
            this.activeConversation = null;
            if (this.agent.self_prompter.isPaused() && !this.inConversation()) {
                runDetached(this._resumeSelfPrompter(), 'Failed to resume self-prompting after conversation end');
            }
        }
    }

    endAllConversations() {
        for (const sender in this.convos) {
            this.endConversation(sender);
        }
        if (this.agent.self_prompter.isPaused()) {
            runDetached(this._resumeSelfPrompter(), 'Failed to resume self-prompting after ending conversations');
        }
    }

    forceEndCurrentConversation() {
        if (this.activeConversation) {
            let sender = this.activeConversation.name;
            this.sendToBot(sender, '!endConversation("' + sender + '")', false, false);
            this.endConversation(sender);
        }
    }

    async _scheduleProcessInMessage(sender, received, convo, generation) {
        let otherAgentBusy = containsCommand(received.message);

        const scheduleResponse = (delay) => {
            if (convo.responseGeneration !== generation || convo.ignore_until_start)
                return;
            convo.inMessageTimer = setTimeout(() => {
                if (convo.responseGeneration === generation)
                    this._processInMessageQueue(sender);
            }, delay);
        };

        if (!this.agent.isIdle() && otherAgentBusy) {
            // both are busy
            let canTalkOver = talkOverActions.some(a => this.agent.actions.currentActionLabel.includes(a));
            if (canTalkOver)
                scheduleResponse(fastDelay);
            // otherwise don't respond
        }
        else if (otherAgentBusy)
            // other bot is busy but I'm not
            scheduleResponse(longDelay);
        else if (!this.agent.isIdle()) {
            // I'm busy but other bot isn't
            let canTalkOver = talkOverActions.some(a => this.agent.actions.currentActionLabel.includes(a));
            if (canTalkOver) {
                scheduleResponse(fastDelay);
            }
            else {
                let shouldRespond = await this.agent.prompter.promptShouldRespondToBot(received.message);
                console.log(`${this.agent.name} decided to ${shouldRespond?'respond':'not respond'} to ${sender}`);
                if (shouldRespond)
                    scheduleResponse(fastDelay);
            }
        }
        else {
            // neither are busy
            scheduleResponse(fastDelay);
        }
    }

    _processInMessageQueue(name) {
        const convo = this._getConvo(name);
        convo.inMessageTimer = null;
        if (convo.ignore_until_start || convo.in_queue.length === 0)
            return;
        this._handleFullInMessage(name, compileInMessages(convo));
    }

    _handleFullInMessage(sender, received) {
        console.log(`${this.agent.name} responding to "${received.message}" from ${sender}`);

        const convo = this._getConvo(sender);
        convo.active = true;

        let message = _tagMessage(received.message);
        if (received.end) {
            this.endConversation(sender);
            message = `Conversation with ${sender} ended with message: "${message}"`;
            sender = 'system'; // bot will respond to system instead of the other bot
        }
        else if (received.start)
            this.agent.shut_up = false;
        convo.inMessageTimer = null;
        runDetached(this.agent.handleMessage(sender, message), `Failed to handle queued conversation message from ${sender}`);
    }

    async _resumeSelfPrompter() {
        await new Promise(resolve => setTimeout(resolve, 5000));
        if (this.agent.self_prompter.isPaused() && !this.inConversation()) {
            this.agent.self_prompter.start();
        }
    }
}

/*
This function controls conversation flow by deciding when the bot responds.
The logic is as follows:
- If neither bot is busy, respond quickly with a small delay.
- If only the other bot is busy, respond with a long delay to allow it to finish short actions (ex check inventory)
- If I'm busy but other bot isn't, let LLM decide whether to respond
- If both bots are busy, don't respond until someone is done, excluding a few actions that allow fast responses
- New messages received during the delay will reset the delay following this logic, and be queued to respond in bulk
*/
const talkOverActions = ['stay', 'followPlayer', 'mode:']; // all mode actions
const fastDelay = 200;
const longDelay = 5000;

export function compileInMessages(convo) {
    let pack = {};
    const messages = [];
    while (convo.in_queue.length > 0) {
        pack = convo.in_queue.shift();
        messages.push(pack.message);
    }
    pack.message = messages.join('\n');
    return pack;
}

function _tagMessage(message) {
    return "(FROM OTHER BOT)"+message;
}
