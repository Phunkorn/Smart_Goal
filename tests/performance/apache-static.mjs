// Verify .htaccess with a temporary Apache listener, without touching the host's configuration.
import {spawn, spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {request} from 'node:http';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const apache = process.env.APACHE_ROOT;
if (!apache) throw new Error('Set APACHE_ROOT to an installed Apache 2.4 directory.');
const root = resolve(import.meta.dirname, '../..').replaceAll('\\', '/');
const directory = mkdtempSync(join(tmpdir(), 'smartgoal-apache-')).replaceAll('\\', '/');
const listener = createServer();
await new Promise((done) => listener.listen(0, '127.0.0.1', done));
const port = listener.address().port;
await new Promise((done) => listener.close(done));
const conf = `${directory}/httpd.conf`;
writeFileSync(conf, `ServerRoot "${apache.replaceAll('\\', '/')}"
Listen 127.0.0.1:${port}
ServerName localhost
${['authz_core', 'mime', 'headers', 'filter', 'deflate', 'rewrite'].map((name) => `LoadModule ${name}_module modules/mod_${name}.so`).join('\n')}
PidFile "${directory}/httpd.pid"
ErrorLog "${directory}/error.log"
TypesConfig conf/mime.types
DocumentRoot "${root}/public"
<Directory "${root}/public">
    AllowOverride FileInfo Options
    Require all granted
</Directory>
`);
const exe = join(apache, 'bin/httpd.exe');
const check = spawnSync(exe, ['-t', '-f', conf], {encoding: 'utf8', windowsHide: true});
if (check.status !== 0) throw new Error(check.stdout + check.stderr);
const child = spawn(exe, ['-f', conf, '-X'], {stdio: 'ignore', windowsHide: true});
const get = (path, gzip = false) => new Promise((resolve, reject) => {
    const req = request({hostname: '127.0.0.1', port, path, headers: gzip ? {'Accept-Encoding': 'gzip'} : {}, timeout: 3000}, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve({status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks)}));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout'))); req.end();
});
try {
    const manifest = JSON.parse(readFileSync(`${root}/public/build/manifest.json`, 'utf8'));
    const path = '/build/' + manifest['resources/css/components/layout.css'].file;
    let cold;
    for (let i = 0; i < 20; i++) { try { cold = await get(path); break; } catch { await new Promise((done) => setTimeout(done, 100)); } }
    assert.equal(cold?.status, 200);
    const compressed = await get(path, true);
    assert.match(compressed.headers['cache-control'], /public.*immutable/);
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(compressed.body), cold.body);
    const imagePath = Object.values(manifest).find((entry) => entry.file.endsWith('.webp')).file;
    const image = await get('/build/' + imagePath, true);
    assert.equal(image.headers['content-encoding'], undefined);
    assert.deepEqual(image.body, readFileSync(`${root}/public/build/${imagePath}`));
    const metrics = {syntax: 'passed', fingerprintCacheControl: compressed.headers['cache-control'], vary: compressed.headers.vary, cssUncompressedBytes: cold.body.length, cssGzipBytes: compressed.body.length, originalImageBytesUnchanged: true};
    writeFileSync(`${root}/docs/audits/bandwidth-apache.json`, JSON.stringify(metrics, null, 2) + '\n');
    console.log(JSON.stringify(metrics, null, 2));
} finally {
    child.kill();
    await new Promise((done) => setTimeout(done, 400));
    await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
