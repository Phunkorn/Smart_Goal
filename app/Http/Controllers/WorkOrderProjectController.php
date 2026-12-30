<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\RespondsWithTaskResult;
use App\Models\WorkOrder;
use App\Models\WorkOrderList;
use App\Services\TaskProjectMoveService;
use Illuminate\Http\Request;

/** โปรเจกต์ที่งานใบหนึ่งสังกัดอยู่ */
class WorkOrderProjectController extends Controller
{
    use RespondsWithTaskResult;

    public function update(Request $request, WorkOrder $workOrder, TaskProjectMoveService $moves)
    {
        $validated = $request->validate([
            'work_order_list_id' => ['required', 'integer', 'exists:work_order_lists,id'],
        ]);
        $target = WorkOrderList::findOrFail((int) $validated['work_order_list_id']);

        $this->authorize('moveToProject', [$workOrder, $target]);

        if ($target->archived_at !== null) {
            return $this->jsonOrBack($request, false, 'โปรเจกต์นี้ถูกจัดเก็บแล้ว กรุณาเปิดโปรเจกต์อีกครั้งก่อนย้ายงาน', 422);
        }

        $moves->move($workOrder, $target);

        return $this->jsonOrBack($request, true, 'ย้ายงานไปโปรเจกต์ '.$target->name.' แล้ว');
    }
}
