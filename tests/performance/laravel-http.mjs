// Concurrent authenticated HTTP requests against the real Laravel routes in an isolated SQLite fixture.
import {spawn, spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {localChromium} from './chromium.mjs';
const root = resolve(import.meta.dirname, '../..');
const output = resolve(process.argv[2] || 'docs/audits/bandwidth-laravel-http.json');
const browserOnly = process.argv.includes('--browser-only');
const reporterQa = process.argv.includes('--reporter');
const directory = mkdtempSync(join(tmpdir(), 'smartgoal-http-'));
for (const part of ['storage/framework/cache', 'storage/framework/views', 'storage/logs', 'sessions', 'views', 'media/public', 'media/private']) mkdirSync(join(directory, part), {recursive: true});
writeFileSync(join(directory, 'database.sqlite'), '');
const env = {...process.env, SMARTGOAL_PERF_DIRECTORY: directory, SMARTGOAL_PERF_REPORTER: reporterQa ? '1' : '', APP_ENV: 'testing'};
const setup = spawnSync('php', ['tests/performance/laravel-fixture.php', 'prepare'], {cwd: root, env, encoding: 'utf8', timeout: 60000, windowsHide: true});
if (setup.status !== 0 || !existsSync(join(directory, 'users.json'))) {
    await rm(directory, {recursive: true, force: true});
    throw new Error(setup.stdout + setup.stderr || 'Fixture preparation did not finish');
}
const users = JSON.parse(readFileSync(join(directory, 'users.json'), 'utf8'));
const probe = createServer();
await new Promise((done) => probe.listen(0, '127.0.0.1', done));
const port = probe.address().port;
await new Promise((done) => probe.close(done));
const origin = `http://127.0.0.1:${port}`;
const server = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', 'public', 'tests/performance/laravel-fixture.php'], {cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true});
let serverLog = '';
server.stderr.on('data', (chunk) => { serverLog = (serverLog + chunk).slice(-3000); });
console.log('Prepared isolated fixture; starting local HTTP server.');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const metrics = {environment: reporterQa ? 'Isolated SQLite + PHP development HTTP server; reporter browser QA only, one authenticated account.' : 'Isolated SQLite + PHP development HTTP server; 25 concurrent clients, server serializes requests; not shared-hosting capacity.', clients: users.length};
const clients = users.map((user) => {
    const cookies = new Map();
    return {user, cookieHeader: () => [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), async request(path, options = {}) {
        const start = performance.now();
        const response = await fetch(origin + path, {...options, headers: {Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), ...options.headers}, redirect: 'manual', signal: AbortSignal.timeout(60000)});
        const ttfbMs = performance.now() - start;
        for (const cookie of response.headers.getSetCookie()) { const part = cookie.split(';')[0]; const at = part.indexOf('='); cookies.set(part.slice(0, at), part.slice(at + 1)); }
        const body = Buffer.from(await response.arrayBuffer());
        return {status: response.status, bytes: body.length, ttfbMs: Number(ttfbMs.toFixed(2)), body: body.toString(), etag: response.headers.get('etag'), cacheControl: response.headers.get('cache-control')};
    }};
});
const summarize = (rows) => ({requests: rows.length, bodyBytes: rows.reduce((n, r) => n + r.bytes, 0), statuses: rows.reduce((out, r) => ({...out, [r.status]: (out[r.status] || 0) + 1}), {}), medianTtfbMs: [...rows].sort((a, b) => a.ttfbMs - b.ttfbMs)[Math.floor(rows.length / 2)].ttfbMs});
try {
    let ready = false;
    for (let i = 0; i < 20; i++) {
        try { const r = await fetch(origin + '/login', {signal: AbortSignal.timeout(1000)}); if (r.ok) { ready = true; break; } } catch {}
        await wait(100);
    }
    if (!ready) throw new Error('Local Laravel server unavailable: ' + serverLog);
    console.log(`Authenticating ${browserOnly ? 1 : clients.length} fixture accounts.`);
    await Promise.all((browserOnly ? clients.slice(3, 4) : clients).map(async (client) => {
        const login = await client.request('/login');
        const token = login.body.match(/name="_token" value="([^"]+)"/)?.[1];
        const result = await client.request('/login', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({_token: token, username: client.user.username, password: 'fixture-password'})});
        if (result.status !== 302) throw new Error(`Fixture login failed: ${result.status}`);
    }));
    if (!browserOnly) {
    const cold = await Promise.all(clients.map((c) => c.request(`/media/profile-images/${c.user.id}`)));
    metrics.coldProfiles = summarize(cold);
    if (cold.some((r) => r.status !== 200 || !r.etag)) throw new Error('Cold profile failure');
    const warm = await Promise.all(clients.map((c, i) => c.request(`/media/profile-images/${c.user.id}`, {headers: {'If-None-Match': cold[i].etag}})));
    metrics.warmProfiles = summarize(warm);
    if (warm.some((r) => r.status !== 304 || r.bytes)) throw new Error('Conditional profile failure');
    const cross = await clients[1].request(`/media/profile-images/${users[0].id}`, {headers: {'If-None-Match': cold[0].etag}});
    metrics.crossAccountValidatorStatus = cross.status;
    if (cross.status !== 200 || cross.etag === cold[0].etag) throw new Error('Cross-account validator reused');
    const rounds = [];
    for (let i = 0; i < 3; i++) {
        rounds.push(...await Promise.all(clients.map((c) => c.request(`/realtime/sync?after=0&task_id=${c.user.taskId}`, {headers: {Accept: 'application/json'}}))));
        if (i < 2) await wait(3000);
    }
    metrics.realtime = summarize(rounds);
    if (rounds.some((r) => r.status !== 200)) throw new Error('Realtime failure');
    metrics.cacheControl = cold[0].cacheControl;
    }
    if (process.argv.includes('--browser')) {
        const browser = await localChromium(origin + '/login');
        try {
            await browser.send('Network.enable');
            if (reporterQa) {
                await browser.send('Page.enable');
                await browser.send('Page.addScriptToEvaluateOnNewDocument', {source: readFileSync(join(root, 'tests/performance/tickets-reporter-scenario.js'), 'utf8')});
            }
            for (const pair of clients[3].cookieHeader().split('; ')) {
                const at = pair.indexOf('=');
                await browser.send('Network.setCookie', {name: pair.slice(0, at), value: pair.slice(at + 1), url: origin});
            }
            const pages = [];
            const paths = reporterQa ? [['/tickets', 1440], ['/tickets', 390]] : [['/my-tasks?view=board', 1440], ['/my-tasks?view=board', 390], [`/work-board/departments/${users[3].departmentId}`, 1440]];
            for (const [path, width] of paths) {
                await browser.send('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: width < 600});
                await browser.send('Page.navigate', {url: origin + path});
                await wait(4000);
                for (let i = 0; i < 30; i++) {
                    const ready = await browser.evaluate(reporterQa
                        ? `document.querySelector('[data-ticket-reporter]')?.dataset.ticketReporterReady === 'true' && !!window.bootstrap?.Modal`
                        : `document.querySelector('[data-settings-page]')?.dataset.accountReady === 'true' && (${!path.startsWith('/work-board/')} || !!document.querySelector('[data-profile-frame-overlay][src]'))`);
                    if (ready) break;
                    await wait(500);
                }
                const state = await browser.evaluate(`({path: location.pathname, title: document.title, readyState: document.readyState, settingsReady: document.querySelector('[data-settings-page]')?.dataset.accountReady, frameSamples: [...document.querySelectorAll('[data-profile-frame]')].slice(0,2).map(p => ({slug:p.dataset.profileFrame, asset:p.dataset.profileFrameAsset})), shell: !!document.querySelector('.topbar'), overflow: document.documentElement.scrollWidth > innerWidth, avatars: document.querySelectorAll('img[src*="/media/profile-images/"]').length, brokenAvatars: [...document.querySelectorAll('img[src*="/media/profile-images/"]')].filter(i => i.complete && i.naturalWidth === 0).length, frames: document.querySelectorAll('[data-profile-frame-overlay][src]').length, brokenFrames: [...document.querySelectorAll('[data-profile-frame-overlay][src]')].filter(i => i.complete && i.naturalWidth === 0).length})`);
                const screenshot = await browser.send('Page.captureScreenshot', {format: 'png'});
                const name = reporterQa ? `tickets-reporter-${width}` : path.startsWith('/my-tasks') ? `mytasks-${width}` : 'work-board';
                mkdirSync(resolve(output, '../screenshots'), {recursive: true});
                writeFileSync(resolve(output, `../screenshots/${name}.png`), Buffer.from(screenshot.data, 'base64'));
                pages.push({...state, width});
                if (!state.shell || state.path === '/login' || state.brokenAvatars || state.brokenFrames || state.overflow || (path.startsWith('/work-board/') && !state.frames)) throw new Error('Browser QA failed: ' + JSON.stringify(state));
                if (reporterQa) {
                    const regression = await browser.evaluate('window.ticketReporterRegression()');
                    pages.at(-1).reporterRegression = regression;
                }
                if (path.startsWith('/work-board/')) {
                    await browser.evaluate(`document.querySelector('[data-profile-frame-asset*="-motion"]')?.scrollIntoView({block:'center'})`);
                    for (let i = 0; i < 30; i++) {
                        const ready = await browser.evaluate(`(() => {const i=document.querySelector('[data-profile-frame-asset*="-motion"] [data-profile-frame-overlay]');return !!(i?.getAttribute('src')?.includes('-motion-') && i.complete && i.naturalWidth);})()`);
                        if (ready) { metrics.animatedFrameLoaded = true; break; }
                        await wait(500);
                    }
                    if (!metrics.animatedFrameLoaded) throw new Error('Animated frame did not load');
                    await browser.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]});
                    await wait(1000);
                    metrics.reducedMotionUsesPosters = await browser.evaluate(`(() => {const i=document.querySelector('[data-profile-frame-asset*="-motion"] [data-profile-frame-overlay]');return !!(i?.getAttribute('src') && !i.getAttribute('src').includes('-motion-'));})()`);
                    if (!metrics.reducedMotionUsesPosters) throw new Error('Reduced motion still uses an animated frame');
                }
            }
            metrics.browserPages = pages;
            metrics.browserExceptions = browser.errors;
            if (browser.errors.length) throw new Error('Browser exceptions: ' + browser.errors.join('; '));
        } finally { await browser.close(); }
    }
    mkdirSync(resolve(output, '..'), {recursive: true});
    writeFileSync(output, JSON.stringify(metrics, null, 2) + '\n');
    console.log(JSON.stringify(metrics, null, 2));
} finally {
    server.kill();
    await wait(300);
    await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
