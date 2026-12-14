import { acquireLock } from './lock.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {isIP} from 'node:net';
import {cameraIsFair} from '../agent/fairplay/vision_rule.js';
import mc from 'minecraft-protocol';
import spec from '../mindcraft/public/settings_spec.json' with {type:'json'};
import { defaults } from '../../settings.js';
import { resolvePolicy } from '../agent/fairplay/policy.js';
import { providers, endpoint, credential, credentialId, cartographyProvider } from './providers.js';
import { home } from './paths.js';

export const languages = {'en':'English','zh-TW':'繁體中文','zh-CN':'简体中文','ja':'日本語'};
export const versions = ['auto', ...mc.supportedVersions.toReversed()];
export const presets = spec.base_profile.options;
export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = value => typeof value === 'string' && value.trim() === value && value.length > 0 && !/[\x00-\x1f]/.test(value);
function check(ok, field) {
    if (!ok) throw new Error(field);
}

export function validateField(key, value) {
    const rule = spec[key];
    check(Object.hasOwn(spec, key), key);
    if (value === null && rule.default === null) return;
    if (rule.type === 'number') {
        check(Number.isSafeInteger(value) && (rule.also?.includes(value) ||
            (value >= (rule.min ?? -Infinity) && value <= (rule.max ?? Infinity))), key);
    } else if (rule.type === 'array') check(Array.isArray(value) && value.every(validText), key);
    else if (rule.type === 'object') check(isRecord(value), key);
    else if (['brain_model','task_model','rp_model'].includes(key) && isRecord(value)) check(validText(value.model),key);
    else check(typeof value === rule.type, key);
    if (rule.options) check(rule.options.includes(value), key);
    if (key === 'host') check(validText(value) && (isIP(value) || (value.length <= 253 &&
        value.replace(/\.$/, '').split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))), key);
    if (key === 'minecraft_version') check(versions.includes(value), key);
    if (key === 'cartography_service_url' && value) endpoint(value);
    if (key === 'usage_budget') {
        for (const [unit,limit] of Object.entries(value))
            check(Object.hasOwn(rule.default,unit) && (limit === null || Number.isFinite(limit) && limit >= 0),key);
    }
    if (key === 'decisions' || key === 'model_selection') {
        for (const [name,option] of Object.entries(value)) {
            const sample = rule.default[name];
            if (sample !== undefined) check(Array.isArray(sample) ? Array.isArray(option) : typeof option === typeof sample,key);
        }
        for (const k of ['min_confidence','min_probability']) if (value[k] !== undefined)
            check(value[k] >= 0 && value[k] <= 1,key);
        if (value.timeout_ms != null) check(Number.isSafeInteger(value.timeout_ms) && value.timeout_ms > 0,key);
    }
}

export function validateSettings(settings) {
    for (const [key,value] of Object.entries(settings)) validateField(key,value);
    resolvePolicy(settings);
    return settings;
}

export function newProfile(settings, provider) {
    return {name:'', provider, model:'', tools:settings.use_function_calling, images:false, context:0, account:'',
        autonomous:settings.use_function_calling, base_profile:settings.base_profile, load_memory:settings.load_memory,
        instructions:'', enabled:true};
}

export function validateProvider(p) {
    check(isRecord(p) && /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(p.id) && validText(p.id), 'provider');
    check(Object.hasOwn(providers, p.type), 'provider');
    check(typeof p.auth === 'boolean' && (p.auth || providers[p.type].optional), 'auth');
    p.url = endpoint(p.url);
    if (p.type === 'anthropic' || p.type === 'ollama') p.url = p.url.replace(/\/v1$/, '');
    check(Object.keys(p).every(k => ['type','id','url','auth'].includes(k)), 'provider');
}

