import {translate,errorText} from './i18n.js';
export const $ = selector => document.querySelector(selector);
export const t = key => translate(document.documentElement.lang,key);
export function node(tag,cls,...children) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    el.append(...children.filter(v => v != null));
    return el;
}
export const row = (...items) => node('div','row',...items);
export const stack = (...items) => node('section','stack',...items);
export const panel = (...items) => node('section','panel stack',...items);
export const title = key => node('h2','',t(key));
export const sub = text => node('div','sub',text);
export const tag = text => node('span','tag',text);
const paths = {
    chat:'M3 4h18v13H9l-6 4z M7 9h10 M7 13h6',
    mission:'M5 21V3h14l-3 5 3 5H5',
    observe:'M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3z M9 3v15 M15 6v15',
    logs:'M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4',
    providers:'M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
    add:'M12 4v16 M4 12h16', addProvider:'M12 4v16 M4 12h16',
    settings:'M3 6h4m4 0h10 M3 12h11m4 0h3 M3 18h4m4 0h10 M7 4h4v4H7z M14 10h4v4h-4z M7 16h4v4H7z',
    server:'M3 3h18v7H3z M3 14h18v7H3z M7 6v1 M7 17v1',
    bots:'M4 7h16v13H4z M12 3v4 M9 12v3 M15 12v3 M2 11v4 M22 11v4',
    edit:'M4 16L17 3l4 4L8 20H4z M14 6l4 4',
    start:'M6 4l14 8-14 8z',stop:'M5 5h14v14H5z',restart:'M3 11a9 9 0 1 1 2 7 M3 4v7h7',
    send:'M3 3l19 9-19 9 3-9z M6 12h15'
};
export function icon(key) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns,'svg');
    const path = document.createElementNS(ns,'path');
    for (const [attr,value] of Object.entries({viewBox:'0 0 24 24',stroke:'currentColor',fill:'none','stroke-width':'1.8','stroke-linejoin':'round','stroke-linecap':'round','aria-hidden':'true'})) svg.setAttribute(attr,value);
    path.setAttribute('d',paths[key]);
    svg.append(path);
    return svg;
}
let timeout;
export function notify(message,error = false) {
    const target = $('dialog[open] .feedback') || $('#notice');
    target.hidden = false;
    target.textContent = message;
    target.classList.toggle('error',error);
    if (target.id) {
        clearTimeout(timeout);
        timeout = setTimeout(() => target.hidden = true, error ? 8500 : 3200);
    }
}
export function fail(error) {
    notify(t('error')+' · '+errorText(document.documentElement.lang,error.message),true);
}
export function button(key,run,cls='') {
    const el = node('button',cls,paths[key] && Object.hasOwn(paths,key) ? icon(key) : null,t(key));
    el.type = 'button';
    el.onclick = async () => {
        el.disabled = true;
        try { await run(); } catch (error) { fail(error); }
        finally { el.disabled = false; }
    };
    return el;
}
export function pairs(fields) {
    const list = node('dl');
    for (const [key,value] of Object.entries(fields)) list.append(node('dt','',t(key)),node('dd','',String(value ?? '—')));
    return list;
}
export function field(key, value, options) {
    const el = node(options ? 'select' : 'input');
    el.name = key;
    if (options) {
        const list = Array.isArray(options) ? options.map(v=>[v,t(v)]) : Object.entries(options);
        for (const [v,label] of list) el.add(new Option(label,v));
    }
    if (typeof value === 'boolean') {
        el.type = 'checkbox';
        el.checked = value;
    } else {
        if (typeof value === 'number') el.type = 'number';
        el.value = value;
    }
    const label = node('label',el.type === 'checkbox'?'toggle':'',t(key),el);
    if (el.type === 'checkbox') label.prepend(el);
    return {el,label,get value(){return el.type === 'checkbox'?el.checked:el.type === 'number'?el.valueAsNumber:el.value.trim();}};
}
