<?php

use App\Http\Controllers\AdminApprovalController;
use App\Http\Controllers\AnnouncementController;
use App\Http\Controllers\AppointmentAttendeeResponseController;
use App\Http\Controllers\AppointmentController;
use App\Http\Controllers\AuditController;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\ComputerCheckController;
use App\Http\Controllers\CspReportController;
use App\Http\Controllers\DailyBriefController;
use App\Http\Controllers\DepartmentController;
use App\Http\Controllers\GlobalSearchController;
use App\Http\Controllers\MediaController;
use App\Http\Controllers\MeetingAttendeeResponseController;
use App\Http\Controllers\MeetingCalendarController;
use App\Http\Controllers\MeetingController;
use App\Http\Controllers\MyTaskController;
use App\Http\Controllers\NotificationController;
use App\Http\Controllers\ProjectTaskRequestController;
use App\Http\Controllers\PublicTicketController;
use App\Http\Controllers\RealtimeSyncController;
use App\Http\Controllers\ReportController;
use App\Http\Controllers\SettingsController;
use App\Http\Controllers\SocialCommentController;
use App\Http\Controllers\SocialFeedController;
use App\Http\Controllers\SocialPostController;
use App\Http\Controllers\SocialPostLikeController;
use App\Http\Controllers\TaskAttachmentController;
use App\Http\Controllers\TaskCollaboratorController;
use App\Http\Controllers\TaskCommentController;
use App\Http\Controllers\TaskController;
use App\Http\Controllers\TaskStatusController;
use App\Http\Controllers\TelegramSettingsController;
use App\Http\Controllers\TelegramWebhookController;
use App\Http\Controllers\TicketController;
use App\Http\Controllers\TicketNoteController;
use App\Http\Controllers\TicketParticipantController;
use App\Http\Controllers\TicketReportController;
use App\Http\Controllers\TicketSettingsController;
use App\Http\Controllers\TicketStatusController;
use App\Http\Controllers\TrashController;
use App\Http\Controllers\UserController;
use App\Http\Controllers\WorkBoardController;
use App\Http\Controllers\WorkLogAttachmentController;
use App\Http\Controllers\WorkLogCategoryController;
use App\Http\Controllers\WorkLogController;
use App\Http\Controllers\WorkLogTemplateController;
use App\Http\Controllers\WorkOrderProjectController;
use App\Http\Controllers\WorkOrderShareController;
use App\Http\Controllers\WorkOrderShareRequestController;
use App\Http\Controllers\WorkOrderSubtaskController;
use App\Http\Controllers\WorkspaceBoardAttachmentController;
use App\Http\Controllers\WorkspaceBoardController;
use App\Http\Controllers\WorkspaceBoardDocumentController;
use App\Models\WorkOrderListTaskRequest;
use App\Services\OperationalWorkloadReportService;
use App\Services\ProjectReportService;
use App\Support\TicketSubmissionGuard;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| หน้าเริ่มต้นของระบบ
|--------------------------------------------------------------------------
*/

Route::redirect('/', '/login');

// Browser-generated CSP reports carry no CSRF token. Keep this collector stateless;
// do not exempt any business endpoint or change its authentication/CSRF protection.
Route::post('/security/csp-reports', CspReportController::class)
    ->withoutMiddleware('web')
    ->middleware('throttle:30,1')
    ->name('security.csp-reports');

/*
|--------------------------------------------------------------------------
| การเข้าสู่ระบบและออกจากระบบ
|--------------------------------------------------------------------------
*/

Route::get('/login', [AuthController::class, 'showLogin'])
    ->name('login');

Route::post('/login', [AuthController::class, 'login'])
    ->name('login.submit');

Route::post('/logout', [AuthController::class, 'logout'])
    ->name('logout');

/*
|--------------------------------------------------------------------------
| Webhook ของบอท Telegram
|--------------------------------------------------------------------------
|
| Telegram ยิงเข้ามาโดยไม่มี session และไม่มี CSRF token เส้นทางนี้จึงอยู่นอกกลุ่ม auth
| และถูกยกเว้น CSRF ใน bootstrap/app.php การพิสูจน์ตัวตนใช้ secret token ในเฮดเดอร์
| ที่เรากำหนดเองตอน setWebhook แทน
*/

Route::post('/telegram/webhook', [TelegramWebhookController::class, 'handle'])
    ->name('telegram.webhook');

/*
|--------------------------------------------------------------------------
| ฟอร์มแจ้งปัญหา IT สาธารณะ (Smart Ticket)
|--------------------------------------------------------------------------
|
| ไม่ต้องเข้าสู่ระบบ จึงอยู่นอกกลุ่ม auth แต่ยังอยู่ในกลุ่ม web (มี session และ CSRF)
| กันสแปมด้วย rate limit ต่อ IP + honeypot + เวลากรอกขั้นต่ำ (TicketSubmissionGuard)
| ไม่มี route ใดในกลุ่มนี้รับเลขหรือ id ของ Ticket — ผู้แจ้งภายนอกเปิดดู Ticket ไม่ได้
*/

Route::middleware('tickets.installed')->group(function (): void {
    Route::get('/support', [PublicTicketController::class, 'create'])
        ->name('support.create');

    Route::post('/support', [PublicTicketController::class, 'store'])
        ->middleware('throttle:'.TicketSubmissionGuard::RATE_LIMITER)
        ->name('support.store');

    Route::get('/support/submitted', [PublicTicketController::class, 'submitted'])
        ->name('support.submitted');

    // LINE Login ของผู้แจ้งภายนอก (App\Services\LineLogin) — หนึ่งบัญชี LINE มี Ticket ที่ยังไม่ปิดได้ใบเดียว
    // จำกัดแยกจากการส่งฟอร์ม (ไม่กินโควตาการแจ้งปัญหาต่อ IP)
    Route::middleware('throttle:30,1')->group(function (): void {
        Route::get('/support/line', [PublicTicketController::class, 'lineRedirect'])->name('support.line.redirect');
        Route::get('/support/line/callback', [PublicTicketController::class, 'lineCallback'])->name('support.line.callback');
    });
});

/*
|--------------------------------------------------------------------------
| การตั้งค่าบัญชีเมื่อเข้าสู่ระบบครั้งแรก
|--------------------------------------------------------------------------
*/