export function normalize(input) {
    check(isRecord(input) && input.version === 1 && isRecord(input.settings), 'version');
    check(Object.keys(input).every(k => ['version','revision','settings','providers','profiles'].includes(k)), 'config');
    const data = structuredClone(input);
    data.settings = validateSettings({...defaults(), ...data.settings});
    const s = data.settings;
    check(!s.cartography_token && !s.profile && !s.profiles.length, 'settings');
    check(Array.isArray(data.providers) && Array.isArray(data.profiles), 'config');
    const ids = new Set(), names = new Set();
    for (const p of data.providers) {
        validateProvider(p);
        check(!ids.has(p.id.toLowerCase()),'duplicate');
        ids.add(p.id.toLowerCase());
    }
    data.profiles = data.profiles.map(inputBot => {
        check(isRecord(inputBot),'profile');
        const bot = {...newProfile(s, ''), ...inputBot};
        if (!bot.tools && inputBot.autonomous === undefined) bot.autonomous = false;
        check(Object.keys(bot).every(k => Object.hasOwn(newProfile(s,''),k)), 'profile');
        check(validText(bot.name) && /^[a-zA-Z0-9_]{3,16}$/.test(bot.name), 'name');
        check(!names.has(bot.name.toLowerCase()), 'duplicate');
        names.add(bot.name.toLowerCase());
        const p = data.providers.find(p => p.id === bot.provider);
        check(p, 'provider');
        check(validText(bot.model), 'model');
        check(typeof bot.instructions === 'string' && typeof bot.account === 'string','profile');
        if (s.auth === 'microsoft') check(validText(bot.account) && /^[^\s@]+@[^\s@]+$/.test(bot.account), 'account');
        for (const k of ['autonomous','tools','images','enabled','load_memory']) check(typeof bot[k] === 'boolean', k);
        check(Number.isSafeInteger(bot.context) && (bot.context === 0 || bot.context >= 512), 'context');
        check(presets.includes(bot.base_profile), 'base_profile');
        check(bot.tools || (!bot.autonomous && !s.use_brain_agent), 'tools');
        return bot;
    });
    return data;
}

export function workerSettings(config, bot) {
    const p = config.providers.find(p => p.id === bot.provider);
    const s = config.settings;
    const model = {api:providers[p.type].api ?? 'openai', url:p.url, model:bot.model, explicit:true,
        ...(p.type === 'ollama' && bot.context && {params:{options:{num_ctx:bot.context}}}),
        capabilities:{tool_image_input:bot.images}, ...(bot.context && {context_window:bot.context})};
    const profile = {name:bot.name, model, embedding:false, autonomous_missions:bot.autonomous,
        mission_instructions:bot.instructions, use_function_calling:bot.tools};
    const camera = cameraIsFair(profile,s);
    return {...s, profile, render_bot_view:camera && s.render_bot_view, account:bot.account, load_memory:bot.load_memory, base_profile:bot.base_profile,
        use_function_calling:bot.tools, allow_vision:camera && (s.allow_vision || s.native_vision) && bot.images,
        native_vision:camera && s.native_vision && bot.images && bot.tools};
}

function read(file, missing) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
        if (error.code === 'ENOENT') return missing;
        throw new Error(path.basename(file), {cause:error});
    }
}

function atomic(file, data) {
    const tmp = file + '.' + randomUUID();
    try {
        fs.writeFileSync(tmp, JSON.stringify(data,null,2)+'\n', {mode:0o600, flag:'wx', flush:true});
        fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, {force:true}); }
}

export class Workspace {
    constructor(directory = home()) {
        this.root = directory;
        this.file = path.join(directory,'config.json');
        this.keys = path.join(directory,'credentials.json');
    }
    load() {
        return normalize(read(this.file, {version:1,revision:null,settings:{},providers:[],profiles:[]}));
    }
    key(provider, local = false) {
        validateProvider(provider);
        return credential(provider, read(this.keys, {}), local);
    }
    mapKey(settings, local = false) {
        return credential(cartographyProvider(settings), read(this.keys, {}), local);
    }
    save(input, replacements = {}, {local = false} = {}) {
        check(isRecord(replacements), 'key');
        const data = normalize(input);
        fs.mkdirSync(this.root, {recursive:true,mode:0o700});
        const release = acquireLock(this.file + '.lock','conflict');
        try {
            if (data.revision !== this.load().revision) throw new Error('conflict');
            const previous = read(this.keys, {});
            const keys = {};
            for (const p of [...data.providers,cartographyProvider(data.settings)]) {
                const id = credentialId(p);
                const value = Object.hasOwn(replacements,p.id) ? replacements[p.id] : previous[id];
                if (value && p.auth) {
                    check(validText(value) || (value === previous[id] && value.environment === true), 'key');
                    keys[id] = value;
                }
                if (local && !keys[id] && credential(p,keys,true)) keys[id] = {environment:true};
                if (p.auth && p.type !== 'cartography') check(credential(p, keys), 'key');
            }
            data.revision = randomUUID();
            // Publish endpoint-bound secrets before references. A crash cannot
            // pair an existing URL with a new endpoint's password.
            atomic(this.keys, {...previous, ...keys});
            atomic(this.file, data);
            atomic(this.keys, keys);
            return data;
        } finally {
            release();
        }
    }
}
