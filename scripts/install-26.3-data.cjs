const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.dirname(require.resolve('minecraft-data/package.json'));
fs.cpSync(path.resolve('vendor/minecraft-data-26.3'), path.join(root, 'minecraft-data/data'), {recursive:true});
execFileSync(process.execPath, ['bin/generate_data.js'], {cwd:root, stdio:'inherit'});
