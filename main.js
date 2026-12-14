#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Workspace, validateSettings } from './src/config/workspace.js';
import { parseBooleanEnv, parseIntegerEnv, parseJsonEnv, parseJsonObjectEnv } from './src/utils/env.js';
import { translate, errorText } from './src/mindcraft/public/i18n.js';
import { diagnose, unattended, wizard } from './src/cli/setup.js';
import { Supervisor } from './src/mindcraft/mindcraft.js';
import manifest from './package.json' with {type:'json'};

const string = {type:'string'}, bool = {type:'boolean'};
let locale = 'en';
const t = key => translate(locale,key);
async function run() {
    const {values:v, positionals} = parseArgs({allowPositionals:true,options:{
        help:{...bool,short:'h'},version:{...bool,short:'v'},home:string,language:string,
        config:string,'non-interactive':bool,offline:bool,'install-browser':bool,
        profiles:{...string,multiple:true},task_path:string,task_id:string
    }});
    if (v.version) return console.log(manifest.version);
    if (v.home) process.env.AGENTCRAFT_HOME = resolve(v.home);
    const workspace = new Workspace();
    const config = workspace.load();
    locale = config.settings.ui_language;
    if (v.help) return console.log('Agentcraft '+manifest.version+' · '+t('help')+'\n'+
        'agentcraft setup [--non-interactive --config FILE|-] [--offline] [--install-browser]\n'+
        'agentcraft start [--home DIR] [--profiles FILE ...] [--task_path FILE --task_id ID]\n'+
        'agentcraft doctor [--offline] [--install-browser]\nagentcraft language en|zh-TW|zh-CN|ja');
    const command = v.profiles && positionals[0] !== 'start' ? 'start' : positionals.shift() || 'start';
    const options = {...v, install:v['install-browser']};
    if (command === 'setup') {
        if (v.config || v['non-interactive'] || process.env.AGENTCRAFT_CONFIG) {
            const saved = await unattended(workspace,options);
            console.log(translate(saved.settings.ui_language,'ready'));
            return;
        }
        if (!process.stdin.isTTY) throw new Error('agentcraft setup --non-interactive --config FILE');
        return wizard(workspace);
    }
    if (command === 'language') {
        const language = positionals.shift();
        if (!language) return console.log(locale);
        config.settings.ui_language = language;
        workspace.save(config);
        return console.log(translate(language,'saved'));
    }
    if (command === 'doctor') {
        await diagnose(workspace,config,options);
        return console.log('✓ Agentcraft', manifest.version, workspace.root);
    }
    if (command !== 'start' || (!v.profiles && positionals.length)) throw new Error('agentcraft --help');
    const profiles = v.profiles ? [...v.profiles,...positionals] : process.env.PROFILES && parseJsonEnv(process.env.PROFILES,'PROFILES');
    const supervisor = profiles ? new Supervisor() : new Supervisor(workspace, config);
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => void supervisor.shutdown());
    try {
        if (profiles) {
            const settings = {...config.settings,profiles};
            for (const [key,env,parse] of [
                ['port','MINECRAFT_PORT',parseIntegerEnv],['mindserver_port','MINDSERVER_PORT',parseIntegerEnv],
                ['allow_insecure_coding','INSECURE_CODING',parseBooleanEnv],['blocked_actions','BLOCKED_ACTIONS',parseJsonEnv],
                ['max_messages','MAX_MESSAGES',parseIntegerEnv],['num_examples','NUM_EXAMPLES',parseIntegerEnv],
                ['log_all_prompts','LOG_ALL',parseBooleanEnv]
            ]) if (process.env[env] !== undefined) settings[key] = parse(process.env[env],env);
            if (v.task_path) {
                const task = JSON.parse(readFileSync(v.task_path,'utf8'))[v.task_id];
                if (!task) throw new Error('task_id');
                settings.task = {...task,task_id:v.task_id};
            }
            if (process.env.SETTINGS_JSON) Object.assign(settings,parseJsonObjectEnv(process.env.SETTINGS_JSON,'SETTINGS_JSON'));
            validateSettings(settings);
            const files = settings.profiles.map(file => JSON.parse(readFileSync(file,'utf8')));
            const {andyKeyWarning} = await import('./src/models/andy.js');
            const warning = andyKeyWarning(files);
            if (warning) console.warn(warning);
            await supervisor.listen(settings.mindserver_port,settings.auto_open_ui);
            for (const profile of files) {
                const result = await supervisor.createAgent({...settings, profile});
                if (!result.success) throw new Error(result.error);
            }
        } else {
            if (!config.revision) throw new Error('missing');
            if (process.env.SETTINGS_JSON || v.task_path) throw new Error('Use --profiles or agentcraft setup --config');
            await supervisor.listen(config.settings.mindserver_port,config.settings.auto_open_ui);
        }
    } catch (error) {
        if (supervisor.io) await supervisor.shutdown();
        throw error;
    }
}
run().catch(error => {
    locale = error.language || locale;
    console.error(t('error') + ' · ' + errorText(locale,error.message));
    process.exitCode = 1;
});
