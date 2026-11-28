// Compare the existing calendar assertion at two commits with identical PHP, vendor, config and clock.
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root = resolve(import.meta.dirname, '../..');
const directory = mkdtempSync(join(tmpdir(), 'smartgoal-php-compare-'));
const run = (command, args, options = {}) => spawnSync(command, args, {cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024, ...options});
const filter = 'test_the_calendar_plan_management_lists_templates_and_is_private';
const bootstrap = join(directory, 'clock-bootstrap.php');
writeFileSync(bootstrap, `<?php
$root = getenv('SMARTGOAL_COMPARE_SOURCE');
$loader = require getenv('SMARTGOAL_COMPARE_VENDOR');
foreach (['App\\\\' => '/app', 'Tests\\\\' => '/tests', 'Database\\\\Factories\\\\' => '/database/factories', 'Database\\\\Seeders\\\\' => '/database/seeders'] as $prefix => $path) {
    $loader->setPsr4($prefix, $root.$path);
    $map = [];
    foreach ($loader->getClassMap() as $class => $file) {
        if (str_starts_with($class, $prefix)) {
            $candidate = $root.$path.'/'.str_replace('\\\\', '/', substr($class, strlen($prefix))).'.php';
            if (is_file($candidate)) $map[$class] = $candidate;
        }
    }
    $loader->addClassMap($map);
}
$time = getenv('SMARTGOAL_COMPARE_TIME');
date_default_timezone_set('UTC');
\\Carbon\\Carbon::setTestNow(\\Carbon\\Carbon::parse($time, 'UTC'));
\\Carbon\\CarbonImmutable::setTestNow(\\Carbon\\CarbonImmutable::parse($time, 'UTC'));
`);
const output = {filter, php: run('php', ['-r', 'echo PHP_VERSION;']).stdout.trim(), database: 'SQLite :memory:', timezone: 'UTC; application business dates Asia/Bangkok', sharedVendor: true, results: []};
try {
    for (const ref of ['644a4e9', '72d0e6e']) {
        const snapshot = join(directory, ref);
        mkdirSync(snapshot);
        const archive = join(directory, ref + '.tar');
        const archiveResult = run('git', ['archive', '--format=tar', `--output=${archive}`, ref, 'app', 'bootstrap', 'config', 'database', 'resources', 'routes', 'tests', 'public', 'artisan', 'phpunit.xml', 'composer.json']);
        if (archiveResult.status !== 0) throw new Error(archiveResult.stderr);
        const extract = run('tar', ['-xf', archive, '-C', snapshot]);
        if (extract.status !== 0) throw new Error(extract.stderr);
        for (const path of ['storage/framework/views', 'storage/framework/cache/data', 'storage/framework/sessions', 'storage/logs', 'storage/app/public', 'storage/app/private', 'public/build']) mkdirSync(join(snapshot, path), {recursive: true});
        // Same manifest for both snapshots: target assertion does not download assets.
        cpSync(join(root, 'public/build/manifest.json'), join(snapshot, 'public/build/manifest.json'));
        const configurationSha256 = createHash('sha256').update(readFileSync(join(snapshot, 'phpunit.xml'))).digest('hex');
        for (const [day, frozenUtc] of [['sunday', '2026-11-28 20:00:00'], ['monday', '2026-11-29 20:00:00']]) {
            const env = {...process.env, APP_BASE_PATH: snapshot, APP_KEY: 'base64:' + Buffer.alloc(32, 'c').toString('base64'), SMARTGOAL_COMPARE_SOURCE: snapshot, SMARTGOAL_COMPARE_VENDOR: join(root, 'vendor/autoload.php'), SMARTGOAL_COMPARE_TIME: frozenUtc};
            const result = run('php', [join(root, 'vendor/phpunit/phpunit/phpunit'), '--configuration', join(snapshot, 'phpunit.xml'), '--bootstrap', bootstrap, '--filter', filter, '--colors=never'], {cwd: snapshot, env});
            const text = result.stdout + result.stderr;
            const log = join(root, `storage/logs/calendar-${ref}-${day}.log`);
            writeFileSync(log, text);
            output.results.push({ref, commit: run('git', ['rev-parse', ref]).stdout.trim(), frozenUtc, businessDate: day === 'sunday' ? '2026-11-29 03:00:00 +07:00' : '2026-11-30 03:00:00 +07:00', configurationSha256, exitCode: result.status, assertionFailed: text.includes('สำรองฐานข้อมูลกลางคืน') && text.includes('397'), passed: /OK \(1 test/.test(text), log: log.replace(root + '\\', '').replaceAll('\\', '/')});
            if (result.error) throw result.error;
            console.log(`${ref} ${day}: exit=${result.status}, ${output.results.at(-1).passed ? 'PASS' : 'see log'}`);
        }
    }
    assert.equal(new Set(output.results.map(r => r.configurationSha256)).size, 1);
    for (const result of output.results) {
        assert.equal(result.exitCode, result.businessDate.startsWith('2026-11-29') ? 1 : 0);
        assert.equal(result.assertionFailed, result.businessDate.startsWith('2026-11-29'));
        assert.equal(result.passed, result.businessDate.startsWith('2026-11-30'));
    }
    writeFileSync(join(root, 'docs/audits/bandwidth-regression-php.json'), JSON.stringify(output, null, 2) + '\n');
    console.log(JSON.stringify(output, null, 2));
} finally {
    await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
