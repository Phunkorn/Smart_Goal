<?php

// Isolated HTTP fixture: all database, sessions, logs and uploaded copies live in a fresh temp directory.
require dirname(__DIR__, 2).'/vendor/autoload.php';
if (PHP_SAPI === 'cli-server') {
    $public = realpath(dirname(__DIR__, 2).'/public');
    $file = realpath($public.'/'.ltrim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), '/'));
    if ($file && str_starts_with($file, $public.DIRECTORY_SEPARATOR) && is_file($file) && pathinfo($file, PATHINFO_EXTENSION) !== 'php') return false;
}
$fixture = getenv('SMARTGOAL_PERF_DIRECTORY');
if (! $fixture || ! is_file($fixture.'/database.sqlite')) {
    throw new RuntimeException('An isolated benchmark directory is required.');
}
$app = require dirname(__DIR__, 2).'/bootstrap/app.php';
$app->useStoragePath($fixture.'/storage');
$app->afterBootstrapping(\Illuminate\Foundation\Bootstrap\LoadConfiguration::class, function ($app) use ($fixture) {
    $app['config']->set([
        'app.env' => 'testing', 'app.debug' => false,
        'app.key' => 'base64:'.base64_encode(str_repeat('b', 32)),
        'database.default' => 'sqlite', 'database.connections.sqlite.database' => $fixture.'/database.sqlite',
        'session.driver' => 'file', 'session.files' => $fixture.'/sessions', 'session.secure' => false,
        'session.cookie' => 'smartgoal_performance_session', 'cache.default' => 'array',
        'queue.default' => 'sync', 'view.compiled' => $fixture.'/views',
        'filesystems.disks.public.root' => $fixture.'/media/public',
        'filesystems.disks.local.root' => $fixture.'/media/private',
        'logging.default' => 'single', 'logging.channels.single.path' => $fixture.'/fixture.log',
        'telegram.enabled' => false,
    ]);
});

if (PHP_SAPI === 'cli' && ($argv[1] ?? '') === 'prepare') {
    $app->make(\Illuminate\Contracts\Console\Kernel::class)->bootstrap();
    \Illuminate\Support\Facades\Artisan::call('migrate', ['--force' => true]);
    \Illuminate\Support\Facades\Artisan::call('db:seed', ['--class' => \Database\Seeders\ProfileFrameSeeder::class, '--force' => true]);
    $department = \App\Models\Department::create(['department_name' => 'Performance fixture']);
    $password = password_hash('fixture-password', PASSWORD_BCRYPT, ['cost' => 4]);
    $bytes = file_get_contents(dirname(__DIR__, 2).'/resources/images/profile-frames/static/tech-armor.webp');
    $users = [];
    $reporterFixture = getenv('SMARTGOAL_PERF_REPORTER') === '1';
    for ($i = 0; $i < ($reporterFixture ? 4 : 25); $i++) {
        $user = \App\Models\User::factory()->create([
            'name' => 'Fixture '.str_pad((string) $i, 2, '0', STR_PAD_LEFT),
            'username' => 'fixture'.$i, 'password' => $password,
            'role' => $i === 0 ? 'admin' : ($i === 1 ? 'viewer' : 'user'),
            'is_department_head' => $i === 2, 'department_id' => $department->id,
            'must_change_password' => false, 'is_active' => true,
            'profile_image' => 'profiles/fixture'.$i.'.webp',
            'avatar_frame' => $i % 2 ? 'tech-armor' : 'space-cat',
        ]);
        \Illuminate\Support\Facades\Storage::disk('public')->put($user->profile_image, $bytes);
        $user->forceFill(['profile_cover' => 'profile-covers/'.$user->id.'/fixture.webp'])->save();
        \Illuminate\Support\Facades\Storage::disk('local')->put($user->profile_cover, $bytes);
        app(\App\Services\DailyBriefService::class)->acknowledge($user, \App\Support\TodayWorkspace::calendarDate(now()));
        $task = \App\Models\WorkOrder::create([
            'user_id' => $user->id, 'created_by' => $user->id, 'leader_user_id' => $user->id,
            'job_topic' => 'Performance fixture '.$i, 'job_priority' => 2, 'job_status' => 2,
            'approval_status' => 'approved', 'job_start_at' => now()->subDay(), 'job_due_at' => now()->addDay(),
        ]);
        if (! $reporterFixture) $task->updates()->createMany(array_fill(0, 100, ['user_id' => $user->id, 'is_comment' => true, 'note' => str_repeat('Fixture comment ', 20)]));
        $users[] = ['id' => $user->id, 'username' => $user->username, 'role' => $user->role, 'taskId' => $task->job_id, 'departmentId' => $department->id];
    }
    if ($reporterFixture) {
        $reporter = \App\Models\User::findOrFail($users[3]['id']);
        $photo = \Illuminate\Http\UploadedFile::fake()->image('reporter-fixture.png', 24, 24);
        app(\App\Services\TicketSubmissionService::class)->submitInternal($reporter, [
            'description' => 'Reporter regression fixture', 'location_name' => 'Test environment',
        ], [$photo]);
    }
    file_put_contents($fixture.'/users.json', json_encode($users));
    echo 'Prepared '.count($users)." isolated accounts.\n";
    exit;
}

$app->handleRequest(\Illuminate\Http\Request::capture());
