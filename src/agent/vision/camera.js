import { chromium } from 'playwright-core';
import { startViewer, browserOptions } from './browser_viewer.js';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { getVersion } from 'prismarine-viewer/viewer/lib/version.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const screenshotName = /^screenshot_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:_[0-9a-f-]{36})?\.jpg$/i;

export function resolveViewerVersion(serverVersion) {
    const viewerVersion = getVersion(serverVersion);
    return viewerVersion === serverVersion ? viewerVersion : null;
}

export function assertSupportedViewerVersion(serverVersion) {
    const viewerVersion = getVersion(serverVersion);
    if (viewerVersion !== serverVersion) {
        const error = new Error(`Native vision is unsupported for Minecraft ${serverVersion}; Prismarine Viewer has no matching block-state registry${viewerVersion ? ` (would fall back to ${viewerVersion})` : ''}.`);
        error.code = 'unsupported_version';
        error.serverVersion = serverVersion;
        error.viewerVersion = viewerVersion;
        throw error;
    }
    return viewerVersion;
}

export async function pruneScreenshots(directory, maxContextImages, currentFilename) {
    // A legacy vision request still needs to read its just-captured image when
    // no native images are retained in context.
    const limit = Math.max(1, Math.min(8, Number.isInteger(maxContextImages) ? maxContextImages : 4));
    const entries = await fs.readdir(directory, {withFileTypes:true});
    const names = entries.filter(entry => entry.isFile() && screenshotName.test(entry.name))
        .map(entry => entry.name).sort().reverse();
    const current = `${currentFilename}.jpg`;
    const keep = new Set(names.filter(name => name !== current).slice(0, limit - 1));
    keep.add(current);
    for (const name of names) {
        if (keep.has(name)) continue;
        try { await fs.unlink(path.join(directory, name)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
}

export async function cleanupScreenshots(directory, maxContextImages, currentFilename, nativeVision) {
    if (nativeVision) await pruneScreenshots(directory, maxContextImages, currentFilename);
}


export class Camera extends EventEmitter {
    constructor (bot, fp, options = {}) {
        super();
        this.bot = bot;
        this.fp = fp;
        this.viewDistance = options.viewDistance ?? 4;
        this.nativeVision = options.nativeVision === true;
        this.width = Math.max(128, Math.min(1600, this.nativeVision ? (options.width ?? 800) : 800));
        this.height = Math.max(128, Math.min(1024, this.nativeVision ? (options.height ?? 512) : 512));
        this.quality = Math.max(1, Math.min(100, this.nativeVision ? (options.quality ?? 85) : 100));
        this.maxContextImages = options.maxContextImages;
        this.viewerVersion = this.nativeVision ? assertSupportedViewerVersion(this.bot.version) : null;
        this.ownsViewer = !options.sharedViewer;
        this.ready = this._init();
        this.ready.then(() => this.emit('ready'), error => {
            this.initError = error;
            console.error('Camera initialization failed:', error.message);
            void this.close();
        });
    }

    async _init() {
        const url = await startViewer(this.bot, 0, this.viewDistance);
        this.browser = await chromium.launch(browserOptions());
        this.page = await this.browser.newPage({viewport:{width:this.width, height:this.height}});
        this.page.on('pageerror', error => console.error('Viewer:', error.message));
        await this.page.goto(url + '/?camera');
        await this.page.waitForFunction(() => typeof window.captureFrame === 'function');
        this.bot.once('end', () => void this.close());
    }

    async capture() {
        await this.ready;
        const {position, yaw, pitch, eyeHeight = 1.62} = this.bot.entity;
        const actualPosition = {x:position.x, y:position.y, z:position.z};
        const frame = await this.page.waitForFunction(
            pose => window.captureFrame(pose),
            {position:actualPosition, yaw, pitch, eyeHeight, quality:this.quality},
            {timeout:20000, polling:100}
        );
        const data = await frame.jsonValue();
        await frame.dispose();
        const buf = Buffer.from(data.split(',')[1], 'base64');
        this.lastPose = {actualPosition, cameraPosition:{...actualPosition, y:position.y + eyeHeight}, yaw, pitch, timestamp:Date.now()};
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `screenshot_${timestamp}${this.nativeVision ? `_${randomUUID()}` : ""}`;

        await fs.mkdir(this.fp, {recursive:true});
        await fs.writeFile(`${this.fp}/${filename}.jpg`, buf);
        try { await cleanupScreenshots(this.fp, this.maxContextImages, filename, this.nativeVision); }
        catch (error) { console.warn('Screenshot cleanup failed:', error.message); }
        console.log('saved', filename);
        return filename;
    }

    async close() {
        if (this.closed) return;
        this.closed = true;
        try { await this.ready; } catch { /* Release partially initialized clients too. */ }
        try { await this.browser?.close(); }
        finally { if (this.ownsViewer) this.bot.viewer?.close(); }
    }
}
