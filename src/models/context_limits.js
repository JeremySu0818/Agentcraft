import { defaultClaudeMaxTokens } from './claude_limits.js';

const DEFAULT_FALLBACK_CONTEXT_TOKENS = 128000;
const CONSERVATIVE_LOCAL_CONTEXT_TOKENS = 32768;
const MIN_CONTEXT_TOKENS = 1024;
const DEFAULT_IMAGE_TOKENS = 1200;

/**
 * Estimate token count for a string or JSON-serializable value.
 * Distinguishes ASCII from CJK/non-ASCII text because non-ASCII scripts
 * have much higher token density per character than English prose.
 */
export function estimateTokens(value, calibration = 1) {
    if (value == null) return 0;
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (!text) return 0;
    let ascii = 0;
    let nonAscii = 0;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) <= 0x7f) ascii++;
        else nonAscii++;
    }
    const raw = (ascii / 3.4) + (nonAscii * 1.25);
    const scale = Number.isFinite(calibration) && calibration > 1 ? Math.min(2.5, calibration) : 1;
    return Math.ceil(raw * scale);
}

function estimateContentTokens(content, calibration = 1) {
    if (typeof content === 'string') return estimateTokens(content, calibration);
    if (Array.isArray(content)) {
        let total = 0;
        for (const part of content) {
            if (!part || typeof part !== 'object') continue;
            if (part.type === 'text' && typeof part.text === 'string') total += estimateTokens(part.text, calibration);
            else if (part.type === 'image_url' || part.inlineData || part.type === 'image') total += DEFAULT_IMAGE_TOKENS;
            else total += estimateTokens(part, calibration);
        }
        return total;
    }
    return estimateTokens(content, calibration);
}

/**
 * Estimate total input tokens for a tool-calling request.
 */
export function estimateRequestTokens({ systemPrompt = '', messages = [], tools = [], imageCount = 0, calibration = 1 } = {}) {
    let total = 128; // Request & role framing overhead
    if (systemPrompt) total += estimateTokens(systemPrompt, calibration) + 16;
    if (Array.isArray(tools) && tools.length) total += estimateTokens(tools, calibration) + 32;
    for (const msg of messages || []) {
        if (!msg) continue;
        total += 12 + estimateContentTokens(msg.content, calibration);
        if (Array.isArray(msg.tool_calls)) total += estimateTokens(msg.tool_calls, calibration);
        if (Array.isArray(msg.attachments)) {
            total += msg.attachments.filter(a => a?.type === 'image').length * DEFAULT_IMAGE_TOKENS;
        }
    }
    if (imageCount > 0) total += imageCount * DEFAULT_IMAGE_TOKENS;
    return total;
}

