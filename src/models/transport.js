import {Agent} from 'undici';
import settings from '../agent/settings.js';

// Node fetch otherwise times out waiting for response headers at five
// minutes, even when the operator allowed more time for CPU inference.
const pool = new Agent();
const dispatcher = {
    dispatch(options,handler) {
        return pool.dispatch({...options,headersTimeout:0,bodyTimeout:0},handler);
    }
};

export function modelFetch(resource, options = {}) {
    const signal = options.signal ?? AbortSignal.timeout((settings.request_timeout_seconds ?? 120) * 1000);
    return fetch(resource,{...options,signal,dispatcher,redirect:'error'});
}
