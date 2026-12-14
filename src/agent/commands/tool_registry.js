// Native tool calls share develop's commands, validation rules and action manager.
import { commandValue, enabled, getCommands, isAction, isCommandHidden, commandUnavailableMessage } from './index.js';
import { validateArguments } from '../agents/structured.js';
import settings from '../settings.js';
import PlaceBlockAt from './tools/placeBlockAt.js';
import ExecuteCode from './tools/executeCode.js';
import GenerateAugment from './tools/generateAugment.js';
import SearchSkills from './tools/searchSkills.js';
import { getAugmentRegistry } from '../agents/code.js';
import { visionTools } from './tools/native_vision.js';
import { inspectBlock, inspectBlocks, inspectBuilding } from './tools/block_state.js';
import StatefulPlaceBlockAt from './tools/stateful_place_block.js';
import WalkToCoordinates from './tools/walk_to_coordinates.js';
import { visionSettings } from '../vision/vision_settings.js';

const extras = [new PlaceBlockAt(), new ExecuteCode(), new GenerateAugment(), new SearchSkills()];
const buildingExtras = [new StatefulPlaceBlockAt(), new WalkToCoordinates(), inspectBlock, inspectBlocks, inspectBuilding, ...extras.slice(1)];
const types = { int: 'integer', float: 'number', BlockName: 'string', ItemName: 'string', BlockOrItemName: 'string' };

function availableTools(agent) {
    const tools = new Map();
    const {nativeVision, buildingTools} = visionSettings(agent?.prompter?.profile, settings);
    const selectedExtras = buildingTools ? buildingExtras : extras;
    for (const command of getCommands()) {
        const name = command.name.slice(1);
        // Native observation replaces the legacy look tools only while its camera works.
        const nativeCamera = nativeVision && !agent?.vision_interpreter?.cameraError;
        if ((nativeCamera && ['lookAtPlayer','lookAtPosition'].includes(name)) || !enabled(agent, name) || isCommandHidden(agent, name)) continue;
        const properties = Object.fromEntries(Object.entries(command.params || {}).map(([key, param]) => [key, {
            type: types[param.type] || param.type, description: param.description,
        }]));
        const description = buildingTools && name === 'goToCoordinates'
            ? `${command.description} In cheat mode this may teleport; otherwise navigation may dig or place blocks. For a non-destructive walking test use walkToCoordinates.`
            : command.description;
        tools.set(name, {
            name, description, is_action: isAction(command.name),
            parameters: { type: 'object', properties, required: Object.keys(properties).filter(key => !command.params[key].optional), additionalProperties: false },
            command,
            execute: (...args) => (command.perform.structured || command.perform)(...args),
        });
    }
    for (const tool of [...selectedExtras, ...(nativeVision ? visionTools : []), ...getAugmentRegistry(agent).values()]) {
        if (!enabled(agent, tool.name) || tools.has(tool.name)) continue;
        if (!selectedExtras.includes(tool) && !visionTools.includes(tool) && !settings.allow_insecure_coding) continue;
        const properties = Object.fromEntries(tool.parameters.map(param => [param.name, {
            type: param.type, description: param.description, ...((nativeVision || buildingTools) ? (param.schema || {}) : {}),
        }]));
        tools.set(tool.name, {
            name: tool.name, description: tool.description, is_action: tool.is_action,
            parameters: { type: 'object', properties, required: tool.parameters.filter(p => p.is_required).map(p => p.name), additionalProperties: false },
            execute: (...args) => tool.execute(...args),
        });
    }
    return tools;
}

// A turn uses the same selection for prompting, grants, dispatch and action
// tracking. Rebuild on the next turn to pick up augments and camera changes.
export class ToolCatalog {
    constructor(agent, {extensions = [], hidden = new Set(), executeGame} = {}) {
        this.agent = agent;
        this.tools = new Map();
        this.executeGame = executeGame;
        for (const {definition, action, run} of extensions) {
            const {name} = definition.function;
            if (enabled(agent,name)) this.tools.set(name,{definition,is_action:action,run});
        }
        for (const [name,tool] of availableTools(agent)) {
            if (hidden.has(name) || this.tools.has(name)) continue;
            const {description,parameters} = tool;
            const definition = {type:'function',function:{name,description,parameters}};
            this.tools.set(name,{...tool,definition});
        }
        this.definitions = Array.from(this.tools.values(), tool => tool.definition);
    }

    isAction(name) {
        return !!this.tools.get(name.replace(/^!/,''))?.is_action;
    }

    async execute(name, args = {}) {
        const tool = this.tools.get(name.replace(/^!/,''));
        if (!tool) throw new Error(`Tool ${name} not found or disabled`);
        validateArguments(tool.definition,args);
        if (tool.run) return tool.run(args);
        if (this.executeGame) return this.executeGame(tool.name,args);
        const agent = this.agent;
        const values = Object.keys(tool.parameters.properties).map(key => {
            if (!Object.hasOwn(args,key) || args[key] === undefined) return undefined;
            const param = tool.command?.params?.[key];
            return param ? commandValue(key,param,args[key]) : args[key];
        });
        const unavailable = tool.command && commandUnavailableMessage(agent,tool.name);
        if (unavailable) return unavailable;
        if (tool.name === 'stop') agent.agentSystem?.cancelTask();
        if (tool.name === 'help') return 'Available native tools (use function calls; requestTools can grant available actions):\n' + JSON.stringify(this.definitions,null,2);
        return tool.execute(agent,...values);
    }
}

export function getToolDefinitions(agent) {
    return new ToolCatalog(agent).definitions;
}

export function getToolDocs(agent) {
    return JSON.stringify(getToolDefinitions(agent),null,2);
}

export function isToolAction(agent,name) {
    return new ToolCatalog(agent).isAction(name);
}

export async function executeTool(agent,name,args) {
    return new ToolCatalog(agent).execute(name,args);
}
