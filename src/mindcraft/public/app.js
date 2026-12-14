import {$,t,node,field,button,panel,title,sub,row,notify,fail,stack,tag,pairs,icon} from './ui.js';
import {editors} from './editors.js';

const token = location.hash.slice(1) || sessionStorage.getItem('control');
if (location.hash) history.replaceState(null,'','/');
const socket = io({auth:{controlToken:token},autoConnect:false});
let session, agents = [], states = {}, current = '', tab = 'chat';
const drafts = new Map();
const header = $('header'), body = $('article');
function rpc(event,...args) {
    if (!socket.connected) return Promise.reject(new Error('offline'));
    return socket.timeout(150000).emitWithAck(event,...args).then(result => {
        if (!result.success) throw new Error(result.error);
        return result.data;
    });
}
function activity() {
    return session.history[current] ??= {messages:[],logs:[]};
}
function badge(state) {
    return node('span','tag',node('span','dot '+state),t(state));
}
function navigate(name,section = 'chat') {
    current = name;
    tab = section;
    render();
}
function render() {
    if (!session) return;
    const {config} = session;
    const ui = editors(session,rpc);
    const language = config?.settings.ui_language ?? 'en';
    if (document.documentElement.lang !== language) {
        $('#notice').hidden = true;
        document.documentElement.lang = language;
    }
    if (!agents.some(a=>a.name===current)) current = agents[0]?.name ?? '';
    const active = agents.find(a=>a.name===current);
    const bot = config?.profiles.find(b=>b.name===current);
    const settings = config?.settings;
    const nav = $('nav');
    nav.replaceChildren(button('bots',()=>navigate(current),tab!=='providers'?'chosen':''));
    if (settings) nav.append(button('server',()=>ui.preferences(true)),button('providers',()=>navigate(current,'providers'),tab==='providers'?'chosen':''),button('settings',()=>ui.preferences(false)));
    const sidebar = $('#bots');
    sidebar.replaceChildren(node('small','',t('bots')+' · '+agents.length));
    for (const agent of agents) {
        const item = button(agent.name,()=>navigate(agent.name),agent.name===current?'chosen':'');
        item.replaceChildren(node('span','dot '+agent.state),agent.name);
        sidebar.append(item);
    }
    if (config) sidebar.append(button('add',()=>ui.profile()));
    $('#network').replaceChildren(node('span','dot online'),t('connected'));
    header.replaceChildren(node('h1','',t(tab==='providers'?tab:'bots')));
    body.replaceChildren();
    if (tab === 'providers') {
        header.append(button('addProvider',()=>ui.provider(),'primary'));
        body.append(ui.directory());
        return;
    }
    if (!active) {
        body.append(panel(title('selectBot'),config ? button('add',()=>ui.profile(),'primary') : sub(t('waiting'))));
        return;
    }
    const running = active.in_game || active.state==='starting';
    const controls = row();
    if (bot) controls.append(button('edit',()=>ui.profile(bot)));
    for (const action of running ? ['restart','stop'] : ['start'])
        controls.append(button(action,()=>rpc(action+'-agent',current),running?'':'primary'));
    if (!running && bot) controls.append(button('remove',()=>ui.remove('profiles',bot),'danger'));
    header.append(controls);
    const avatar = node('img');
    avatar.src='/mark.svg';
    avatar.alt='';
    const profile = node('div','',row(node('h2','',current),badge(active.state)),
        sub([bot?.provider,bot?.model ?? states[current]?.model].filter(Boolean).join(' / ')),
        sub(settings ? settings.host+' · Java '+settings.minecraft_version : ''));
    const tabs = node('div','tabs');
    for (const key of ['chat','mission','observe','logs'])
        tabs.append(button(key,()=>navigate(current,key),tab===key?'chosen':''));
    body.append(node('section','hero',avatar,profile),tabs);
    const main = stack(), side = stack();
    main.id='page';
    side.id='status';
    body.append(node('div','columns',main,side));
    if (tab==='chat') {
        const thread = node('div');
        thread.id='thread';
        thread.setAttribute('role','log');
        const input = node('textarea');
        input.placeholder=t('message');
        input.setAttribute('aria-label',t('message'));
        input.rows=2;
        input.value=drafts.get(current) ?? '';
        input.oninput=()=>drafts.set(current,input.value);
        const send = button('send',async()=>{
            const name = current;
            if (!input.value.trim()) throw new Error('empty');
            const value = input.value;
            await rpc('send-message',name,{message:value});
            if (value===input.value) {input.value='';drafts.delete(name);}
            input.focus();
        },'primary');
        send.disabled=input.disabled=!active.in_game;
        input.onkeydown=event=>{
            if (event.key==='Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                send.click();
            }
        };
        main.append(node('section','panel chat',thread,node('div','compose',input,send)));
        drawChat();
    } else if (tab==='mission') {
        const status = node('div');
        status.id = 'mission';
        const input = node('textarea');
        input.rows=5;
        input.placeholder = t('objective');
        input.setAttribute('aria-label', t('objective'));
        const key = current + '/mission';
        input.value = drafts.get(key) ?? '';
        input.oninput = () => drafts.set(key,input.value);
        const assign = button('assign',async()=>{
            if (!input.value.trim()) throw new Error('empty');
            if (states[current]?.mission && !confirm(t('confirm'))) return;
            await rpc('mission',current,'assign',input.value);
            drafts.delete(key);
            input.value='';
            notify(t('saved'));
        },'primary');
        assign.disabled = !active.in_game || bot?.autonomous === false;
        main.append(status);
        if (bot?.autonomous === false) main.append(panel(sub(t('autonomous')+' · '+t('no')),button('edit',()=>ui.profile(bot))));
        else main.append(panel(title('assign'),input,assign));
    } else if (tab==='logs') {
        const logs = node('pre');
        logs.id='logs';
        main.append(logs);
        drawLogs();
    }
    refresh();
}
function drawChat() {
    const thread = $('#thread');
    if (!thread) return;
    const messages = activity().messages;
    if (!messages.length) thread.replaceChildren(node('div','empty',icon('chat'),title('first'),sub(t('hint'))));
    else thread.replaceChildren(...messages.map(m=>node('div',m.from==='ADMIN'?'bubble mine':'bubble',
        sub(m.from==='ADMIN'?t('you'):m.from),node('p','',m.text))));
    thread.scrollTop = thread.scrollHeight;
}
function drawLogs() {
    const logs = $('#logs');
    if (!logs) return;
    const bottom = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 40;
    logs.textContent = activity().logs.join('\n') || t('waiting');
    if (bottom) logs.scrollTop = logs.scrollHeight;
}
function meter(key, value) {
    const track = node('div','track'+(key==='hunger'?' food':''));
    for (let i=0;i<20;i++) track.append(node('b',i<value?'full':''));
    return node('div','',node('div','row between',t(key),node('strong','',value+' / 20')),track);
}
function missionView(m) {
    const area = $('#mission');
    const signature = JSON.stringify(m ?? null);
    if (!area || area.dataset.signature===signature) return;
    area.dataset.signature=signature;
    if (!m) return area.replaceChildren(panel(sub(t('noMission'))));
    const controls = row(badge(m.status));
    if (!['completed','cancelled'].includes(m.status)) {
        for (const action of [['paused','needs_input'].includes(m.status)?'resume':'pause','cancel']) {
            controls.append(button(action,async()=>{
                if (action==='cancel' && !confirm(t('confirm'))) return;
                await rpc('mission',current,action);
                notify(t('saved'));
            }));
        }
    }
    const details = panel(controls,pairs({requests:m.requests,actions:m.actions}));
    if (m.report) details.append(node('p','',m.report));
    if (m.reason) details.append(sub(t(m.reason)));
    details.append(button('original',async()=>{
        const {text} = await rpc('mission',current,'read');
        const dialog = $('dialog');
        dialog.replaceChildren(stack(title('original'),node('pre','',text),button('close',()=>dialog.close())));
        dialog.showModal();
    }));
    if (m.plan.length) details.append(title('plan'),...m.plan.map(step=>row(tag(t(step.status)),node('p','',step.description))));
    area.replaceChildren(details);
}
function refresh() {
    const status = $('#status');
    if (!status) return;
    const state = states[current];
    const g = state?.gameplay;
    if (!g) {
        status.replaceChildren(panel(sub(t(state?.error ?? 'waiting'))));
        if (tab==='observe') $('#page').replaceChildren();
        missionView(null);
        return;
    }
    const position = Object.values(g.position).map(Math.floor).join('  /  ');
    // A stopped self-prompter leaves a connected bot available for commands.
    const summary = panel(node('div','row between',title('observe'),tag(t(state.action.kind === 'stopped' ? 'idle' : state.action.kind))),
        meter('health',g.health),meter('hunger',g.hunger),pairs({position,biome:g.biome,weather:t(g.weather),dimension:t(g.dimension)}));
    if (tab!=='mission') {
        const m = state.mission;
        status.replaceChildren(summary,panel(title('mission'),m ? badge(m.status) : sub(t('noMission')),
            m ? sub(t(m.reason)) : null,button('mission',()=>navigate(current,'mission'))));
    } else {
        status.replaceChildren(summary);
        missionView(state.mission);
    }
    if (tab==='observe') {
        const counts = state.inventory.counts;
        const inventory = row();
        for (const [name,count] of Object.entries(counts)) {
            const img = node('img');
            img.alt='';
            img.src='/assets/item/'+current+'/'+encodeURIComponent(name)+'.png';
            img.onerror=()=>img.remove();
            inventory.append(node('span','chip',img,name+' × '+count));
        }
        const nearby = [...state.nearby.humanPlayers,...state.nearby.botPlayers,...state.nearby.entityTypes];
        const contents = panel(title('nearby'),row(...(nearby.length?nearby:['—']).map(tag)),
            pairs({...state.surroundings,fair_play:t(state.fairPlay),cartography_enabled:t(state.cartography?'yes':'no')}));
        const port=agents.find(a=>a.name===current)?.viewerPort;
        if (port) {
            const link=node('a','link',t('render_bot_view'));
            link.href='http://127.0.0.1:'+port;
            link.target='_blank';
            link.rel='noopener';
            contents.append(link);
        }
        $('#page').replaceChildren(panel(title('inventory'),sub(state.inventory.stacksUsed+' / '+state.inventory.totalSlots),inventory),contents);
    }
}
socket.on('connect',async()=>{
    try {
        session=await rpc('bootstrap');
        Object.setPrototypeOf(session.history,null);
        if (socket.auth.controlToken) sessionStorage.setItem('control',socket.auth.controlToken);
        $('dialog').close();
        socket.emit('listen-to-agents');
        render();
    } catch (error) {fail(error);}
});
socket.on('connect_error',error=>{
    if (error.message!=='unauthorized') return fail(error);
    const key=field('unauthorized','');
    key.el.type='password';
    const dialog=$('dialog');
    dialog.replaceChildren(stack(title('login'),key.label,button('login',()=>{
        socket.auth.controlToken=key.value;
        socket.connect();
    },'primary')));
    if (!dialog.open) dialog.showModal();
});
socket.on('disconnect',()=>{
    $('#network').textContent=t('disconnected');
    states={};
    agents=[];
    body.replaceChildren(panel(sub(t('disconnected'))));
    header.replaceChildren();
});
socket.on('configuration', config=>{
    if (!session) return;
    session.config=config;
    render();
});
socket.on('agents-status',list=>{
    agents=list;
    for (const a of agents) if (!a.in_game) delete states[a.name];
    render();
});
socket.on('state-update',next=>{states=next;refresh();});
for (const event of ['bot-output','sent','log']) socket.on(event,(name,text)=>{
    if (!session) return;
    const record = session.history[name] ??= {messages:[], logs:[]};
    const list = event==='log' ? record.logs : record.messages;
    list.push(event==='log'?text:{from:event==='sent'?'ADMIN':name,text});
    if (list.length > (event==='log'?300:100)) list.shift();
    if (name===current) event==='log'?drawLogs():drawChat();
});
socket.connect();
