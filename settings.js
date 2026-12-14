import spec from './src/mindcraft/public/settings_spec.json' with {type:'json'};

export function defaults() {
    return structuredClone(Object.fromEntries(Object.entries(spec)
        .filter(([, entry]) => Object.hasOwn(entry, 'default'))
        .map(([key, entry]) => [key, entry.default])));
}

export default defaults();
