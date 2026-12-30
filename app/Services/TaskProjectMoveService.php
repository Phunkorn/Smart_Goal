<?php

namespace App\Services;

use App\Models\Meeting;
use App\Models\WorkOrder;
use App\Models\WorkOrderList;
use App\Support\AuditTrail;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * ย้ายงานแม่หนึ่งใบไปอยู่อีกโปรเจกต์ (ลากชื่องานบนบอร์ด)
 *
 * สิทธิ์ตรวจที่ WorkOrderPolicy::moveToProject() ก่อนเรียกที่นี่
 */
class TaskProjectMoveService
{
    public function move(WorkOrder $task, WorkOrderList $target): void
    {
        $sourceId = $task->work_order_list_id;

        if ((int) $sourceId === (int) $target->id) {
            return;
        }

        $before = $task->attributesToArray();

        DB::transaction(function () use ($task, $target): void {
            $ids = $this->familyIds($task);

            // งานย่อยต้องอยู่โปรเจกต์เดียวกับงานแม่เสมอ รวมถึงใบที่อยู่ในถังขยะ
            // ไม่งั้นกู้คืนแล้วจะกลับไปโผล่ที่โปรเจกต์เดิม
            WorkOrder::withTrashed()
                ->whereIn('job_id', $ids)
                ->update(['work_order_list_id' => $target->id]);

            // การประชุมที่ผูกทั้งโปรเจกต์และงานต้องตามไปด้วย ไม่งั้นแก้ไขประชุมแล้วจะไม่ผ่านการตรวจ
            Meeting::query()
                ->whereIn('work_order_id', $ids)
                ->whereNotNull('work_order_list_id')
                ->update(['work_order_list_id' => $target->id]);
        });

        $task->refresh();

        AuditTrail::log('moved', $task, 'ย้ายงานไปโปรเจกต์ '.$target->name.': '.$task->job_topic, [
            'before' => $before,
            'after' => $task->attributesToArray(),
            'source_project_id' => $sourceId,
            'target_project_id' => $target->id,
        ]);
    }

    /**
     * id ของงานใบนี้และงานย่อยทุกชั้นที่อยู่ใต้มัน
     *
     * @return Collection<int, int>
     */
    private function familyIds(WorkOrder $task): Collection
    {
        $ids = collect([(int) $task->job_id]);
        $level = $ids;

        while ($level->isNotEmpty()) {
            $level = WorkOrder::withTrashed()
                ->whereIn('parent_job_id', $level)
                ->whereNotIn('job_id', $ids)
                ->pluck('job_id')
                ->map(fn ($id) => (int) $id);
            $ids = $ids->merge($level);
        }

        return $ids;
    }
}
