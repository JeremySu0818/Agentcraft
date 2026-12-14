const fs = require('node:fs');
const path = require('node:path');
const lock = require('../package-lock.json');
const all = new Map();
const texts = new Map();
const root = path.resolve(__dirname,'..');
for (const [dir,meta] of Object.entries(lock.packages)) {
    if (!dir || meta.dev) continue;
    const pkg = dir.split('node_modules/').at(-1);
    const id = pkg + '@' + meta.version;
    if (all.has(id)) continue;
    const folder = path.join(root,dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(folder,'package.json')));
    if (manifest.version !== meta.version || !meta.license) throw new Error('Check license and version of '+id);
    const files = fs.readdirSync(folder).filter(f=>/^(licen[cs]e|notice|copying)(?:[.-]|$)/i.test(f) && fs.statSync(path.join(folder,f)).isFile());
    const location = manifest.repository?.url || manifest.repository || 'https://www.npmjs.com/package/' + pkg + '/v/' + meta.version;
    all.set(id, [meta.license,location].join('   '));
    for (const file of files.sort()) {
        const text=fs.readFileSync(path.join(folder,file),'utf8').trim().replaceAll('\r\n','\n');
        if (!texts.has(text)) texts.set(text,[]);
        texts.get(text).push(id);
    }
}
const output = [
    'Agentcraft bundled npm dependencies',
    'Package, declared license and project URL. License and notice files follow when supplied.',
    ...[...all.keys()].sort().map(id=>id+'   '+all.get(id)),
    ...[...texts].map(([text,ids])=>'\n--- '+ids.join(', ')+' ---\n\n'+text)
];
fs.writeFileSync(path.join(root,'NOTICES.txt'),output.join('\n')+'\n');
