// Local Chromium network benchmark; never connects to production or changes application data.
import {createServer} from 'node:http';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {resolve, join, extname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {taskWorkspaceMarkup} from '../js/helpers/task-workspace-fixture.js';
import {localChromium} from './chromium.mjs';

const root = resolve(import.meta.dirname, '../..');
const output = process.argv[2];
const baseline = process.argv.includes('--baseline');
if (!output) throw new Error('Usage: node tests/performance/bandwidth-browser.mjs <output.json>');
mkdirSync(resolve(output, '..'), {recursive: true});
const bytes = readFileSync(join(root, 'resources/images/profile-frames/static/tech-armor.webp'));
const requests = [];
const http = [];
const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const record = {url: url.pathname, bodyBytes: 0};
    http.push(record);
    try {
        if (url.pathname === '/') {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(`<!doctype html><html><body>${taskWorkspaceMarkup({taskId: 7, secondTaskId: 8})}<script type="module" src="/tests/performance/bandwidth-scenario.js"></script></body></html>`);
        } else if (url.pathname.startsWith('/media/')) {
            const avatar = url.pathname.includes('/profile-images/');
            const cached = avatar && req.headers['if-none-match'] === '"fixture-session-content"';
            requests.push({url: url.pathname, status: cached ? 304 : 200, bytes: cached ? 0 : bytes.length});
            res.writeHead(cached ? 304 : 200, {'Content-Type': 'image/webp', 'Cache-Control': avatar ? 'private, no-cache, must-revalidate' : 'private, no-store', ETag: '"fixture-session-content"'});
            res.end(cached ? undefined : bytes);
        } else if (url.pathname.startsWith('/tasks/')) {
            await new Promise((done) => setTimeout(done, 100));
            res.setHeader('Content-Type', 'application/json');
            const id = Number(url.pathname.split('/')[2]);
            const comments = Array.from({length: 100}, (_, i) => ({id: i + 1, author: 'Fixture', avatar_url: '/media/profile-images/1', is_comment: true, note: `Comment ${i + 1}`, at: '09:00', readers: [], images: i < 10 ? [{id: i + 1, url: `/media/comments/${i + 1}`, name: 'original.webp'}] : []}));
            const body = JSON.stringify(url.pathname.endsWith('/read') ? {task_id: id, unread_comments: 0, unread_count: 0, receipts: {}} : {task_id: id, comments, updates: comments, activity: [], read_through_id: 100});
            record.bodyBytes = Buffer.byteLength(body);
            res.end(body);
        } else {
            const path = resolve(root, '.' + url.pathname);
            if (!path.startsWith(root + '/') && !path.startsWith(root + '\\')) throw new Error('path');
            res.setHeader('Content-Type', extname(path) === '.css' ? 'text/css' : 'text/javascript');
            res.end(baseline && url.pathname.startsWith('/resources/')
                ? execFileSync('git', ['show', `HEAD:${url.pathname.slice(1)}`], {cwd: root, maxBuffer: 4 * 1024 * 1024})
                : await readFile(path));
        }
    } catch { res.writeHead(404); res.end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let browser;
try {
    browser = await localChromium(origin + '/');
    const {evaluate, errors} = browser;
    for (let i = 0; i < 100 && !await evaluate('window.benchmarkReady === true'); i++) await wait(100);
    if (!await evaluate('window.benchmarkReady === true')) throw new Error('Scenario did not load: ' + errors.join(';'));
    const metrics = {};
    for (const phase of ['cold', 'warm', 'idle', 'reopen', 'rapid', 'revalidate']) {
        const start = requests.length;
        const startHttp = http.length;
        const dom = await evaluate(`window.runBenchmarkPhase(${JSON.stringify(phase)})`);
        await wait(250);
        const media = requests.slice(start);
        const api = http.slice(startHttp).filter((r) => r.url.startsWith('/tasks/'));
        metrics[phase] = {...dom, totalHTTPRequests: http.length - startHttp, apiRequests: api.length, apiBodyBytes: api.reduce((n, r) => n + r.bodyBytes, 0), mediaRequests: media.length, media200: media.filter((r) => r.status === 200).length, media304: media.filter((r) => r.status === 304).length, mediaBodyBytes: media.reduce((n, r) => n + r.bytes, 0), avatarRequests: media.filter((r) => r.url.includes('profile-images')).length, commentImageRequests: media.filter((r) => r.url.includes('/comments/')).length};
    }
    metrics.browser = await evaluate('navigator.userAgent');
    metrics.source = baseline ? execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim() : 'working-tree';
    metrics.javascriptErrors = errors;
    metrics.notes = 'Synthetic browser fixture (100 comments, 10 original protected images, one shared avatar); not production or Laravel throughput. Body bytes exclude headers. Media fixture uses an existing WebP without modifying it.';
    writeFileSync(resolve(output), JSON.stringify(metrics, null, 2) + '\n');
    console.log(JSON.stringify(metrics, null, 2));
} finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
}
