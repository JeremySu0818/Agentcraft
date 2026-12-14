import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright-core';
import settings from '../settings.js';
import { home } from '../../config/paths.js';

const require = createRequire(import.meta.url);
const run = promisify(execFile);
const cache = () => path.join(home(), 'cache', 'viewer-26.3-v1');
const clients = new WeakMap();

export function browserOptions() {
    const executablePath = process.env.AGENTCRAFT_CHROMIUM || [
        '/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        chromium.executablePath()
    ].find(existsSync);
    return {executablePath, args:['--enable-unsafe-swiftshader', '--disable-dev-shm-usage']};
}

function assetsReady() {
    try {
        const files = JSON.parse(readFileSync(path.join(cache(), '26.3-files.json')));
        return files['textures/26.3.png'] && files['blocksStates/26.3.json'] && Object.entries(files)
            .every(([file, size]) => ['index.html','index.js','worker.js'].includes(file) || statSync(path.join(cache(), file)).size === size);
    } catch { return false; }
}

export async function prepareVision(version, camera) {
    if (camera) {
        const browser = await chromium.launch(browserOptions());
        await browser.close();
    }
    if (version !== '26.3' || assetsReady()) return;
    const env = {...process.env, AGENTCRAFT_VIEWER_CACHE:cache()};
    const jar = path.join(os.homedir(), '.minecraft', 'versions', '26.3', '26.3.jar');
    if (!env.PRISMARINE_VIEWER_CLIENT_JAR && existsSync(jar)) env.PRISMARINE_VIEWER_CLIENT_JAR = jar;
    await run(process.execPath, [require.resolve('prismarine-viewer/viewer/installAssets.js')], {env});
    if (!assetsReady()) throw new Error('Incomplete viewer assets');
}

export function startViewer(bot, port = 0, viewDistance = 4) {
    if (!clients.has(bot)) clients.set(bot, (async () => {
        await prepareVision(bot.version, false);
        const serve = require('prismarine-viewer/lib/mineflayer');
        const server = serve(bot, {port, firstPerson:true, viewDistance, assets:cache()});
        await once(server, 'listening');
        bot.once('end', () => bot.viewer.close());
        return 'http://127.0.0.1:' + server.address().port;
    })());
    return clients.get(bot);
}

export function addBrowserViewer(bot, count) {
    if (settings.render_bot_view) return startViewer(bot, 3000 + count, 6);
}
