// Each game worker owns exactly one snapshot. Embedded runtimes can replace
// their binding before boot. A connected worker cannot mutate or rebind it.
let snapshot = {};
export { snapshot as default };
export function setSettings(values, {lock = false} = {}) {
    if (Object.isFrozen(snapshot)) throw new Error('Worker configuration is already bound');
    snapshot = structuredClone(values);
    if (lock) freeze(snapshot);
}
function freeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
    Object.freeze(value);
    for (const field of Object.values(value)) freeze(field);
}
