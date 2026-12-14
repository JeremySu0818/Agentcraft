import {$,t,node,field,button,panel,title,sub,row,notify,fail,stack} from './ui.js';

function modal(key,content,save) {
    const dialog = $('dialog');
    const form = node('form','stack', title(key),content,node('div','feedback'),sub(t('restartHint')));
    const submit = button('save',async () => {
        if (!form.reportValidity()) return;
        await save();
        dialog.close();
        notify(t('saved'));
    },'primary');
    form.onsubmit = event => { event.preventDefault(); submit.click(); };
    form.append(node('footer','',button('close',()=>dialog.close()),submit));
    dialog.replaceChildren(form);
    dialog.showModal();
}

export function editors(session, rpc) {
    const {config,providers,presets,versions,languages,template} = session;
    const settings = config?.settings;
    const save = (draft,keys={}) => rpc('configure',draft,keys);
    function provider(item) {
        const p = item || {id:'',type:'compatible',url:'',auth:false};
        const id = field('providerName',p.id);
        id.el.required = true;
        id.el.readOnly = !!item;
        const type = field('provider',p.type,Object.fromEntries(Object.entries(providers).map(([k,v])=>[k,v.name])));
        const url = field('url',p.url);
        url.el.required = true;
        const auth = field('useKey',p.auth);
        const key = field('key','');
        key.el.type = 'password';
        key.el.autocomplete = 'new-password';
        key.el.placeholder = item ? t('keepKey') : '';
        function reflect() {
            auth.label.hidden = !providers[type.value].optional;
            key.label.hidden = !auth.value;
        }
        type.el.onchange = () => {
            const selected = providers[type.value];
            url.el.value = selected.url;
            auth.el.checked = !selected.optional;
            key.el.value = '';
            if (!item && (!id.value || Object.hasOwn(providers,id.value))) id.el.value = type.value;
            reflect();
        };
        auth.el.onchange = reflect;
        reflect();
        const read = () => ({id:id.value,type:type.value,url:url.value,auth:auth.value});
        const lookup = button('models', async () => {
            const models = await rpc('models',{provider:read(),key:key.value});
            notify(models.length + ' · ' + models.slice(0,8).map(m => m.id).join(', '));
        });
        modal('provider',stack(id.label,type.label,url.label,auth.label,key.label,lookup),async () => {
            const draft = structuredClone(config);
            const value = read();
            if (item) draft.providers[config.providers.indexOf(item)] = value;
            else draft.providers.push(value);
            await save(draft,key.value ? {[value.id]:key.value} : {});
        });
    }

    function profile(item) {
        if (!config.providers.length) return provider();
        const b = item ?? {...template,provider:config.providers[0].id};
        const name = field('name',b.name);
        name.el.required = true;
        name.el.readOnly = !!item;
        const account = field('account',b.account);
        account.label.hidden = settings.auth !== 'microsoft';
        const provider = field('provider',b.provider,Object.fromEntries(config.providers.map(p => [p.id,p.id+' · '+providers[p.type].name])));
        const model = field('model',b.model);
        model.el.required = true;
        const list = node('datalist');
        list.id = 'available';
        model.el.setAttribute('list',list.id);
        const selection = field('choose','',{'':t('manual')});
        selection.label.hidden = true;
        const context = field('context',b.context);
        const tools = field('tools',b.tools);
        const images = field('images',b.images);
        const autonomous = field('autonomous',b.autonomous);
        const instructions = field('instructions',b.instructions);
        const style = field('base_profile',b.base_profile,presets);
        const memory = field('load_memory',b.load_memory);
        const enabled = field('enabled',b.enabled);
        const selected = () => config.providers.find(p=>p.id===provider.value);
        let available = [];
        function reflect() {
            autonomous.label.hidden = !tools.value;
            instructions.label.hidden = !tools.value || !autonomous.value;
        }
        tools.el.onchange = autonomous.el.onchange = reflect;
        selection.el.onchange = async () => {
            model.el.value = selection.value;
            const p = selected(), id = selection.value;
            let info = available.find(m=>m.id === id);
            if (info && p.type === 'ollama') {
                try { info = await rpc('models',{provider:p,model:id,inspect:true}); }
                catch (error) { fail(error); return; }
                if (selected() !== p || model.value !== id || !list.isConnected) return;
            }
            if (info) {
                context.el.value = info.context ?? 0;
                tools.el.checked = info.tools ?? tools.value;
                images.el.checked = info.images ?? false;
            }
            reflect();
            if (!selection.value) model.el.focus();
        };
        async function lookup() {
            const p = selected();
            const result = await rpc('models',{provider:p});
            if (selected() !== p || !list.isConnected) return;
            available = result;
            list.replaceChildren(...result.map(m=>new Option(m.id,m.id)));
            selection.el.replaceChildren(new Option(t('manual'),''),...result.map(m=>new Option(m.id,m.id)));
            selection.el.value = model.value;
            selection.label.hidden = !result.length;
            notify(t('models')+' · '+result.length);
        }
        provider.el.onchange = () => {
            selection.label.hidden = true;
            list.replaceChildren();
            model.el.value = '';
            context.el.value = 0;
            reflect();
            lookup().catch(fail);
        };
        const test = button('probe',async () => {
            if (!model.value) throw new Error('model');
            notify(t('checking'));
            await rpc('models',{provider:selected(),model:model.value,tools:tools.value});
            notify(t('connected'));
        });
        reflect();
        modal('profile',stack(name.label,account.label,provider.label,button('models',lookup),selection.label,model.label,list,
            tools.label,images.label,context.label,test,style.label,autonomous.label,instructions.label,memory.label,enabled.label),async () => {
            const draft = structuredClone(config);
            const bot = {...b,name:name.value,account:account.value,provider:provider.value,model:model.value,context:context.value,
                tools:tools.value,images:!images.label.hidden && images.value,base_profile:style.value,
                autonomous:tools.value && autonomous.value,instructions:instructions.value,load_memory:memory.value,enabled:enabled.value};
            if (item) draft.profiles[config.profiles.indexOf(item)] = bot;
            else draft.profiles.push(bot);
            await save(draft);
        });
        lookup().catch(fail);
    }

    function preferences(server) {
        const choices = {ui_language:languages,minecraft_version:versions,auth:{offline:t('offlineMode'),microsoft:'Microsoft'},
            fair_play:['off','strict',...(settings.fair_play==='custom'?['custom']:[])]};
        const keys = server ? ['host','port','minecraft_version','auth'] :
            ['ui_language','chat_ingame','building_tools','fair_play','native_vision','render_bot_view','cartography_enabled',
                'cartography_service_url','request_timeout_seconds','web_enabled','mindserver_port','auto_open_ui'];
        const fields = Object.fromEntries(keys.map(k => [k,field(k,settings[k],choices[k])]));
        const mapKey = field('mapKey','');
        mapKey.el.type = 'password';
        mapKey.el.placeholder = t('keepKey');
        mapKey.el.autocomplete = 'new-password';
        const accounts = config.profiles.map(b=>field('account',b.account));
        const content = stack(...Object.values(fields).map(f=>f.label));
        const read = () => Object.fromEntries(keys.map(k=>[k,fields[k].value]));
        if (server) {
            const details = stack(sub(t('device')),...accounts.map((a,i)=>stack(config.profiles[i].name,a.label)));
            fields.auth.el.onchange = () => details.hidden = fields.auth.value !== 'microsoft';
            fields.auth.el.onchange();
            content.append(details,button('connection',async()=>{
                const result = await rpc('ping',read());
                notify(t('connected')+' · '+result.version+' · '+result.ping+' ms');
            }));
        } else {
            fields.cartography_service_url.label.after(mapKey.label);
            fields.web_enabled.label.before(sub(t('restarting')));
            const reflect = () => {
                mapKey.label.hidden = !fields.cartography_enabled.value;
                fields.cartography_service_url.label.hidden = !fields.cartography_enabled.value;
                fields.auto_open_ui.label.hidden = !fields.web_enabled.value;
                fields.native_vision.label.hidden = fields.fair_play.value==='strict' || !config.profiles.some(b=>b.images);
                fields.render_bot_view.label.hidden = fields.fair_play.value==='strict';
            };
            for (const f of Object.values(fields)) f.el.onchange = reflect;
            reflect();
        }
        modal(server?'server':'settings',content,async()=>{
            const draft = structuredClone(config);
            Object.assign(draft.settings,read());
            if (server) accounts.forEach((a,i)=>draft.profiles[i].account=a.value);
            else draft.settings.allow_vision = draft.settings.native_vision;
            await save(draft, mapKey.value ? {'@map':mapKey.value} : {});
        });
    }

    function remove(collection,item) {
        if (!confirm(t('confirm'))) return;
        return save({...config,[collection]:config[collection].filter(value=>value!==item)});
    }
    function directory() {
        const cards = node('div','cards');
        for (const p of config.providers) {
            const used = config.profiles.filter(b=>b.provider===p.id);
            const controls = row(button('edit',()=>provider(p)));
            if (!used.length) controls.append(button('remove',()=>remove('providers',p),'danger'));
            cards.append(panel(node('h2','',p.id),sub(providers[p.type].name+' · '+p.url),
                ...used.map(b=>node('p','',b.name+' / '+b.model)),controls));
        }
        return cards;
    }
    return {profile,provider,preferences,directory,remove};
}
