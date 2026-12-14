import { createHash } from 'node:crypto';

export const providers = {
    compatible: {name:'OpenAI-compatible', url:'', optional:true},
    ollama: {name:'Ollama', url:'http://127.0.0.1:11434', optional:true, api:'ollama'},
    lmstudio: {name:'LM Studio', url:'http://127.0.0.1:1234/v1', optional:true},
    openai: {name:'OpenAI', url:'https://api.openai.com/v1', key:'OPENAI_API_KEY'},
    anthropic: {name:'Anthropic', url:'https://api.anthropic.com', key:'ANTHROPIC_API_KEY', api:'anthropic'},
    google: {name:'Google Gemini', url:'https://generativelanguage.googleapis.com/v1beta/openai', key:'GEMINI_API_KEY'},
    openrouter: {name:'OpenRouter', url:'https://openrouter.ai/api/v1', key:'OPENROUTER_API_KEY'},
    groq: {name:'Groq', url:'https://api.groq.com/openai/v1', key:'GROQ_API_KEY'},
    deepseek: {name:'DeepSeek', url:'https://api.deepseek.com/v1', key:'DEEPSEEK_API_KEY'},
    mistral: {name:'Mistral', url:'https://api.mistral.ai/v1', key:'MISTRAL_API_KEY'},
    xai: {name:'xAI', url:'https://api.x.ai/v1', key:'XAI_API_KEY'}
};

export function endpoint(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error('url'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw new Error('url');
    return url.href.replace(/\/+$/, '');
}

// A saved secret is valid only for the provider instance and URL for which it was entered.
export function credentialId(provider) {
    return createHash('sha256').update(JSON.stringify([provider.id, provider.type, endpoint(provider.url)])).digest('hex');
}
export function credential(provider, secrets, local = false) {
    if (!provider.auth) return '';
    const preset = providers[provider.type];
    const saved = secrets[credentialId(provider)];
    if (typeof saved === 'string') return saved;
    const envName = provider.type === 'cartography' ? 'CARTOGRAPHY_TOKEN' : 'AGENTCRAFT_KEY_' + provider.id.toUpperCase();
    // Only local setup can bind an environment variable to a custom URL.
    if ((local || saved?.environment) && process.env[envName]) return process.env[envName];
    return preset?.key && endpoint(provider.url) === preset.url && process.env[preset.key] || '';
}

export function cartographyProvider(settings) {
    return {id:'@map',type:'cartography',url:settings.cartography_service_url || 'http://127.0.0.1:8090',auth:true};
}

export async function requestProvider(provider, key, model, tools = false) {
    const anthropic = provider.type === 'anthropic';
    const ollama = provider.type === 'ollama';
    const base = ollama ? endpoint(provider.url).replace(/\/v1$/, '') : endpoint(provider.url) + (anthropic ? '/v1' : '');
    const headers = {'content-type':'application/json'};
    if (anthropic) headers['anthropic-version'] = '2023-06-01';
    if (key) headers[anthropic ? 'x-api-key' : 'authorization'] = anthropic ? key : 'Bearer ' + key;
    const body = model ? {model, messages:[{role:'user', content:'Reply OK.'}], max_tokens:128} : undefined;
    if (body && tools) {
        const schema = {type:'object', properties:{}};
        body.tools = [anthropic ? {name:'ping',input_schema:schema} :
            {type:'function',function:{name:'ping', description:'Check connectivity', parameters:schema}}];
    }
    if (ollama && body) {
        delete body.max_tokens;
        body.stream = false;
        body.options = {num_predict:128};
    }
    const route = ollama ? model ? '/api/chat' : '/api/tags' :
        model ? anthropic ? '/messages' : '/chat/completions' : '/models';
    const result = await fetch(base + route, {
        method: model ? 'POST' : 'GET', headers, body:JSON.stringify(body),
        redirect:'error', signal:AbortSignal.timeout(model ? 120000 : 15000)
    });
    if (!result.ok) throw new Error('HTTP ' + result.status);
    const response = await result.json();
    if (model) {
        if (!(ollama ? response.message : anthropic ? response.content?.length : response.choices?.[0]?.message)) throw new Error('model');
        return true;
    }
    if (ollama && Array.isArray(response.models)) return response.models.map(m => ({id:m.name}));
    if (!Array.isArray(response.data)) throw new Error('models');
    return response.data.filter(m => typeof m?.id === 'string' && m.id.trim()).map(m => ({
        id:m.id, context:m.context_length ?? m.context_window,
        tools:m.supported_parameters?.includes('tools'), images:m.architecture?.input_modalities?.includes('image')
    })).sort((a,b) => a.id.localeCompare(b.id));
}

// Ollama's advertised context_length is a ceiling. Setting num_ctx to that
// ceiling automatically can exhaust memory, so keep the runtime's allocation.
export async function ollamaCapabilities(provider,key,model) {
    if (provider.type !== 'ollama' || typeof model !== 'string' || !model) throw new Error('model');
    const response = await fetch(endpoint(provider.url).replace(/\/v1$/, '')+'/api/show',{
        method:'POST',headers:{'content-type':'application/json',...(key&&{authorization:'Bearer '+key})},
        redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify({model})
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const {capabilities} = await response.json();
    return {id:model,tools:capabilities?.includes('tools'),images:capabilities?.includes('vision')};
}
