import { commandRegex, argRegex } from './syntax.js';
export { containsCommand } from './syntax.js';
import { getBlockId, getItemId, normalizeMinecraftName } from "../../utils/mcdata.js";
import { actionsList } from './actions.js';
import { queryList } from './queries.js';
import { topographyList } from './topography.js';
import settings from '../settings.js';
import { terrainUnavailableMessage } from '../topography/service.js';
import { cameraIsFair } from '../fairplay/vision_rule.js';

const mandatory = new Set(['stop', 'stats', 'inventory', 'goal']);
const codeTools = new Set(['newAction', 'executeCode', 'generateAugment']);
export function enabled(agent, name) {
    name = name.replace(/^!/, '');
    if (mandatory.has(name)) return true;
    if (codeTools.has(name) && !settings.allow_insecure_coding) return false;
    const blocked = agent?.blocked_actions ?? settings.blocked_actions ?? [];
    return !blocked.some(value => {
        const id = value.replace(/^!/, '');
        return id === name || (id === 'goToCoordinates' && ['observeFrom', 'walkToCoordinates'].includes(name));
    });
}

const commandList = queryList.concat({
    name: '!help', description: 'Lists all available commands and their descriptions.',
    perform: async agent => getCommandDocs(agent)
}, topographyList, actionsList);
const commandMap = Object.create(null);
for (let command of commandList) {
    if (commandMap[command.name]) throw new Error('Duplicate command ' + command.name);
    commandMap[command.name] = command;
}

// Expose canonical definitions to native tool calling without a second registry of actions.
export function getCommands() {
    return Object.values(commandMap);
}

const TOPOGRAPHY_COMMANDS = new Set(topographyList.map(command => command.name));

function topographyDisabled(agent) {
    const profile = agent?.prompter?.profile;
    const enabled = profile?.cartography_enabled ?? settings.cartography_enabled ?? false;
    return enabled === false;
}

// The camera's commands, hidden while fair play limits sight (fairplay/vision_rule.js).
const CAMERA_COMMANDS = new Set(['!lookAtPlayer', '!lookAtPosition']);

/**
 * True when a command is hidden for this agent: the map commands while `cartography_enabled` is off, and the
 * camera's while fair play limits sight (its pictures show dark places lit).
 */
export function isCommandHidden(agent, name) {
    const commandName = name.startsWith('!') ? name : `!${name}`;
    if (!enabled(agent, commandName)) return true;
    if (CAMERA_COMMANDS.has(commandName)) return !cameraIsFair(agent?.prompter?.profile, settings);
    return TOPOGRAPHY_COMMANDS.has(commandName) && topographyDisabled(agent);
}

/** Message to return instead of running a command right now (map commands outside the overworld), else null. */
export function commandUnavailableMessage(agent, name) {
    const commandName = name.startsWith('!') ? name : `!${name}`;
    if (isCommandHidden(agent, commandName))
        return `Command ${commandName} is disabled for this agent.`;
    if (TOPOGRAPHY_COMMANDS.has(commandName))
        return terrainUnavailableMessage(agent);
    return null;
}

export function getCommand(name) {
    return commandMap[name];
}

export function commandExists(commandName, agent) {
    if (!commandName.startsWith("!"))
        commandName = "!" + commandName;
    return commandMap[commandName] !== undefined && (!agent || !isCommandHidden(agent, commandName));
}

/**
 * Converts a string into a boolean.
 * @param {string} input
 * @returns {boolean | null} the boolean or `null` if it could not be parsed.
 * */
function parseBoolean(input) {
    switch(input.toLowerCase()) {
        case 'false': //These are interpreted as flase;
        case 'f':
        case '0':
        case 'off':
            return false;
        case 'true': //These are interpreted as true;
        case 't':
        case '1':
        case 'on':
            return true;
        default:
            return null;
    }
}

// Both inline commands and native calls resolve names against the active
// Minecraft registry and use the same interval semantics.
export function commandValue(key, param, value) {
    if (param.domain) {
        const [min,max,bounds = '[)'] = param.domain;
        if ((bounds[0] === '[' ? value < min : value <= min) ||
            (bounds[1] === ']' ? value > max : value >= max))
            throw new Error(`Param '${key}' is outside its allowed range ${bounds[0]}${min}, ${max}${bounds[1]}`);
    }
    if (['BlockName','ItemName','BlockOrItemName'].includes(param.type)) {
        value = normalizeMinecraftName(value);
        if (value.endsWith('plank') || value.endsWith('seed')) value += 's';
        const block = param.type !== 'ItemName' && getBlockId(value) != null;
        const item = param.type !== 'BlockName' && getItemId(value) != null;
        if (!item && !block) {
            const type = {BlockName:'block',ItemName:'item',BlockOrItemName:'block or item'}[param.type];
            throw new Error(`Invalid ${type} type: ${value}.`);
        }
    }
    return value;
}

