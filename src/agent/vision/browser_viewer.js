import settings from '../settings.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const mineflayerViewer = (...args) => require('prismarine-viewer/lib/mineflayer')(...args);

export function addBrowserViewer(bot, count_id) {
    if (settings.render_bot_view)
        mineflayerViewer(bot, { port: 3000+count_id, firstPerson: true, });
}