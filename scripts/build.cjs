const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
process.chdir(path.resolve(__dirname, '..'));
function run(file, args = [], cwd = process.cwd()) {
    execFileSync(process.execPath, [require.resolve(file), ...args], {cwd, stdio:'inherit'});
}
run('patch-package', ['--error-on-fail', '--error-on-warn']);
require('./install-26.3-data.cjs');
const viewer = path.dirname(require.resolve('prismarine-viewer/package.json'));
fs.cpSync('vendor/prismarine-viewer-26.3', viewer, {recursive:true});
run('webpack-cli/bin/cli.js', ['--config', 'webpack.config.js'], viewer);

// npm ignores overrides in dependencies of an installed package. Record the
// resolved ranges in the bundled manifests too, so an install cannot pull in
// a second, unpatched Mineflayer or a vulnerable transitive dependency.
const {packages} = require('../package-lock.json');
const {overrides,dependencies} = require('../package.json');
for (const [dir,meta] of Object.entries(packages)) {
    if (!dir || meta.dev) continue;
    const name = dir.split('node_modules/').at(-1);
    const changes = {};
    for (const dep of Object.keys(meta.dependencies ?? {})) {
        const rule = overrides[name]?.[dep] ?? overrides[dep];
        if (typeof rule !== 'string') continue;
        const version = rule.startsWith('$') ? dependencies[rule.slice(1)] : rule;
        const locked = packages[dir + '/node_modules/' + dep] ?? packages['node_modules/' + dep];
        if (locked.version !== version) throw new Error(name + ' override mismatch for ' + dep);
        changes[dep] = version;
    }
    if (!Object.keys(changes).length) continue;
    const file = path.join(dir,'package.json');
    const pkg = JSON.parse(fs.readFileSync(file));
    Object.assign(pkg.dependencies,changes);
    fs.writeFileSync(file, JSON.stringify(pkg,null,2)+'\n');
}
require('./notices.cjs');