/**
 * Returns an object containing the command, the command name, and the comand parameters.
 * If parsing unsuccessful, returns an error message as a string.
 * @param {string} message - A message from a player or language model containing a command.
 * @returns {string | Object}
 */
export function parseCommandMessage(message) {
    const commandMatch = message.match(commandRegex);
    if (!commandMatch) return `Command is incorrectly formatted`;

    const commandName = "!"+commandMatch[1];

    let args;
    if (commandMatch[2]) args = commandMatch[2].match(argRegex);
    else args = [];

    const command = getCommand(commandName);
    if(!command) return `${commandName} is not a command.`

    const params = commandParams(command);
    const paramNames = commandParamNames(command);
    
    if (args.length !== params.length)
        return `Command ${command.name} was given ${args.length} args, but requires ${params.length} args.`;

    
    for (let i = 0; i < args.length; i++) {
        const param = params[i];
        //Remove any extra characters
        let arg = args[i].trim();
        if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'"))) {
            arg = arg.substring(1, arg.length-1);
        }
        
        if (param.type === 'int' || param.type === 'float') {
            arg = arg === '' ? NaN : Number(arg);
            if (!Number.isFinite(arg) || (param.type === 'int' && !Number.isSafeInteger(arg))) arg = null;
        } else if (param.type === 'boolean') arg = parseBoolean(arg);
        if (arg === null) return `Error: Param '${paramNames[i]}' must be of type ${param.type}.`;
        try { args[i] = commandValue(paramNames[i],param,arg); }
        catch (error) { return error.message; }
    }
    
    return { commandName, args };
}

export function truncCommandMessage(message) {
    const commandMatch = message.match(commandRegex);
    if (commandMatch) {
        return message.substring(0, commandMatch.index + commandMatch[0].length);
    }
    return message;
}

export function isAction(name) {
    return actionsList.find(action => action.name === name) !== undefined;
}

/**
 * @param {Object} command
 * @returns {Object[]} The command's parameters.
 */
function commandParams(command) {
    if (!command.params)
        return [];
    return Object.values(command.params);
}

/**
 * @param {Object} command
 * @returns {string[]} The names of the command's parameters.
 */
function commandParamNames(command) {
    if (!command.params)
        return [];
    return Object.keys(command.params);
}

function numParams(command) {
    return commandParams(command).length;
}

export async function executeCommand(agent, message) {
    let parsed = parseCommandMessage(message);
    if (typeof parsed === 'string')
        return parsed; //The command was incorrectly formatted or an invalid input was given.
    else {
        const unavailable = commandUnavailableMessage(agent, parsed.commandName);
        if (unavailable)
            return unavailable;
        console.log('parsed command:', parsed);
        const command = getCommand(parsed.commandName);
        let numArgs = 0;
        if (parsed.args) {
            numArgs = parsed.args.length;
        }
        if (numArgs !== numParams(command))
            return `Command ${command.name} was given ${numArgs} args, but requires ${numParams(command)} args.`;
        else {
            const result = await command.perform(agent, ...parsed.args);
            return result;
        }
    }
}

export function getCommandDocs(agent) {
    const typeTranslations = {
        //This was added to keep the prompt the same as before type checks were implemented.
        //If the language model is giving invalid inputs changing this might help.
        'float':             'number',
        'int':               'number',
        'BlockName':         'string',
        'ItemName':          'string',
        'BlockOrItemName':   'string',
        'boolean':           'bool'
    }
    let docs = `\n*COMMAND DOCS\n You can use the following commands to perform actions and get information about the world. 
    Use the commands with the syntax: !commandName or !commandName("arg1", 1.2, ...) if the command takes arguments.\n
    Do not use codeblocks. Use double quotes for strings. Only use one command in each response, trailing commands and comments will be ignored.\n`;
    for (let command of commandList) {
        if (isCommandHidden(agent, command.name)) {
            continue;
        }

        docs += command.name + ': ' + command.description + '\n';
        if (command.params) {
            docs += 'Params:\n';
            for (let param in command.params) {
                docs += `${param}: (${typeTranslations[command.params[param].type]??command.params[param].type}) ${command.params[param].description}\n`;
            }
        }
    }
    return docs + '*\n';
}
