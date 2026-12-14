import {parseDocument, DomUtils as dom} from 'htmlparser2';

const byClass = (root, name) => dom.getElementsByClassName(name,root);
const text = node => node ? dom.textContent(node).trim() : '';

export function articleText(html, wiki = false) {
    const doc = parseDocument(html);
    const ignored = new Set(['script','style','nav','footer','header','noscript']);
    for (const el of dom.findAll(el => ignored.has(el.name),doc.children)) dom.removeElement(el);
    if (wiki) {
        for (const table of byClass(doc,'navbox')) dom.removeElement(table);
        return byClass(doc,'mw-parser-output').map(text).join('\n');
    }
    const main = dom.findOne(el => el.name === 'main' || el.name === 'article',doc.children);
    return text(main) || text(dom.getElementsByTagName('body',doc)[0] ?? doc);
}

export function rssResults(xml) {
    const doc = parseDocument(xml,{xmlMode:true});
    return dom.getElementsByTagName('item',doc).map(item => {
        const field = name => text(dom.getElementsByTagName(name,item)[0]);
        return {title:field('title'),url:field('link'),snippet:field('description')};
    });
}

export function searchResults(html) {
    const results = [];
    for (const item of byClass(parseDocument(html),'result')) {
        const a = byClass(item,'result__a')[0];
        if (!a?.attribs.href) continue;
        let url;
        try {
            const target = new URL(a.attribs.href,'https://duckduckgo.com');
            url = target.searchParams.get('uddg') || target.href;
        } catch { continue; }
        results.push({title:text(a),url,snippet:text(byClass(item,'result__snippet')[0])});
    }
    return results;
}
