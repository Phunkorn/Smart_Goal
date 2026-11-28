// Small CDP transport for local automated tests; uses the installed browser, no package dependency.
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
export async function localChromium(url) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error('Local test origin required');
    const directory = await mkdtemp(join(tmpdir(), 'smartgoal-browser-'));
    const child = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${directory}`, 'about:blank'], {stdio: 'ignore', windowsHide: true});
    let port;
    for (let i = 0; i < 100; i++) {
        try { port = (await readFile(join(directory, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break; } catch { await wait(100); }
    }
    const target = await fetch(`http://127.0.0.1:${port}/json/new?${url}`, {method: 'PUT', signal: AbortSignal.timeout(10000)}).then((r) => r.json());
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, reject) => { socket.addEventListener('open', done); socket.addEventListener('error', reject); });
    const errors = [];
    let id = 0;
    const pending = new Map();
    socket.addEventListener('message', ({data}) => {
        const message = JSON.parse(data);
        if (message.id) {
            const item = pending.get(message.id);
            pending.delete(message.id);
            message.error ? item.reject(message.error) : item.resolve(message.result);
        }
        if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('CDP timeout: ' + method)), 20000);
        pending.set(++id, {resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); }});
        socket.send(JSON.stringify({id, method, params}));
    });
    await send('Runtime.enable');
    return {send, errors, async evaluate(expression) {
        const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
    }, async close() {
        socket.close(); child.kill(); await wait(300);
        await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
    }};
}
