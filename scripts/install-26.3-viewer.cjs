const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const root = path.dirname(require.resolve('prismarine-viewer/package.json'))
fs.cpSync(path.resolve('vendor/prismarine-viewer-26.3'), root, {recursive: true})
const localJar = path.join(require('node:os').homedir(), '.minecraft/versions/26.3/26.3.jar')
const env = {...process.env}
if (!env.PRISMARINE_VIEWER_CLIENT_JAR && fs.existsSync(localJar)) env.PRISMARINE_VIEWER_CLIENT_JAR = localJar
execFileSync(process.execPath, [path.join(root, 'viewer/installAssets.js')], {stdio: 'inherit', env})
execFileSync(process.execPath, [require.resolve('webpack-cli/bin/cli.js'), '--config', path.join(root, 'webpack.config.js')], {cwd: root, stdio: 'inherit'})

// Asset generation precedes bundling. Update recorded bundle sizes afterwards.
const manifest = path.join(root, 'public/26.3-files.json')
const sizes = JSON.parse(fs.readFileSync(manifest, 'utf8'))
for (const file of ['index.js', 'worker.js']) sizes[file] = fs.statSync(path.join(root, 'public', file)).size
fs.writeFileSync(manifest, JSON.stringify(sizes))
