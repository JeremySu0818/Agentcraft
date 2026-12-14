import { Andy } from './andy.js';
import { AzureGPT } from './azure.js';
import { Cerebras } from './cerebras.js';
import { Claude } from './claude.js';
import { DeepSeek } from './deepseek.js';
import { Gemini } from './gemini.js';
import { GPT } from './gpt.js';
import { Grok } from './grok.js';
import { GroqCloudAPI } from './groq.js';
import { HuggingFace } from './huggingface.js';
import { Hyperbolic } from './hyperbolic.js';
import { LMStudio } from './lmstudio.js';
import { Mercury } from './mercury.js';
import { Mistral } from './mistral.js';
import { Novita } from './novita.js';
import { Ollama } from './ollama.js';
import { OllamaCloud } from './ollama_cloud.js';
import { OpenRouter } from './openrouter.js';
import { Qwen } from './qwen.js';
import { Replay } from './replay.js';
import { ReplicateAPI } from './replicate.js';
import { VLLM } from './vllm.js';

const adapters = [
    Andy, AzureGPT, Cerebras, Claude, DeepSeek, Gemini, GPT, Grok, GroqCloudAPI, HuggingFace, Hyperbolic, LMStudio, Mercury, Mistral, Novita, Ollama, OllamaCloud, OpenRouter, Qwen, Replay, ReplicateAPI, VLLM
];
const apiMap = Object.freeze(Object.assign(Object.create(null), Object.fromEntries(adapters.map(type => [type.prefix, type]))));

const apiAliases = {
    local: 'ollama',
    ollamacloud: 'ollama_cloud',
    'ollama-cloud': 'ollama_cloud',
};

export function selectAPI(profile) {
    if (typeof profile === 'string' || profile instanceof String) {
        profile = {model: profile};
    }
    profile = {...profile};
    if (profile.api) profile.api = apiAliases[profile.api] || profile.api;
    const modelPrefix = profile.model?.split('/')[0];
    const prefixAPI = apiAliases[modelPrefix] || modelPrefix;
    if (!profile.api) {
        // Match a whole provider name, so ollama_cloud cannot resolve to ollama.
        const api = apiMap[prefixAPI] ? prefixAPI : null;
        if (api) {
            profile.api = api;
        }
        else {
            // check for some common models that do not require prefixes
            if (profile.model?.includes('gpt') || profile.model?.includes('o1')|| profile.model?.includes('o3'))
                profile.api = 'openai';
            else if (profile.model?.includes('claude'))
                profile.api = 'anthropic';
            else if (profile.model?.includes('gemini'))
                profile.api = "google";
            else if (profile.model?.includes('grok'))
                profile.api = 'xai';
            else if (profile.model?.includes('mistral'))
                profile.api = 'mistral';
            else if (profile.model?.includes('deepseek'))
                profile.api = 'deepseek';
            else if (profile.model?.includes('qwen'))
                profile.api = 'qwen';
        }
        if (!profile.api) {
            throw new Error(`Unknown model: ${profile.model}`);
        }
    }
    if (!apiMap[profile.api]) {
        throw new Error(`Unknown api: ${profile.api}`);
    }
    let model_name = profile.model;
    if (!profile.explicit && prefixAPI === profile.api) {
        model_name = profile.model.slice(modelPrefix.length).replace(/^\//, '');
    }
    profile.model = model_name === "" ? null : model_name; // if model is empty, set to null
    return profile;
}

export function createModel(profile) {
    profile = {...profile};
    if (profile.api) profile.api = apiAliases[profile.api] || profile.api;
    if (!profile.explicit && apiMap[profile.model]) {
        // if the model value is an api (instead of a specific model name)
        // then set model to null so it uses the default model for that api
        profile.model = null;
    }
    if (!apiMap[profile.api]) {
        throw new Error('Unknown api:', profile.api);
    }
    const model = new apiMap[profile.api](profile.model, profile.url, profile.params);
    // Capabilities describe this particular configured model, not the adapter.
    if (profile.capabilities) model.capabilities = profile.capabilities;
    if (profile.context_window != null) model.context_window = profile.context_window;
    if (profile.max_context_tokens != null) model.max_context_tokens = profile.max_context_tokens;
    return model;
}
