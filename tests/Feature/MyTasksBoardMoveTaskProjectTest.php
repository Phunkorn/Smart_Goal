<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\User;
use App\Models\WorkOrder;
use App\Models\WorkOrderList;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * ลากชื่องานบนบอร์ดไปอีกโปรเจกต์ (PATCH mytasks.project.update)
 *
 * ต้องแก้ไขงานใบนั้นได้ และจัดการได้ทั้งโปรเจกต์ต้นทางและปลายทาง
 * งานย่อยย้ายตามงานแม่เสมอ
 */
class MyTasksBoardMoveTaskProjectTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_owner_moves_a_task_and_its_subtasks_to_another_project(): void
    {
        $user = $this->user();
        $from = $this->project($user, 'To Do List');
        $to = $this->project($user, 'Toshino Website');
        $task = $this->task($user, $from, 'งานที่จะย้าย');
        $child = $this->task($user, $from, 'งานย่อย', ['parent_job_id' => $task->job_id]);
        $trashed = $this->task($user, $from, 'งานย่อยในถังขยะ', ['parent_job_id' => $task->job_id]);
        $trashed->delete();
        $other = $this->task($user, $from, 'งานอื่นในโปรเจกต์เดิม');

        $this->move($user, $task, $to)->assertOk()->assertJson(['ok' => true]);

        $this->assertSame($to->id, (int) $task->fresh()->work_order_list_id);
        $this->assertSame($to->id, (int) $child->fresh()->work_order_list_id);
        $this->assertSame($to->id, (int) WorkOrder::withTrashed()->find($trashed->job_id)->work_order_list_id);
        $this->assertSame($from->id, (int) $other->fresh()->work_order_list_id);
        $this->assertDatabaseHas('activity_logs', ['action' => 'moved', 'subject_id' => $task->job_id]);
    }

    public function test_a_task_cannot_be_moved_into_or_out_of_a_project_the_user_does_not_manage(): void
    {
        $user = $this->user();
        $stranger = $this->user();
        $own = $this->project($user, 'ของฉัน');
        $foreign = $this->project($stranger, 'ของคนอื่น');
        $mine = $this->task($user, $own, 'งานในโปรเจกต์ของฉัน');
        // เป็นผู้รับผิดชอบ แต่โปรเจกต์ต้นทางเป็นของคนอื่น
        $inForeign = $this->task($user, $foreign, 'งานในโปรเจกต์คนอื่น');

        $this->move($user, $mine, $foreign)->assertForbidden();
        $this->move($user, $inForeign, $own)->assertForbidden();
        $this->move($stranger, $mine, $foreign)->assertForbidden();

        $this->assertSame($own->id, (int) $mine->fresh()->work_order_list_id);
        $this->assertSame($foreign->id, (int) $inForeign->fresh()->work_order_list_id);
    }

    public function test_viewers_and_subtasks_and_archived_targets_are_refused(): void
    {
        $user = $this->user();
        $from = $this->project($user, 'ต้นทาง');
        $to = $this->project($user, 'ปลายทาง');
        $task = $this->task($user, $from, 'งานแม่');
        $child = $this->task($user, $from, 'งานย่อย', ['parent_job_id' => $task->job_id]);

        $this->move($this->user('viewer'), $task, $to)->assertForbidden();
        $this->move($user, $child, $to)->assertForbidden();

        $to->update(['archived_at' => now()]);
        $this->move($user, $task, $to)->assertStatus(422);

        $this->assertSame($from->id, (int) $task->fresh()->work_order_list_id);
        $this->assertSame($from->id, (int) $child->fresh()->work_order_list_id);
    }

    public function test_a_closed_task_stays_locked_for_users_but_not_for_admins(): void
    {
        $user = $this->user();
        $from = $this->project($user, 'ต้นทาง');
        $to = $this->project($user, 'ปลายทาง');
        $done = $this->task($user, $from, 'งานปิดแล้ว', ['job_status' => 4]);

        $this->move($user, $done, $to)->assertForbidden();
        $this->move($this->user('admin'), $done, $to)->assertOk();

        $this->assertSame($to->id, (int) $done->fresh()->work_order_list_id);
    }

    public function test_the_board_marks_only_movable_rows_and_manageable_projects(): void
    {
        $user = $this->user();
        $stranger = $this->user();
        $own = $this->project($user, 'ของฉัน');
        $foreign = $this->project($stranger, 'ของคนอื่น');
        $mine = $this->task($user, $own, 'งานในโปรเจกต์ของฉัน');
        $inForeign = $this->task($user, $foreign, 'งานในโปรเจกต์คนอื่น');

        $html = $this->actingAs($user)
            ->get(route('mytasks.index', ['view' => 'board']))
            ->assertOk()
            ->getContent();

        $this->assertStringContainsString('data-move-url="'.route('mytasks.project.update', $mine).'"', $html);
        $this->assertStringNotContainsString(route('mytasks.project.update', $inForeign), $html);
        $this->assertStringContainsString('data-move-list-id="'.$own->id.'"', $html);
        $this->assertStringNotContainsString('data-move-list-id="'.$foreign->id.'"', $html);
    }

    public function test_the_admin_member_workspace_offers_the_same_move(): void
    {
        $member = $this->user();
        $admin = $this->user('admin');
        $from = $this->project($member, 'ต้นทาง');
        $to = $this->project($member, 'ปลายทาง');
        $task = $this->task($member, $from, 'งานของสมาชิก');

        $html = $this->actingAs($admin)
            ->get(route('admin.work-board.member', [$member->department_id, $member, 'view' => 'board']))
            ->assertOk()
            ->getContent();

        $this->assertStringContainsString('data-move-url="'.route('mytasks.project.update', $task).'"', $html);
        $this->assertStringContainsString('data-move-list-id="'.$to->id.'"', $html);
        $this->move($admin, $task, $to)->assertOk();
    }

    private function move(User $actor, WorkOrder $task, WorkOrderList $target)
    {
        return $this->actingAs($actor)->patchJson(route('mytasks.project.update', $task), [
            'work_order_list_id' => $target->id,
        ]);
    }

    private function user(string $role = 'user'): User
    {
        return User::factory()->create([
            'role' => $role,
            'department_id' => Department::firstOrCreate(['department_name' => 'IT'])->id,
            'must_change_password' => false,
            'is_active' => true,
        ]);
    }

    private function project(User $owner, string $name): WorkOrderList
    {
        return WorkOrderList::create([
            'user_id' => $owner->id,
            'name' => $name,
            'priority' => 2,
            'is_visible' => true,
            'sort_order' => 1,
        ]);
    }

    private function task(User $owner, WorkOrderList $project, string $topic, array $overrides = []): WorkOrder
    {
        return WorkOrder::create(array_merge([
            'user_id' => $owner->id,
            'created_by' => $owner->id,
            'assigned_by' => $owner->id,
            'leader_user_id' => $owner->id,
            'department_id' => $owner->department_id,
            'work_order_list_id' => $project->id,
            'job_topic' => $topic,
            'job_priority' => 2,
            'job_status' => 2,
            'approval_status' => 'approved',
            'approved_by' => $owner->id,
            'approved_at' => now(),
            'job_start_at' => now()->subDay(),
            'job_due_at' => now()->addWeek(),
        ], $overrides));
    }
}