Route::middleware(['auth', 'active', 'password.changed'])->group(function () {

    Route::get('/setup-password', function () {
        return view('auth.setup-password');
    })->name('password.setup');

    Route::post('/setup-password', [
        AuthController::class,
        'updateFirstPassword',
    ])->name('password.update.first');

    Route::get('/welcome', [AuthController::class, 'welcome'])
        ->name('welcome');
});

/*
|--------------------------------------------------------------------------
| เส้นทางภายในระบบสำหรับผู้ใช้ที่ผ่านการยืนยันตัวตน
|--------------------------------------------------------------------------
*/

Route::middleware(['auth', 'active', 'password.changed'])->group(function () {

    Route::resource('meetings', MeetingController::class)
        ->only(['index', 'store', 'show', 'update', 'destroy']);
    // ฟอร์มแก้ไขแบบ fragment ให้ปุ่มแก้ไขในรายการเปิดเป็น modal ได้โดยไม่ต้องเปลี่ยนหน้า
    Route::get('/meetings/{meeting}/edit-form', [MeetingController::class, 'editForm'])
        ->name('meetings.edit-form');

    /*
     * การตอบรับเข้าร่วมประชุม — สองเส้นทางแรกไม่รับรหัสผู้ตอบโดยเจตนา ผู้ใช้ตอบได้เฉพาะ
     * ของตัวเองจาก session ที่ล็อกอินอยู่ จึงไม่มีทางยิงเปลี่ยนสถานะของคนอื่น
     * สิทธิ์ถูกบังคับที่ MeetingPolicy::respondToInvitation / reinviteAttendee
     */
    Route::post('/meetings/{meeting}/attendance/accept', [MeetingAttendeeResponseController::class, 'acceptInvitation'])
        ->name('meetings.attendance.accept');

    Route::post('/meetings/{meeting}/attendance/decline', [MeetingAttendeeResponseController::class, 'declineInvitation'])
        ->name('meetings.attendance.decline');

    Route::post('/meetings/{meeting}/attendance/{attendee}/reinvite', [MeetingAttendeeResponseController::class, 'reinviteAttendee'])
        ->name('meetings.attendance.reinvite');

    /*
     * ปฏิทินประชุมและนัดหมาย — หน้าแรกถูกเรนเดอร์พร้อม Workspace (มุมมอง view=meeting)
     * สองเส้นทางนี้รับเฉพาะการเปลี่ยนเดือน/ตัวกรองแบบไม่โหลดหน้าใหม่ และเอกสารสำหรับพิมพ์
     */
    Route::get('/meeting-calendar/events', [MeetingCalendarController::class, 'calendarEvents'])
        ->name('meeting-calendar.events');

    Route::get('/meeting-calendar/export', [MeetingCalendarController::class, 'exportCalendarPdf'])
        ->name('meeting-calendar.export');

    // นัดหมาย — คนละ domain กับการประชุม ไม่มีผู้เข้าร่วมและไม่มีการตอบรับ
    Route::post('/appointments', [AppointmentController::class, 'store'])
        ->name('appointments.store');

    Route::get('/appointments/{appointment}', [AppointmentController::class, 'show'])
        ->name('appointments.show');

    Route::patch('/appointments/{appointment}', [AppointmentController::class, 'update'])
        ->name('appointments.update');

    Route::delete('/appointments/{appointment}', [AppointmentController::class, 'destroy'])
        ->name('appointments.destroy');

    /*
     * การตอบรับเข้าร่วมนัดหมาย — รูปแบบเดียวกับของประชุม สองเส้นทางแรกไม่รับรหัสผู้ตอบ
     * โดยเจตนา ผู้ใช้ตอบได้เฉพาะของตัวเองจาก session ที่ล็อกอินอยู่
     * สิทธิ์ถูกบังคับที่ AppointmentPolicy::respondToInvitation / reinviteAttendee
     */
    Route::post('/appointments/{appointment}/attendance/accept', [AppointmentAttendeeResponseController::class, 'acceptInvitation'])
        ->name('appointments.attendance.accept');

    Route::post('/appointments/{appointment}/attendance/decline', [AppointmentAttendeeResponseController::class, 'declineInvitation'])
        ->name('appointments.attendance.decline');

    Route::post('/appointments/{appointment}/attendance/{attendee}/reinvite', [AppointmentAttendeeResponseController::class, 'reinviteAttendee'])
        ->name('appointments.attendance.reinvite');

    // หน้าหลักและบอร์ดภาพรวม
    Route::redirect('/dashboard', '/board')
        ->name('dashboard');

    Route::get('/board', [TaskController::class, 'index'])
        ->name('board.index');

    // การจัดการพนักงาน
    Route::get('/employees', [UserController::class, 'index'])
        ->name('employees.index');

    Route::post('/employees', [UserController::class, 'store'])
        ->middleware('admin')
        ->name('employees.store');

    Route::patch('/employees/{user}', [UserController::class, 'update'])
        ->middleware('admin')
        ->name('employees.update');

    Route::delete('/employees/{user}', [UserController::class, 'destroy'])
        ->middleware('admin')
        ->name('employees.destroy');

    Route::patch('/employees/{user}/reset-password', [UserController::class, 'resetPassword'])
        ->middleware('admin')
        ->name('employees.resetPassword');

    Route::prefix('admin/accounts')->name('admin.accounts.')->middleware('admin')->group(function () {
        Route::get('/', [UserController::class, 'systemAccountsIndex'])->name('index');
        Route::post('/', [UserController::class, 'storeSystemAccount'])->name('store');
        Route::patch('/{user}', [UserController::class, 'updateSystemAccount'])->name('update');
        Route::delete('/{user}', [UserController::class, 'destroySystemAccount'])->name('destroy');
        Route::patch('/{user}/reset-password', [UserController::class, 'resetSystemAccountPassword'])->name('resetPassword');
    });

    Route::prefix('admin/departments')->name('admin.departments.')->middleware('admin')->group(function () {
        Route::get('/', [DepartmentController::class, 'index'])->name('index');
        Route::post('/', [DepartmentController::class, 'store'])->name('store');
        Route::patch('/{department}', [DepartmentController::class, 'update'])->name('update');

        /*
         * สิทธิ์ใช้งาน "ตรวจเช็กคอมพิวเตอร์ประจำวัน" รายแผนก
         *
         * ประกาศไว้หลัง PATCH /{department} ได้เพราะเส้นทางนี้ลึกกว่าหนึ่งชั้น
         * จึงไม่ถูกอ่านเป็นค่าของ {department}
         *
         * middleware('admin') ของกลุ่มเป็นชั้นแรก และ DepartmentController
         * ตรวจ role ซ้ำอีกชั้นเหมือนทุก action ของกลุ่มนี้
         */
        Route::patch('/{department}/computer-check-access', [DepartmentController::class, 'updateComputerCheckAccess'])
            ->name('computer-check-access');

        Route::delete('/{department}', [DepartmentController::class, 'destroy'])->name('destroy');
    });

    // หมวดงานของบันทึกงานประจำวัน — ตาราง lookup ที่ admin เพิ่มเองได้
    // ไม่ต้องเขียน migration ใหม่ทุกครั้งที่องค์กรอยากเพิ่มหมวด
    Route::prefix('admin/work-log-categories')->name('admin.work-log-categories.')->middleware('admin')->group(function () {
        Route::get('/', [WorkLogCategoryController::class, 'index'])->name('index');
        Route::post('/', [WorkLogCategoryController::class, 'store'])->name('store');
        Route::patch('/{category}', [WorkLogCategoryController::class, 'update'])->name('update');
        Route::delete('/{category}', [WorkLogCategoryController::class, 'destroy'])->name('destroy');
    });

    // การอนุมัติและจัดการงานโดยผู้ดูแลระบบ
    Route::get('/admin/approvals', [AdminApprovalController::class, 'index'])
        ->middleware('role:admin,user')
        ->name('admin.approvals.index');

    Route::patch('/admin/tasks/{id}/approval', [TaskStatusController::class, 'updateApproval'])
        ->middleware('role:admin,user')
        ->name('admin.tasks.approval');

    Route::delete('/admin/tasks/{id}', [TaskController::class, 'destroy'])
        ->middleware('admin')
        ->name('admin.tasks.destroy');

    Route::patch('/admin/tasks/{id}/delete-request', [TaskController::class, 'approveDeleteRequest'])
        ->middleware('admin')
        ->name('admin.tasks.deleteRequest.approve');

    Route::patch('/admin/tasks/{id}/delete-request/reject', [TaskController::class, 'rejectDeleteRequest'])
        ->middleware('admin')
        ->name('admin.tasks.deleteRequest.reject');

    // Audit Log — บันทึกตรวจสอบของผู้ดูแลระบบ รวมกิจกรรมผู้ใช้กับถังขยะไว้หน้าเดียว
    Route::get('/admin/audit', [AuditController::class, 'index'])
        ->middleware('admin')
        ->name('admin.audit.index');

    // ย้อนค่าที่ถูกแก้ทับ — เขียนทับข้อมูลปัจจุบัน จึงจำกัดที่ admin และมีบันทึกกำกับ
    Route::post('/admin/audit/{log}/revert', [AuditController::class, 'revert'])
        ->middleware('admin')
        ->name('admin.audit.revert');

    // ล้างบันทึกกิจกรรมที่พ้นอายุ — ทำลายข้อมูลถาวร จึงจำกัดที่ admin เช่นเดียวกับถังขยะ
    Route::delete('/admin/audit/activity/prune', [AuditController::class, 'pruneActivity'])
        ->middleware('admin')
        ->name('admin.audit.activity.prune');

    // ลบบันทึกกิจกรรมตามช่วงวันที่ที่แอดมินเลือกเอง — ทำลายข้อมูลถาวร จึงจำกัดที่ admin เช่นกัน
    Route::delete('/admin/audit/activity/range', [AuditController::class, 'deleteActivityRange'])
        ->middleware('admin')
        ->name('admin.audit.activity.deleteRange');

    // เส้นทางเดิมยังใช้ได้ เพื่อไม่ให้ bookmark และลิงก์ในบันทึกเก่าพัง
    // ต้องพา query string เดิมไปด้วย มิฉะนั้นลิงก์ที่มีตัวกรองจะกลายเป็นหน้าเปล่า
    Route::get('/admin/activity-logs', fn (Request $request) => redirect()->route(
        'admin.audit.index',
        ['tab' => 'activity'] + $request->query()
    ))->middleware('admin')->name('admin.activity-logs.index');

    Route::get('/admin/trash', fn (Request $request) => redirect()->route(
        'admin.audit.index',
        ['tab' => 'trash'] + $request->query()
    ))->middleware('admin')->name('admin.trash.index');

    Route::get('/admin/trash/export', [TrashController::class, 'export'])
        ->middleware('admin')
        ->name('admin.trash.export');

    Route::patch('/admin/trash/{trash}/restore', [TrashController::class, 'restore'])
        ->middleware('admin')
        ->name('admin.trash.restore');

    // ต้องประกาศก่อน /admin/trash/{trash} ด้านล่าง ไม่งั้น "expired" จะถูกอ่านเป็น id
    Route::delete('/admin/trash/expired', [TrashController::class, 'purgeExpired'])
        ->middleware('admin')
        ->name('admin.trash.purge-expired');

    // เช่นเดียวกับ expired ด้านบน ต้องมาก่อน /admin/trash/{trash}
    Route::patch('/admin/trash/bulk-restore', [TrashController::class, 'bulkRestore'])
        ->middleware('admin')
        ->name('admin.trash.bulk-restore');

    Route::delete('/admin/trash/bulk-purge', [TrashController::class, 'bulkPurge'])
        ->middleware('admin')
        ->name('admin.trash.bulk-purge');

    // ลบถาวร กู้กลับไม่ได้ — หน้าจอบังคับให้พิมพ์ชื่อรายการยืนยันก่อน
    Route::delete('/admin/trash/{trash}', [TrashController::class, 'purge'])
        ->middleware('admin')
        ->name('admin.trash.purge');

    // การตั้งค่าส่วนตัว
    Route::get('/settings', [SettingsController::class, 'index'])
        ->name('settings.index');

    Route::patch('/settings', [SettingsController::class, 'update'])
        ->name('settings.update');

    Route::get('/settings/appearance', [SettingsController::class, 'appearance'])
        ->name('settings.appearance.show');

    Route::patch('/settings/appearance', [SettingsController::class, 'updateAppearance'])
        ->middleware('throttle:20,1')
        ->name('settings.appearance.update');

    Route::get('/settings/appearance/frames', [SettingsController::class, 'appearanceFrames'])
        ->name('settings.appearance.frames');

    Route::patch('/settings/password', [SettingsController::class, 'updatePassword'])
        ->middleware('throttle:6,1')
        ->name('settings.password.update');

    // การเชื่อมต่อ Telegram ของบัญชีตัวเอง (viewer ถูกกันไว้ในคอนโทรลเลอร์)
    Route::post('/settings/telegram/link', [TelegramSettingsController::class, 'link'])
        ->name('settings.telegram.link');

    Route::get('/settings/telegram/status', [TelegramSettingsController::class, 'status'])
        ->name('settings.telegram.status');

    Route::patch('/settings/telegram', [TelegramSettingsController::class, 'update'])
        ->name('settings.telegram.update');

    Route::post('/settings/telegram/test', [TelegramSettingsController::class, 'test'])
        ->name('settings.telegram.test');

    Route::delete('/settings/telegram', [TelegramSettingsController::class, 'destroy'])
        ->name('settings.telegram.destroy');

    // รายงานของฉันเดิม — พนักงานใช้รายงานโปรเจกต์หน้าเดียวกับหัวหน้าแล้ว (ขอบเขตเฉพาะตัวเอง)
    // ลิงก์เดิมพาไปหน้าใหม่ ปลายทางตรวจสิทธิ์เอง
    Route::redirect('/my-reports', '/reports/projects')
        ->name('reports.my');

    Route::redirect('/my-reports/export.csv', '/reports/projects/export.csv')
        ->name('reports.myExportCsv');

    Route::get('/media/profile-images/{user}', [MediaController::class, 'profile'])
        ->name('media.profile');
    Route::get('/media/profile-covers/{user}', [MediaController::class, 'profileCover'])
        ->name('media.profile-cover');
    Route::get('/media/task-attachments/{attachment}', [MediaController::class, 'taskAttachment'])
        ->name('media.task-attachments.show');
    Route::get('/media/project-attachments/{attachment}', [MediaController::class, 'projectAttachment'])
        ->name('media.project-attachments.show');
    // ต้องประกาศก่อน route /media/{path} ด้านล่าง ไม่งั้นจะถูก catch-all ดักไปก่อน
    Route::get('/media/work-log-attachments/{attachment}', [MediaController::class, 'workLogAttachment'])
        ->name('media.work-log-attachments.show');
    Route::get('/media/workspace-board-attachments/{attachment}', [MediaController::class, 'workspaceBoardAttachment'])
        ->name('media.workspace-board-attachments.show');
    Route::get('/media/comment-attachments/{attachment}', [MediaController::class, 'commentAttachment'])
        ->name('media.comment-attachments.show');
    Route::get('/media/social-post-media/{media}', [MediaController::class, 'socialPostMedia'])
        ->name('media.social-post-media.show');
    Route::get('/media/ticket-attachments/{attachment}', [MediaController::class, 'ticketAttachment'])
        ->middleware('tickets.installed')
        ->name('media.ticket-attachments.show');
    Route::get('/media/{path}', [MediaController::class, 'legacy'])
        ->where('path', '.*')
        ->name('media.show');
    // ทางเข้ารายงานเดิมพาไปหน้ารายงานปฏิบัติงาน โดยปลายทางตรวจสิทธิ์ตามเดิม
    Route::redirect('/reports', '/reports/operational')
        ->name('reports.index');

    // รายงานภาพรวมองค์กรถูกยกเลิกแล้ว — ลิงก์เดิมพาไปรายงานโปรเจกต์ ซึ่งตรวจสิทธิ์ที่ปลายทางเอง
    Route::redirect('/reports/organization', '/reports/projects')
        ->name('reports.organization');

    Route::redirect('/reports/organization/export.csv', '/reports/projects/export.csv')
        ->name('reports.exportCsv');

    // รายงานปฏิบัติงานประจำเดือน (รายบุคคล) — แยก metric จาก Project Performance โดยเจตนา
    // สิทธิ์เข้าถึงต่างจากรายงานโครงการ (viewer เข้าไม่ได้) ตรวจใน controller ทุก route
    // CSV แยกไฟล์ตามรายงาน ไม่รวมข้อมูลคนละประเภทไว้ในไฟล์เดียว
    Route::get('/reports/operational', [ReportController::class, 'operational'])
        ->name('reports.operational');

    // กล่องรายละเอียดของการ์ดตัวเลข — ขอบเขตและสิทธิ์ชุดเดียวกับหน้า Overview
    Route::get('/reports/operational/kpis/{kpi}', [ReportController::class, 'operationalKpi'])
        ->whereIn('kpi', array_keys(OperationalWorkloadReportService::KPI_DESCRIPTIONS))
        ->name('reports.operational.kpi');

    Route::get('/reports/operational/daily', [ReportController::class, 'operationalDaily'])
        ->name('reports.operational.daily');

    Route::get('/reports/operational/frequent', [ReportController::class, 'operationalFrequent'])
        ->name('reports.operational.frequent');

    Route::get('/reports/operational/delays', [ReportController::class, 'operationalDelays'])
        ->name('reports.operational.delays');

    Route::get('/reports/operational/daily/export.csv', [ReportController::class, 'exportOperationalCsv'])
        ->defaults('report', 'daily')
        ->name('reports.operational.daily.csv');

    Route::get('/reports/operational/frequent/export.csv', [ReportController::class, 'exportOperationalCsv'])
        ->defaults('report', 'frequent')
        ->name('reports.operational.frequent.csv');

    Route::get('/reports/operational/delays/export.csv', [ReportController::class, 'exportOperationalCsv'])
        ->defaults('report', 'delays')
        ->name('reports.operational.delays.csv');

    Route::redirect('/reports/export.csv', '/reports/projects/export.csv')
        ->name('reports.legacyExportCsv');

    // รายงานโปรเจกต์ — ภาพรวมและรายบุคคลในหน้าเดียว (เลือกพนักงานจาก ?owner=)
    Route::get('/reports/projects', [ReportController::class, 'projects'])
        ->name('reports.projects');

    // กล่องรายละเอียดของการ์ดตัวเลข — ขอบเขตและสิทธิ์ชุดเดียวกับหน้าหลัก
    Route::get('/reports/projects/kpis/{kpi}', [ReportController::class, 'projectKpi'])
        ->whereIn('kpi', array_keys(ProjectReportService::KPIS))
        ->name('reports.projects.kpi');

    Route::get('/reports/projects/details', [ReportController::class, 'projectDetails'])
        ->name('reports.projects.details');

    Route::get('/reports/projects/export.csv', [ReportController::class, 'exportProjectsCsv'])
        ->name('reports.projects.csv');

    // รายงาน Smart Ticket — สิทธิ์จริงอยู่ที่ TicketPolicy::viewReport (admin + เจ้าหน้าที่ IT)
    Route::get('/reports/tickets', TicketReportController::class)
        ->middleware(['role:admin,user', 'tickets.installed'])
        ->name('reports.tickets');

    // หน้าเลือกพนักงานและรายงานรายบุคคลเดิม — ตรวจสิทธิ์เดิมแล้ว redirect ไป reports.projects
    Route::get('/reports/employees', [ReportController::class, 'employees'])
        ->name('reports.employees.index');

    Route::get('/reports/employees/{user}', [ReportController::class, 'employeeReport'])
        ->name('reports.employee');

    Route::get('/reports/employees/{user}/export.csv', [ReportController::class, 'exportEmployeeCsv'])
        ->name('reports.employeeExportCsv');

    // หน้าจัดการงานของผู้ดูแลระบบ
    Route::get('/admin/tasks', [TaskController::class, 'index'])
        ->middleware('admin')
        ->name('admin.tasks.index');

    Route::post('/admin/tasks', [TaskController::class, 'store'])
        ->middleware('admin')
        ->name('admin.tasks.store');

    Route::get('/admin/tasks/{id}', [TaskController::class, 'show'])
        ->middleware('admin')
        ->name('admin.tasks.show');

    Route::prefix('admin/work-board')->name('admin.work-board.')->middleware('admin')->group(function () {
        Route::get('/departments/{department}', [WorkBoardController::class, 'adminDepartment'])->name('department');
        Route::get('/departments/{department}/members/{user}/preview', [WorkBoardController::class, 'adminMemberPreview'])->name('member.preview');
        Route::get('/departments/{department}/members/{user}', [WorkBoardController::class, 'adminMember'])->name('member');
        // ไม่มี endpoint สร้างงานที่นี่ — Workspace ของสมาชิกเป็นอ่านอย่างเดียว
        // การมอบหมายงานเป็นหน้าที่ของหัวหน้าแผนก (ดู WorkBoardController::adminMember)
    });
    // บอร์ดติดตามงานสำหรับพนักงาน
    Route::prefix('work-board')->name('work-board.')->middleware('role:user')->group(function () {
        Route::get('/', [WorkBoardController::class, 'index'])->name('index');
        Route::get('/departments/{department}', [WorkBoardController::class, 'department'])->name('department');
        Route::get('/departments/{department}/members/{user}', [WorkBoardController::class, 'member'])->name('member');
    });

    // งานและโปรเจกต์ในหน้า "งานของฉัน"
    Route::post('/my-tasks/{job_id}/status', [MyTaskController::class, 'updateStatus'])
        ->name('mytasks.updateStatus');

    /*
     * การ์ด kanban ของงานใบเดียว
     *
     * มุมมอง kanban ถูกสไลซ์ฝั่ง server (งานที่ปิดไปก่อนวันนี้ไม่มีการ์ดในหน้า) งานที่ถูก
     * เปิดอีกครั้งจึงไม่มีการ์ดให้ย้ายคอลัมน์ ฝั่งหน้าจอดึง fragment นี้มาแทรกแทนการ
     * โหลดหน้าใหม่ ซึ่งจะทำให้ผู้ใช้เสีย scroll ตัวกรอง และโมดัลที่เปิดค้างไว้
     */
    Route::get('/my-tasks/{workOrder}/kanban-card', [MyTaskController::class, 'kanbanCard'])
        ->name('mytasks.kanban-card');

    Route::post('/my-tasks/{job_id}/priority', [MyTaskController::class, 'updatePriority'])
        ->name('mytasks.updatePriority');

    Route::post('/my-tasks', [MyTaskController::class, 'storeQuickTask'])
        ->name('mytasks.store');

    Route::post('/my-tasks/new-task', [MyTaskController::class, 'store'])
        ->name('mytasks.create');

    Route::patch('/my-tasks/{workOrder}/project', [WorkOrderProjectController::class, 'update'])
        ->middleware('role:admin,user')
        ->name('mytasks.project.update');

    Route::post('/my-tasks/{workOrder}/details', [WorkOrderSubtaskController::class, 'store'])
        ->middleware('role:admin,user')
        ->name('mytasks.details.store');

    Route::patch('/my-tasks/details/{detail}', [WorkOrderSubtaskController::class, 'update'])
        ->middleware('role:admin,user')
        ->name('mytasks.details.update');

    Route::delete('/my-tasks/details/{detail}', [WorkOrderSubtaskController::class, 'destroy'])
        ->middleware('role:admin,user')
        ->name('mytasks.details.destroy');

    Route::patch('/my-tasks/details/{detail}/move', [WorkOrderSubtaskController::class, 'move'])
        ->middleware('role:admin,user')
        ->name('mytasks.details.move');

    Route::post('/my-tasks/lists', [MyTaskController::class, 'storeList'])
        ->name('mytasks.lists.store');

    Route::patch('/my-tasks/lists/{list}', [MyTaskController::class, 'toggleList'])
        ->name('mytasks.lists.toggle');

    Route::patch('/my-tasks/lists/{list}/name', [MyTaskController::class, 'updateList'])
        ->name('mytasks.lists.update');

    Route::patch('/my-tasks/lists/{list}/archive', [MyTaskController::class, 'archiveList'])
        ->name('mytasks.lists.archive');

    Route::patch('/my-tasks/lists/{list}/restore', [MyTaskController::class, 'restoreList'])
        ->name('mytasks.lists.restore');

    Route::delete('/my-tasks/lists/{list}', [MyTaskController::class, 'destroyList'])
        ->name('mytasks.lists.destroy');

    Route::post('/my-tasks/lists/{list}/attachments', [MyTaskController::class, 'storeListAttachments'])
        ->name('mytasks.lists.attachments.store');

    Route::delete('/my-tasks/lists/{list}/attachments/{attachment}', [MyTaskController::class, 'destroyListAttachment'])
        ->name('mytasks.lists.attachments.destroy');

    Route::post('/my-tasks/lists/{list}/task-requests', [ProjectTaskRequestController::class, 'store'])
        ->middleware('throttle:'.WorkOrderListTaskRequest::SUBMIT_RATE_LIMITER)
        ->name('mytasks.lists.task-requests.store');

    /*
     * แชร์งาน
     *
     * viewer ถูกกันสองชั้น: middleware ที่นี่ และ WorkOrderSharePolicy อีกชั้น
     * เพราะ viewer เป็นผู้ร่วมงานไม่ได้อยู่แล้ว จึงไม่มีอะไรให้ทำในหน้านี้
     */
    Route::prefix('shared-tasks')->name('shares.')->middleware('role:admin,user')->group(function () {
        Route::get('/', [WorkOrderShareController::class, 'index'])->name('index');
        Route::post('/tasks/{id}', [WorkOrderShareController::class, 'store'])->name('store');
        Route::delete('/{share}', [WorkOrderShareController::class, 'destroy'])->name('destroy');
        Route::post('/{share}/requests', [WorkOrderShareRequestController::class, 'store'])->name('requests.store');
        Route::patch('/requests/{shareRequest}/approve', [WorkOrderShareRequestController::class, 'approve'])
            ->name('requests.approve');
        Route::patch('/requests/{shareRequest}/reject', [WorkOrderShareRequestController::class, 'reject'])
            ->name('requests.reject');
    });

    Route::patch('/my-tasks/{job_id}/complete', [MyTaskController::class, 'toggleComplete'])
        ->name('mytasks.complete');

    Route::delete('/my-tasks/{job_id}', [MyTaskController::class, 'destroy'])
        ->name('mytasks.destroy');

    Route::match(['post', 'patch'], '/my-tasks/{job_id}/due-date', [MyTaskController::class, 'updateDueDate'])
        ->name('mytasks.updateDueDate');

    Route::get('/my-tasks', [MyTaskController::class, 'index'])
        ->name('mytasks.index');

    // บันทึกงานประจำวัน — งานปฏิบัติการรายวัน (งานประจำ / งานนอกสถานที่)
    // แยกจากบอร์ดโปรเจกต์โดยตั้งใจ เพื่อไม่ให้ตัวเลข KPI ของโปรเจกต์เพี้ยน
    // viewer ถูกกันสองชั้น: ที่ route นี้ และในทุก ability ของ WorkLogPolicy
    Route::prefix('daily-logs')->name('daily-logs.')->middleware('role:admin,user')->group(function (): void {
        Route::get('/', [WorkLogController::class, 'index'])->name('index');
        Route::get('/routine-status', [WorkLogController::class, 'routineStatus'])->name('routine-status');

        /*
         * ตรวจเช็กคอมพิวเตอร์ประจำวัน — ผังห้อง Call Center แบบกดได้
         *
         * ประกาศไว้ก่อน route ที่รับ {workLog} เพื่อให้ "computer-check" ถูกอ่าน
         * เป็นเส้นทางคงที่เสมอ ไม่ใช่ค่าของพารามิเตอร์
         *
         * สิทธิ์ถูกบังคับที่ ComputerCheckSessionPolicy ทีละใบ ส่วน role:admin,user
         * ของกลุ่มด้านนอกเป็นการกัน viewer ชั้นที่สอง ไม่ใช่แหล่งความจริงของสิทธิ์
         */
        Route::prefix('computer-check')->name('computer-check.')->group(function (): void {
            Route::get('/', [ComputerCheckController::class, 'index'])->name('index');
            Route::post('/', [ComputerCheckController::class, 'store'])->name('store');
            Route::patch('/{session}/workstations/{workstation}', [ComputerCheckController::class, 'saveResult'])
                ->name('results.update');
            Route::post('/{session}/mark-normal', [ComputerCheckController::class, 'markNormal'])
                ->name('mark-normal');
            Route::post('/{session}/complete', [ComputerCheckController::class, 'complete'])
                ->name('complete');
            // แบบตรวจ A4 — อ่านอย่างเดียว เปิดได้ทั้งแบบเต็มหน้าและฝังใน iframe
            Route::get('/{session}/report', [ComputerCheckController::class, 'report'])->name('report');
        });

        Route::post('/', [WorkLogController::class, 'store'])->name('store');
        Route::patch('/{workLog}', [WorkLogController::class, 'update'])->name('update');
        Route::delete('/{workLog}', [WorkLogController::class, 'destroy'])->name('destroy');

        // ยืนยันว่าทำเสร็จแล้ว / ย้ายกลับไปค้าง — เส้นทางปิดงานที่ไม่ต้องจับเวลา
        Route::post('/{workLog}/complete', [WorkLogController::class, 'complete'])->name('complete');
        Route::post('/{workLog}/start', [WorkLogController::class, 'start'])->name('start');
        Route::post('/{workLog}/skip', [WorkLogController::class, 'skip'])->name('skip');

        Route::post('/{workLog}/attachments', [WorkLogAttachmentController::class, 'store'])
            ->name('attachments.store');
        Route::delete('/{workLog}/attachments/{attachment}', [WorkLogAttachmentController::class, 'destroy'])
            ->name('attachments.destroy');

        // แม่แบบงานประจำ — เป็นการตั้งค่าส่วนตัว ไม่ใช่ข้อมูลผลงานที่หัวหน้าต้องเห็น
        Route::get('/routines', [WorkLogTemplateController::class, 'index'])->name('routines.index');
        Route::post('/routines', [WorkLogTemplateController::class, 'store'])->name('routines.store');

        // ระบุเหตุผลที่ไม่ได้ทำงานประจำของวันที่ผ่านมา — ทางเดียวที่วันย้อนหลัง
        // จะมีรายการเกิดขึ้นได้ และเกิดในสถานะ "ไม่ได้ทำ" เสมอ ไม่ใช่ "รอเริ่ม"
        // จึงอยู่ที่ WorkLogController เพราะสิ่งที่สร้างคือบันทึกงาน ไม่ใช่แม่แบบ
        Route::patch('/routines/{template}', [WorkLogTemplateController::class, 'update'])->name('routines.update');
        Route::delete('/routines/{template}', [WorkLogTemplateController::class, 'destroy'])->name('routines.destroy');
    });

    // กระดานไอเดีย (Workspace) — พื้นที่วาดเปล่าแบบไวท์บอร์ดของแต่ละแผนก
    //
    // route ที่เป็นการ "อ่าน" ตั้งใจไม่ใส่ role middleware เพื่อให้ viewer เข้าถึงได้
    // แล้วให้ WorkspaceBoardPolicy เป็นผู้ตัดสินทีละกระดาน (viewer เห็นเฉพาะกระดาน
    // ที่ตั้งเป็น "ทั้งองค์กร") ส่วน role:admin,user บน route ที่เขียนข้อมูลเป็น
    // การกันสองชั้น ไม่ใช่แหล่งความจริงของสิทธิ์
    Route::prefix('workspace')->name('workspace.')->group(function (): void {
        Route::get('/', [WorkspaceBoardController::class, 'index'])->name('index');
        Route::get('/departments/{department}', [WorkspaceBoardController::class, 'department'])
            ->name('department');
        Route::get('/boards/{board}', [WorkspaceBoardController::class, 'show'])
            ->name('boards.show');

        // อ่านเนื้อหาผืนผ้าใบ — ใช้สิทธิ์ view เพราะคนที่ดูอย่างเดียวก็ต้องเห็นภาพวาด
        Route::get('/boards/{board}/document', [WorkspaceBoardDocumentController::class, 'show'])
            ->middleware('throttle:90,1,workspace-document-read:')
            ->name('boards.document');

        Route::middleware('role:admin,user')->group(function (): void {
            Route::post('/boards', [WorkspaceBoardController::class, 'store'])->name('boards.store');
            Route::patch('/boards/{board}', [WorkspaceBoardController::class, 'update'])->name('boards.update');
            Route::delete('/boards/{board}', [WorkspaceBoardController::class, 'destroy'])->name('boards.destroy');

            // บันทึกอัตโนมัติ — ใช้สิทธิ์ update ซึ่งเท่ากับ "วาดบนกระดานนี้ได้"
            Route::put('/boards/{board}/document', [WorkspaceBoardDocumentController::class, 'update'])
                ->middleware('throttle:120,1,workspace-document-write:')
                ->name('boards.document.save');

            Route::post('/boards/{board}/attachments', [WorkspaceBoardAttachmentController::class, 'store'])
                ->middleware('throttle:20,1,workspace-images:')
                ->name('boards.attachments.store');
            Route::delete('/boards/{board}/attachments/{attachment}', [WorkspaceBoardAttachmentController::class, 'destroy'])
                ->name('boards.attachments.destroy');
        });
    });

    // งานที่ใช้ร่วมกันระหว่าง Admin และ User
    // การสร้างและแก้รายละเอียดจำกัด role ที่ระดับ route ส่วนสิทธิ์รายงานตรวจซ้ำใน Policy
    Route::post('/tasks', [TaskController::class, 'store'])
        ->middleware('role:admin,user')
        ->name('tasks.store');

    Route::patch('/tasks/{id}/details', [TaskController::class, 'updateDetails'])
        ->middleware('role:admin,user')
        ->name('tasks.details.update');

    Route::patch('/tasks/{id}/schedule', [TaskController::class, 'updateSchedule'])
        ->middleware('role:admin,user')
        ->name('tasks.schedule.update');

    Route::patch('/tasks/{id}/status', [TaskStatusController::class, 'updateStatus'])
        ->name('tasks.updateStatus');

    Route::post('/tasks/{id}/attachments', [TaskAttachmentController::class, 'uploadAttachments'])
        ->name('tasks.attachments.store');

    Route::delete('/tasks/{id}/attachments/{attachment}', [TaskAttachmentController::class, 'destroyAttachment'])
        ->name('tasks.attachments.destroy');

    Route::post('/tasks/{id}/collaborators', [TaskCollaboratorController::class, 'addCollaborators'])
        ->name('tasks.collaborators.store');

    Route::delete('/tasks/{id}/collaborators/{user}', [TaskCollaboratorController::class, 'removeCollaborator'])
        ->name('tasks.collaborators.destroy');

    Route::get('/tasks/{task}/timeline', [TaskCommentController::class, 'timeline'])->name('tasks.timeline');
    Route::get('/tasks/{task}/comments', [TaskCommentController::class, 'index'])->name('tasks.comments.index');
    Route::post('/tasks/{task}/comments', [TaskCommentController::class, 'store'])->name('tasks.comments.store');
    Route::post('/tasks/{task}/comments/read', [TaskCommentController::class, 'markRead'])->name('tasks.comments.read');
    Route::post('/tasks/{task}/comments/{comment}/pin', [TaskCommentController::class, 'pin'])->name('tasks.comments.pin');
    Route::post('/tasks/{task}/comments/{comment}/unpin', [TaskCommentController::class, 'unpin'])->name('tasks.comments.unpin');

    // ช่องค้นหางานและโปรเจกต์บน Topbar — ขอบเขตตามสิทธิ์อยู่ใน GlobalSearchService
    // หน้าเว็บหน่วงการพิมพ์ ~300ms แล้วยกเลิกคำขอเก่า เพดานนี้กันการยิงตรงจากที่อื่น
    Route::get('/search', GlobalSearchController::class)
        ->middleware('throttle:60,1')
        ->name('search');

    Route::get('/realtime/sync', RealtimeSyncController::class)
        ->middleware('throttle:120,1')
        ->name('realtime.sync');

    Route::post('/tasks/{id}/delete-request', [TaskController::class, 'requestDelete'])
        ->name('tasks.deleteRequest.store');

    Route::get('/tasks/{id}', [TaskController::class, 'show'])
        ->name('tasks.show');

    // การแจ้งเตือนของผู้ใช้ปัจจุบัน
    Route::get('/notifications', [NotificationController::class, 'index'])->name('notifications.index');
    Route::get('/notifications/{notification}/open', [NotificationController::class, 'open'])->name('notifications.open');
    Route::patch('/notifications/{notification}/read', [NotificationController::class, 'read'])->name('notifications.read');
    Route::patch('/notifications/{notification}/unread', [NotificationController::class, 'unread'])->name('notifications.unread');
    Route::post('/notifications/read-all', [NotificationController::class, 'readAll'])->name('notifications.read-all');
    Route::delete('/notifications/read', [NotificationController::class, 'destroyRead'])->name('notifications.destroy-read');
    Route::delete('/notifications/{notification}', [NotificationController::class, 'destroy'])->name('notifications.destroy');

    // สรุปประจำวัน (Daily Brief) — พนักงานและหัวหน้าแผนกเท่านั้น admin/viewer ไม่มีสรุปนี้
    Route::post('/daily-brief/acknowledge', [DailyBriefController::class, 'acknowledge'])
        ->middleware('role:user')
        ->name('daily-brief.acknowledge');

    /*
     * Smart Ticket ของผู้ใช้ภายใน — role:admin,user กัน viewer ชั้นแรก
     * ส่วน TicketPolicy เป็นผู้ตัดสินจริง (controller และ Form Request เรียกทุก action)
     * รายการ หน้ารายละเอียด และการดำเนินงานของทีม IT เพิ่มใน Phase 3
     */
    Route::prefix('tickets')->name('tickets.')->middleware(['role:admin,user', 'tickets.installed'])->group(function (): void {
        Route::get('/', [TicketController::class, 'index'])->name('index');
        // ประกาศก่อน /{ticket} เพื่อไม่ให้ "create" ถูกอ่านเป็นรหัส Ticket
        Route::get('/create', [TicketController::class, 'create'])->name('create');
        Route::post('/', [TicketController::class, 'store'])
            ->middleware('throttle:'.TicketSubmissionGuard::RATE_LIMITER)
            ->name('store');
        Route::get('/{ticket}', [TicketController::class, 'show'])->name('show');
        Route::get('/{ticket}/preview', [TicketController::class, 'preview'])->name('preview');

        Route::post('/{ticket}/participants', [TicketParticipantController::class, 'store'])->name('participants.store');
        Route::delete('/{ticket}/participants', [TicketParticipantController::class, 'destroy'])->name('participants.destroy');
        Route::patch('/{ticket}/coordinator', [TicketParticipantController::class, 'coordinator'])->name('coordinator.update');
        Route::patch('/{ticket}/status', [TicketStatusController::class, 'update'])->name('status.update');
        Route::post('/{ticket}/notes', [TicketNoteController::class, 'store'])
            ->middleware('throttle:30,1')
            ->name('notes.store');
    });

    // ตั้งค่า Smart Ticket — middleware admin เป็นชั้นแรก TicketPolicy::manageSettings ตัดสินจริง
    Route::prefix('admin/tickets')->name('admin.tickets.')->middleware(['admin', 'tickets.installed'])->group(function (): void {
        Route::get('/', [TicketSettingsController::class, 'index'])->name('index');
        Route::patch('/departments/{department}', [TicketSettingsController::class, 'updateDepartment'])->name('departments.update');
        Route::post('/agents', [TicketSettingsController::class, 'storeAgent'])->name('agents.store');
        Route::put('/agents/{user}', [TicketSettingsController::class, 'updateAgent'])->name('agents.update');
        Route::post('/locations', [TicketSettingsController::class, 'storeLocation'])->name('locations.store');
        Route::patch('/locations/{location}', [TicketSettingsController::class, 'updateLocation'])->name('locations.update');
    });

    /*
     * ชุมชน (Social Community) — ฟีดส่วนกลางของพนักงานทุกแผนก ทุกบทบาทที่เข้าสู่ระบบได้ใช้งาน
     * จึงไม่มี middleware role ที่นี่ สิทธิ์แก้ไข/ลบ (เจ้าของ และ admin สำหรับการลบ) อยู่ที่
     * SocialPostPolicy / SocialCommentPolicy เพดานการโพสต์/ความคิดเห็น/ถูกใจอยู่ที่ AppServiceProvider
     */
    Route::prefix('social')->name('social.')->group(function (): void {
        Route::get('/', [SocialFeedController::class, 'index'])->name('index');
        Route::get('/posts', [SocialFeedController::class, 'posts'])->name('posts.index');
        Route::post('/posts', [SocialPostController::class, 'store'])
            ->middleware('throttle:social-posts')
            ->name('posts.store');
        Route::patch('/posts/{post}', [SocialPostController::class, 'update'])
            ->middleware('throttle:social-posts')
            ->name('posts.update');
        Route::delete('/posts/{post}', [SocialPostController::class, 'destroy'])->name('posts.destroy');

        Route::middleware('throttle:social-likes')->group(function (): void {
            Route::put('/posts/{post}/like', [SocialPostLikeController::class, 'store'])->name('posts.like.store');
            Route::delete('/posts/{post}/like', [SocialPostLikeController::class, 'destroy'])->name('posts.like.destroy');
        });

        Route::get('/posts/{post}/comments', [SocialCommentController::class, 'index'])->name('posts.comments.index');
        Route::post('/posts/{post}/comments', [SocialCommentController::class, 'store'])
            ->middleware('throttle:social-comments')
            ->name('posts.comments.store');
        Route::patch('/comments/{comment}', [SocialCommentController::class, 'update'])
            ->middleware('throttle:social-comments')
            ->name('comments.update');
        Route::delete('/comments/{comment}', [SocialCommentController::class, 'destroy'])->name('comments.destroy');
    });

    // ศูนย์ประกาศของหัวหน้าแผนก — role:user กัน admin/viewer ชั้นแรก
    // ส่วน AnnouncementPolicy เป็นผู้ตัดสินจริงว่าต้องเป็นหัวหน้าและเป็นเจ้าของประกาศ
    Route::prefix('announcements')->name('announcements.')->middleware('role:user')->group(function (): void {
        Route::get('/', [AnnouncementController::class, 'index'])->name('index');
        Route::post('/', [AnnouncementController::class, 'store'])->name('store');
        Route::patch('/{announcement}', [AnnouncementController::class, 'update'])->name('update');
        Route::delete('/{announcement}', [AnnouncementController::class, 'destroy'])->name('destroy');
    });
});