function positiveInt(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function parseSuffixContextWindow(name) {
    const match = String(name || '').toLowerCase().match(/(?:^|[-_/:])(\d+(?:\.\d+)?)(k|m)(?:[-_/:]|$)/);
    if (!match) return null;
    const qty = Number(match[1]);
    if (!Number.isFinite(qty) || qty <= 0) return null;
    if (match[2] === 'm') return Math.floor(qty * 1024 * 1024);
    if (qty >= 4) return Math.floor(qty * 1024);
    return null;
}

/**
 * Infer a default context window from provider prefix and model name when no
 * explicit configuration or probed metadata is available.
 */
export function inferDefaultContextWindow(model) {
    if (!model) return DEFAULT_FALLBACK_CONTEXT_TOKENS;
    const prefix = String(model.constructor?.prefix || '').toLowerCase();
    const rawName = String(model.model_name || '').toLowerCase();
    const name = rawName.split('/').pop();

    const suffixWindow = parseSuffixContextWindow(rawName);
    if (suffixWindow) return suffixWindow;

    if (prefix === 'anthropic' || name.startsWith('claude')) {
        if (/^claude-(?:2|instant)/.test(name)) return 100000;
        return 200000;
    }
    if (prefix === 'google' || name.startsWith('gemini')) {
        if (/^gemini-1\.0-pro|^gemini-pro$/.test(name)) return 32768;
        return 1048576;
    }
    if (name.includes('qwen')) {
        if (name.includes('qwen-long')) return 1000000;
        return 131072;
    }
    if (name.includes('deepseek')) return 128000;
    if (name.includes('grok')) return name.includes('grok-4') ? 256000 : 131072;
    if (name.includes('mistral') || name.includes('codestral') || name.includes('ministral')) {
        return /large|codestral|ministral|medium-25/.test(name) ? 128000 : 32768;
    }
    if (/^gpt-5/.test(name)) return 400000;
    if (/^gpt-4\.1/.test(name)) return 1047576;
    if (/^(?:gpt-4o|gpt-4-turbo|o1|o3|o4)/.test(name)) return 128000;
    if (/^gpt-4-32k/.test(name)) return 32768;
    if (/^gpt-4(?:-|$)/.test(name)) return 8192;
    if (/^gpt-3\.5/.test(name)) return 16385;
    if (name.includes('gpt-oss') || name.includes('llama-3.3') || name.includes('llama-3.1') || name.includes('llama-4')) {
        return 131072;
    }
    if (prefix === 'groq' || prefix === 'cerebras' || prefix === 'mercury') return 131072;
    if (prefix === 'andy' || prefix === 'ollama' || prefix === 'lmstudio' || prefix === 'vllm') {
        return CONSERVATIVE_LOCAL_CONTEXT_TOKENS;
    }
    return DEFAULT_FALLBACK_CONTEXT_TOKENS;
}

function explicitModelContextWindow(model, profile, settings) {
    return (
        positiveInt(model?.context_window) ??
        positiveInt(model?.max_context_tokens) ??
        positiveInt(model?.capabilities?.context_window) ??
        positiveInt(model?.capabilities?.max_context_tokens) ??
        positiveInt(model?.params?.num_ctx) ??
        positiveInt(model?.params?.max_model_len) ??
        positiveInt(profile?.context_window) ??
        positiveInt(profile?.max_context_tokens) ??
        positiveInt(settings?.context_window) ??
        positiveInt(settings?.max_context_tokens)
    );
}

function computeOutputReserve(model, contextWindow, profile, settings) {
    const explicitMax =
        positiveInt(model?.params?.max_tokens) ??
        positiveInt(model?.params?.max_completion_tokens) ??
        positiveInt(model?.params?.maxOutputTokens) ??
        positiveInt(profile?.max_tokens) ??
        positiveInt(settings?.max_tokens);
    let reserve = explicitMax;
    if (!reserve && String(model?.constructor?.prefix || '').toLowerCase() === 'anthropic') {
        reserve = defaultClaudeMaxTokens(model.model_name || 'claude-sonnet-4-6', model.params?.thinking?.budget_tokens);
    }
    if (!reserve) reserve = Math.min(8192, Math.max(512, Math.floor(contextWindow * 0.2)));
    return Math.min(reserve, Math.floor(contextWindow * 0.5));
}

/**
 * Resolve effective context capacity info for a model.
 */
export function getModelContextInfo(model, { profile = null, settings = null, runtimeLimitTokens = null } = {}) {
    const explicit = explicitModelContextWindow(model, profile, settings);
    const probed = positiveInt(model?._probedContextWindow);
    const learned = positiveInt(model?._learnedContextWindow);
    const runtimeLimit = positiveInt(runtimeLimitTokens);

    let contextWindow = explicit ?? probed ?? inferDefaultContextWindow(model);
    let source = explicit ? 'configured' : probed ? 'probed' : 'inferred';

    if (learned && learned < contextWindow) {
        contextWindow = learned;
        source = 'learned_error';
    }
    if (runtimeLimit && runtimeLimit < contextWindow) {
        contextWindow = runtimeLimit;
        source = 'runtime_limit';
    }
    contextWindow = Math.max(MIN_CONTEXT_TOKENS, contextWindow);

    const outputReserve = computeOutputReserve(model, contextWindow, profile, settings);
    const calibration = Number.isFinite(model?._tokenCalibration) && model._tokenCalibration > 1
        ? Math.min(2.5, model._tokenCalibration)
        : 1;

    return {
        contextWindow,
        outputReserve,
        maxInputTokens: Math.max(512, contextWindow - outputReserve),
        calibration,
        source
    };
}

/**
 * Detect whether a provider error indicates context length / prompt token overflow.
 */
export function isContextLengthError(error) {
    if (!error) return false;
    const code = String(error.code || error.error?.code || '').toLowerCase();
    if (code === 'context_length_exceeded' || code === 'model_context_length_exceeded') return true;
    const msg = String(error.message || error.serverMessage || '');
    return /context[ _-]?length|maximum context|max_model_len|prompt is too long|too many tokens|exceeds.*(?:context|token|input).*limit|input.*too long|exceeds the available context/i.test(msg);
}

/**
 * Extract a numeric context limit from a provider's context-overflow error message if present.
 */
export function parseContextLimitFromError(error) {
    const msg = String(error?.message || error?.serverMessage || '');
    const patterns = [
        /maximum context length is\s+(\d+)\s+tokens/i,
        /context length(?:\s+of)?\s+(\d+)\s+tokens/i,
        />\s*(\d+)\s+maximum/i,
        /limit(?:\s+is|\s+of|:)?\s+(\d+)\s+tokens/i,
        /available context size\s*\(?(\d+)\)?/i,
        /max_model_len[=:\s]+(\d+)/i
    ];
    for (const re of patterns) {
        const m = msg.match(re);
        if (m) {
            const n = positiveInt(m[1]);
            if (n && n >= 512) return n;
        }
    }
    return null;
}

/**
 * Record a runtime context-overflow error on the model so future turns adapt immediately.
 */
export function recordContextLimitError(model, error, lastEstimatedInputTokens = null, outputReserve = 0) {
    const parsedLimit = parseContextLimitFromError(error);
    const current = getModelContextInfo(model).contextWindow;
    let nextLimit = parsedLimit;
    if (!nextLimit) {
        const failedTotal = positiveInt(lastEstimatedInputTokens)
            ? Math.floor(lastEstimatedInputTokens * 0.72) + Math.max(0, Math.floor(outputReserve || 0))
            : Math.floor(current * 0.65);
        nextLimit = Math.max(MIN_CONTEXT_TOKENS, Math.min(current - 256, failedTotal));
    } else {
        // Leave a small safety margin below the exact reported limit.
        nextLimit = Math.max(MIN_CONTEXT_TOKENS, Math.floor(nextLimit * 0.95));
    }
    if (model && (!model._learnedContextWindow || nextLimit < model._learnedContextWindow)) {
        model._learnedContextWindow = nextLimit;
    }
    return nextLimit;
}

/**
 * Calibrate token estimator upward (never below 1.0) when actual provider usage
 * reveals higher token density than the heuristic estimate.
 */
export function calibrateTokenEstimator(model, estimatedInputTokens, actualInputTokens) {
    if (!model || !Number.isFinite(estimatedInputTokens) || !Number.isFinite(actualInputTokens)) return;
    if (estimatedInputTokens <= 200 || actualInputTokens <= 0) return;
    const ratio = actualInputTokens / estimatedInputTokens;
    if (ratio > 1.08 && ratio <= 3.0) {
        const prev = Number.isFinite(model._tokenCalibration) ? model._tokenCalibration : 1;
        model._tokenCalibration = Math.min(2.5, Math.max(prev, Number((ratio * 1.03).toFixed(3))));
    }
}

function parseOllamaParametersNumCtx(parametersText) {
    const match = String(parametersText || '').match(/^\s*num_ctx\s+(\d+)/m);
    return match ? positiveInt(match[1]) : null;
}

function findModelEntry(data, modelName) {
    if (!Array.isArray(data)) return null;
    const target = String(modelName || '').trim();
    return data.find(e => e?.id === target) || (data.length === 1 ? data[0] : null);
}

/**
 * Best-effort cached probe of local/OpenAI-compatible model metadata for context capacity.
 * Never throws; returns null when unavailable or when explicit config already exists.
 */
export function probeModelContextWindow(model, { profile = null, settings = null, timeoutMs = 1500 } = {}) {
    if (!model || typeof fetch !== 'function') return Promise.resolve(null);
    if (explicitModelContextWindow(model, profile, settings)) return Promise.resolve(null);
    if (model._probedContextWindow !== undefined) return Promise.resolve(model._probedContextWindow);
    if (model._probePromise) return model._probePromise;

    const prefix = String(model.constructor?.prefix || '').toLowerCase();
    const baseUrl = model.url || model.openai?.baseURL || model.client?.baseURL || model.vllm?.baseURL;
    if (!baseUrl && prefix !== 'ollama') {
        model._probedContextWindow = null;
        return Promise.resolve(null);
    }

    model._probePromise = (async () => {
        const signal = AbortSignal.timeout(timeoutMs);
        try {
            if (prefix === 'ollama') {
                const url = new URL((baseUrl || 'http://127.0.0.1:11434').replace(/\/$/,'') + '/api/show');
                const res = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...(model.apiKey && {Authorization:'Bearer ' + model.apiKey}) },
                    redirect:'error',body: JSON.stringify({ model: model.model_name }),
                    signal
                });
                if (!res.ok) return null;
                const data = await res.json();
                const paramCtx = parseOllamaParametersNumCtx(data?.parameters);
                if (paramCtx) return paramCtx;
                const info = data?.model_info || {};
                for (const [k, v] of Object.entries(info)) {
                    if (k.endsWith('.context_length')) {
                        const n = positiveInt(v);
                        if (n) return n;
                    }
                }
                return null;
            }
            if (baseUrl) {
                const normalized = String(baseUrl).replace(/\/+$/, '');
                const modelsUrl = prefix === 'openai' || normalized.endsWith('/v1') ? `${normalized}/models` : `${normalized}/v1/models`;
                const headers = {};
                const key = model.openai?.apiKey || model.client?.apiKey || model.vllm?.apiKey || model.apiKey;
                if (key && key !== 'unused' && key !== 'lm-studio') headers.Authorization = `Bearer ${key}`;
                const res = await fetch(modelsUrl, { headers, signal, redirect:'error' });
                if (!res.ok) return null;
                const body = await res.json();
                const entry = findModelEntry(body?.data, model.model_name);
                if (!entry) return null;
                return (
                    positiveInt(entry.max_model_len) ??
                    positiveInt(entry.context_length) ??
                    positiveInt(entry.max_context_length) ??
                    positiveInt(entry.context_window) ??
                    positiveInt(entry.top_provider?.context_length) ??
                    positiveInt(entry.architecture?.context_length)
                );
            }
        } catch {
            return null;
        }
        return null;
    })().then(val => {
        model._probedContextWindow = positiveInt(val);
        return model._probedContextWindow;
    });

    return model._probePromise;
}
