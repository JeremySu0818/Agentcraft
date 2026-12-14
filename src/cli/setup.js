import * as prompts from '@clack/prompts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { languages, versions, presets, validateField, normalize, newProfile } from '../config/workspace.js';
import { endpoint, providers, requestProvider, cartographyProvider, ollamaCapabilities } from '../config/providers.js';
import { translate, errorText } from '../mindcraft/public/i18n.js';
import { getServer } from '../mindcraft/mcserver.js';
import { prepareVision } from '../agent/vision/browser_viewer.js';
import { cameraIsFair } from '../agent/fairplay/vision_rule.js';

const cancel = Symbol('cancel');
const choices = (values, label) => values.map(value => ({value, label:label(value)}));
const check = fn => value => {
    try { fn(value); } catch { return false; }
    return true;
};

export async function dependencies(data, install = false) {
    const s = data.settings;
    if (!cameraIsFair({},s) || (!s.allow_vision && !s.native_vision && !s.render_bot_view)) return;
    if (install) {
        const cli = path.join(path.dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json'))),'cli.js');
        execFileSync(process.execPath, [cli,'install','chromium','--only-shell'], {stdio:'inherit'});
    }
    await prepareVision(s.minecraft_version, s.allow_vision || s.native_vision);
}

async function checkMap(settings,key) {
    const {url} = cartographyProvider(settings);
    const res = await fetch(endpoint(url) + '/health', {
        redirect:'error', signal:AbortSignal.timeout(5000),
        headers:key ? {Authorization:'Bearer ' + key} : {}
    });
    if (!res.ok) throw new Error('Cartography HTTP ' + res.status);
    if ((await res.json()).service !== 'cartography') throw new Error('mapUrl');
}

export async function diagnose(workspace, config, {offline = false, install = false, local = false} = {}) {
    const data = normalize(config);
    if (!data.profiles.length) throw new Error('missing');
    const s = data.settings;
    await dependencies(data,install);
    if (!offline && s.cartography_enabled) await checkMap(s,workspace.mapKey(s,local));
    if (!offline) {
        const server = await getServer(s.host,s.port,s.minecraft_version,s.ui_language);
        console.log('✓ Minecraft',server.host + ':' + server.port,server.version ?? s.minecraft_version);
    }
    for (const bot of data.profiles) {
        const p = data.providers.find(p => p.id === bot.provider);
        const key = workspace.key(p, local);
        if (p.auth && !key) throw new Error('key');
        if (!offline) {
            await requestProvider(p,key,bot.model,bot.tools);
            console.log('✓',bot.name,bot.model);
        }
    }
}

export async function unattended(workspace, values) {
    const data = workspace.load();
    const patch = JSON.parse(values.config ? fs.readFileSync(values.config === '-' ? 0 : values.config,'utf8') : process.env.AGENTCRAFT_CONFIG || '{}');
    if (!patch || Array.isArray(patch) || typeof patch !== 'object' ||
        Object.keys(patch).some(k => !['settings','version','profiles','providers','revision'].includes(k)) ||
        (patch.version !== undefined && patch.version !== 1)) throw new Error('config');
    if ((patch.settings !== undefined && (!patch.settings || typeof patch.settings !== 'object' || Array.isArray(patch.settings))) ||
        ['providers','profiles'].some(key=>patch[key] !== undefined && (!Array.isArray(patch[key]) || patch[key].some(v=>!v || typeof v !== 'object')))) throw new Error('config');
    if (Object.hasOwn(patch,'revision') && patch.revision !== data.revision) throw new Error('conflict');
    data.settings = {...data.settings,...patch.settings};
    if (values.language) data.settings.ui_language = values.language;
    for (const [field, id] of [['profiles','name'],['providers','id']]) {
        const seen = new Set();
        for (const item of patch[field] ?? []) {
            if (seen.has(item[id])) throw new Error('duplicate');
            seen.add(item[id]);
            const current = data[field].find(it => it[id] === item[id]);
            if (current) data[field][data[field].indexOf(current)] = {...current,...item};
            else data[field].push(item);
        }
    }
    await diagnose(workspace,data,{...values,local:true});
    return workspace.save(data,{}, {local:true});
}

export async function wizard(workspace) {
    const data = workspace.load();
    const s = data.settings;
    const t = key => translate(s.ui_language,key);
    const ask = async promise => {
        const value = await promise;
        if (prompts.isCancel(value)) throw cancel;
        return value;
    };
    const select = (key, options, initialValue) => ask(prompts.select({message:t(key),options,initialValue,maxItems:8}));
    const pick = (key, list, current) => select(key,choices(list,t),current);
    const yes = (key, initialValue = false) => ask(prompts.confirm({message:t(key),initialValue,active:t('yes'),inactive:t('no')}));
    const text = (key, initial = '', valid = v => !!v?.trim()) => ask(prompts.text({
        message:t(key),initialValue:String(initial),validate:v => valid(v ?? '') ? undefined : t('invalid')
    }));
    const number = async (key, initial) => Number(await text(key,initial,v => /^-?\d+$/.test(v) && check(n => validateField(key,n))(Number(v))));
    async function test(action) {
        for (;;) {
            const spinner = prompts.spinner();
            spinner.start(t('checking'));
            try { const result = await action(); spinner.stop(t('connected')); return result; }
            catch (error) {
                spinner.stop(t('error') + ' · ' + errorText(s.ui_language,error.message),1);
                const option = await pick('choose',['retry','edit','proceed']);
                if (option !== 'retry') return option;
            }
        }
    }
    try {
        prompts.intro('Agentcraft');
        s.ui_language = await select('language',choices(Object.keys(languages),k => languages[k]),s.ui_language);
        let server;
        do {
            s.host = await text('host',s.host,check(v => validateField('host',v)));
            s.port = await number('port',s.port);
            s.minecraft_version = await pick('minecraft_version',versions,s.minecraft_version);
            s.auth = await select('auth',[{value:'offline',label:t('offlineMode')},{value:'microsoft',label:'Microsoft'}],s.auth);
            server = await test(() => getServer(s.host,s.port,s.minecraft_version,s.ui_language));
        } while (server === 'edit');

        const name = data.profiles.length ? await select('profile',[...choices(data.profiles.map(b=>b.name),v=>v),{value:'',label:t('add')}]) : '';
        let bot = data.profiles.find(b => b.name === name);
        if (!bot) {
            bot = newProfile(s,data.providers[0]?.id);
            bot.name = await text('name','',v => /^[a-zA-Z0-9_]{3,16}$/.test(v) && !data.profiles.some(b => b.name.toLowerCase() === v.toLowerCase()));
            data.profiles.push(bot);
        }
        if (s.auth === 'microsoft') {
            prompts.log.info(t('device'));
            for (const b of data.profiles) if (b === bot || !b.account)
                b.account = await text(b.name + ' · ' + t('account'),b.account,v => /^[^\s@]+@[^\s@]+$/.test(v));
        }
        const secrets = Object.create(null);
        let again;
        do {
            const id = data.providers.length ? await select('provider',[...data.providers.map(p=>({value:p.id,label:p.id+' · '+p.url})),{value:'',label:t('addProvider')}],bot.provider) : '';
            const providerIndex = data.providers.findIndex(p=>p.id===id);
            let provider = providerIndex < 0 ? null : structuredClone(data.providers[providerIndex]);
            if (!provider) {
                const type = await select('provider',choices(Object.keys(providers),k => providers[k].name));
                const fresh = !data.providers.some(p => p.id.toLowerCase() === type);
                provider = {type,id:fresh ? type : await text('providerName','',v=>/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(v) && !data.providers.some(p=>p.id.toLowerCase() === v.toLowerCase())),url:providers[type].url,auth:!providers[type].optional};
            }
            bot.provider = provider.id;
            provider.url = endpoint(await text('url',provider.url,check(endpoint)));
            if (providers[provider.type].optional) provider.auth = await yes('useKey',provider.auth);
            delete secrets[provider.id];
            let key = workspace.key(provider,true);
            if (provider.auth && (!key || await yes('replaceKey'))) {
                key = await ask(prompts.password({message:t('key'),validate:v => v?.trim() ? undefined : t('invalid')}));
                secrets[provider.id] = key;
            }
            let models = [];
            try { models = await requestProvider(provider,key); }
            catch (error) { prompts.log.warn(t('models')+' · '+errorText(s.ui_language,error.message)); }
            const model = models.length ? await select('model',[...choices(models.map(m=>m.id),v=>v),{value:'',label:t('manual')}],models.some(m=>m.id===bot.model) ? bot.model : bot.model ? '' : models[0].id) : '';
            bot.model = model || await text('model',bot.model,v=>!!v.trim() && v === v.trim());
            let info = models.find(m => m.id === bot.model);
            if (provider.type === 'ollama') {
                try { info = await ollamaCapabilities(provider,key,bot.model); }
                catch (error) { prompts.log.warn(t('models')+' · '+errorText(s.ui_language,error.message)); }
            }
            bot.tools = await yes('tools',name ? bot.tools : info?.tools ?? true);
            bot.images = await yes('images',name ? bot.images : info?.images ?? false);
            bot.context = Number(await text('context',bot.context || info?.context || 0,v => /^\d+$/.test(v) && Number.isSafeInteger(+v) && (+v===0 || +v>=512)));
            again = await yes('probe',true) && await test(()=>requestProvider(provider,key,bot.model,bot.tools)) === 'edit';
            if (again) {
                delete secrets[provider.id];
                bot.provider = id;
            } else if (providerIndex < 0) data.providers.push(provider);
            else data.providers[providerIndex] = provider;
        } while (again);
        s.request_timeout_seconds = await number('request_timeout_seconds',s.request_timeout_seconds);
        bot.base_profile = await pick('base_profile',presets,bot.base_profile);
        bot.load_memory = await yes('load_memory',bot.load_memory);
        bot.autonomous = bot.tools && await yes('autonomous',bot.autonomous);
        if (bot.autonomous) bot.instructions = await text('instructions',bot.instructions,()=>true);
        bot.enabled = await yes('enabled',bot.enabled);
        s.chat_ingame = await yes('chat_ingame',s.chat_ingame);
        s.fair_play = await pick('fair_play',s.fair_play==='custom'?['off','strict','custom']:['off','strict'],s.fair_play);
        s.building_tools = await yes('building_tools',s.building_tools);
        s.cartography_enabled = await yes('cartography_enabled',s.cartography_enabled);
        if (s.cartography_enabled) {
            let outcome;
            do {
                s.cartography_service_url = endpoint(await text('mapUrl',s.cartography_service_url || 'http://127.0.0.1:8090',check(endpoint)));
                delete secrets['@map'];
                if (await yes('mapKey')) secrets['@map'] = await ask(prompts.password({message:t('key'),validate:v=>v?.trim()?undefined:t('invalid')}));
                outcome = await test(()=>checkMap(s,secrets['@map'] || workspace.mapKey(s,true)));
            } while (outcome === 'edit');
        }
        if (cameraIsFair({},s)) {
            if (data.profiles.some(b=>b.images)) {
                s.allow_vision = await yes('native_vision',s.allow_vision);
                s.native_vision = s.allow_vision;
            }
            s.render_bot_view = await yes('render_bot_view',s.render_bot_view);
        }
        s.web_enabled = await yes('web_enabled',s.web_enabled);
        s.mindserver_port = await number('mindserver_port',s.mindserver_port);
        if (s.web_enabled) s.auto_open_ui = await yes('auto_open_ui',s.auto_open_ui);
        normalize(data);
        prompts.note([s.host + ':' + s.port + ' · ' + s.minecraft_version + ' · ' + s.auth,
            ...data.profiles.map(b => b.name + ' → ' + b.provider + ' / ' + b.model),
            ...data.providers.map(p => p.id + ' · ' + p.url),
            ...['autonomous','load_memory','tools','images'].map(k=>t(k)+' · '+t(bot[k]?'yes':'no')),
            t('fair_play')+' · '+t(s.fair_play),t('web_enabled')+' · '+(s.web_enabled?s.mindserver_port:t('off'))
        ].join('\n'),t('review'));
        if (!await yes('save',true)) throw cancel;
        if (cameraIsFair({},s) && (s.allow_vision || s.native_vision || s.render_bot_view)) {
            prompts.log.step(t('vision'));
            try { await dependencies(data); }
            catch (error) {
                if (!error.message.includes('Executable') || !await yes('installBrowser',true)) throw error;
                await dependencies(data,true);
            }
        }
        workspace.save(data,secrets,{local:true});
        prompts.outro(t('ready'));
    } catch (error) {
        if (error !== cancel) {
            error.language = s.ui_language;
            throw error;
        }
        prompts.cancel(t('canceled'));
        process.exitCode = 130;
    }
}
