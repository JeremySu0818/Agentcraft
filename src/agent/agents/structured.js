export function parseObject(text) {
    if (typeof text !== 'string') return null;
    const clean = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try {
        const value = JSON.parse(clean);
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch { return null; }
}

export function chatText(text) {
    const parsed = parseObject(text);
    if (parsed) return typeof parsed.chat_response === 'string' ? parsed.chat_response : '';
    return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export const functionTool = (name, description, properties = {}, required = Object.keys(properties)) => ({
    type:'function', function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}},
});

function matches(schema, value) {
    switch (schema.type) {
        case 'integer': return Number.isSafeInteger(value);
        case 'number': return Number.isFinite(value);
        case 'array': return Array.isArray(value) && (!schema.items || value.every(v => matches(schema.items,v)));
        case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
        default: return typeof value === schema.type;
    }
}

export function validateArguments(definition,args) {
    const {properties, required = []} = definition.function.parameters;
    if (!matches({type:'object'},args)) throw new Error('Tool arguments must be an object');
    for (const key of required) {
        if (!Object.hasOwn(args,key) || args[key] === undefined) throw new Error(`Missing argument '${key}'`);
    }
    for (const [key,value] of Object.entries(args)) {
        if (!Object.hasOwn(properties,key)) throw new Error(`Unknown argument: ${key}`);
        const prop = properties[key];
        if (value === undefined && !required.includes(key)) continue;
        if (!matches(prop,value)) throw new Error(`Argument '${key}' must be ${prop.type}`);
    }
}
