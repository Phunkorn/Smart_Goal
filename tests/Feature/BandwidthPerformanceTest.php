<?php

namespace Tests\Feature;

use App\Models\User;
use App\Models\WorkOrder;
use App\Support\TaskCommentPresenter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class BandwidthPerformanceTest extends TestCase
{
    use RefreshDatabase;

    public function test_receipt_query_plan_reduces_queries_and_keeps_the_same_result(): void
    {
        $user = User::factory()->create(['must_change_password' => false]);
        $task = WorkOrder::create([
            'user_id' => $user->id, 'created_by' => $user->id, 'leader_user_id' => $user->id,
            'job_topic' => 'Benchmark', 'job_priority' => 2, 'job_status' => 2,
            'approval_status' => 'approved', 'job_start_at' => now()->subDay(), 'job_due_at' => now()->addDay(),
        ]);
        $task->updates()->createMany(array_fill(0, 100, ['user_id' => $user->id, 'note' => str_repeat('Large comment ', 100), 'is_comment' => true]));
        $measure = function (array $relations) use ($task): array {
            DB::flushQueryLog();
            DB::enableQueryLog();
            $start = hrtime(true);
            try {
                $loaded = WorkOrder::with($relations)->findOrFail($task->job_id);
                $receipts = app(TaskCommentPresenter::class)->receipts($loaded);
                return ['queries' => count(DB::getQueryLog()), 'elapsedMs' => (hrtime(true) - $start) / 1e6, 'loadedAttributeBytes' => strlen(json_encode($loaded->updates->toArray())), 'receipts' => $receipts];
            } finally {
                DB::disableQueryLog();
            }
        };
        // Exact relation plan at reference HEAD, compared with the current receipt-only plan.
        $before = $measure(['collaborators', 'updates.user', 'updates.attachments']);
        $after = $measure(['collaborators', 'updates:id,work_order_id,user_id,is_comment']);
        $this->assertSame($before['receipts'], $after['receipts']);
        $this->assertLessThan($before['queries'], $after['queries']);
        $this->assertLessThan($before['loadedAttributeBytes'], $after['loadedAttributeBytes']);
        if ($path = getenv('SMARTGOAL_PERF_REPORT')) {
            unset($before['receipts'], $after['receipts']);
            file_put_contents($path, json_encode(['comments' => 100, 'before' => $before, 'after' => $after, 'sameReceipts' => true], JSON_PRETTY_PRINT)."\n");
        }
    }
}
