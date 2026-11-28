# Smart Goals — Bandwidth & Rendering Optimization

วันที่ตรวจ: 29 พฤศจิกายน 2026 (Asia/Bangkok) · Repository `Phunkorn/Smart_Goal` · Branch `main`

Baseline ของ audit เดิม: `644a4e9952be6cfa117f1da00d8e11ea8ea05c0d`

HEAD ณ รอบตรวจ regression: `72d0e6e29b1c49ca196094be489029677fecd889` บน `main` (ผู้ใช้ commit ผลรอบก่อนแล้ว) งานแก้ regression รอบนี้ยังไม่ commit, push หรือ deploy

## 1. Executive Summary

แก้จุดที่พิสูจน์ได้จาก source และการทดสอบ: แชทสร้าง image elements ของประวัติเดิมซ้ำ, GET ประวัติค้างซ้อนเมื่อเปิดงานเดิมเร็ว, notification/routine badge เขียน DOM ทั้งที่ค่าเดิม, Ticket แทน region ที่เหมือนเดิม และ realtime โหลด relation ของเนื้อความ/ไฟล์แนบที่ไม่ได้ใช้สร้าง receipts

Chromium fixture 100 ข้อความ + 10 รายการรูปแนบ + avatar URL เดียว: เพิ่ม 10 ข้อความแล้วสร้าง image elements จาก 1,155 เหลือ 10 ตัว; เปิดงานเดิม 5 ครั้งติดกัน GET ประวัติจาก 5 เหลือ 1 และ response body จาก 149,930 เหลือ 29,986 bytes (ลด 80% เฉพาะ scenario นี้) ไม่มีการเพิ่ม polling interval

**ไม่ได้พิสูจน์ว่าลด profile-media bandwidth ได้ 80–95% จาก HEAD นี้**: ใน warm browser scenario ทั้งก่อนและหลังไม่เกิด media request ใหม่ Chromium reuse รูปภายใน document ได้อยู่แล้ว จึงมีผลลด DOM แต่ media bytes ในช่วงนั้นเท่ากัน ค่าลด bandwidth ทั้ง production ยังสรุปไม่ได้จากข้อมูลที่มี

ข้อมูล Webalizer 1–28 พฤศจิกายน (12.72 GiB, 823,770 requests, profile images ประมาณ 88%) เป็นข้อมูลที่ผู้ใช้ให้ ยังไม่ได้รับ raw access log/HAR หรือ response headers จาก production เพื่อจับคู่เวอร์ชัน deployment จึงใช้จัดลำดับความสำคัญ ไม่ใช้ยืนยัน root cause ย้อนหลัง

## 2. Root Causes ที่ตรวจสอบแล้ว

ตำแหน่งก่อนแก้อ้างอิง HEAD; ตำแหน่งปัจจุบันอยู่ใน working tree

| จุด | หลักฐานก่อนแก้ | ผลและวิธีแก้ |
|---|---|---|
| `resources/js/pages/mytasks/task-timeline.js:226` ที่ HEAD | `items.innerHTML = ...` ทุกครั้งที่ render | เปลี่ยนเป็น `task-timeline-renderer.js` จับคู่ comment ID และเก็บ avatar, bubble, attachment, reader เดิมเมื่อข้อมูลไม่เปลี่ยน |
| `task-timeline.js` เดิม `patchReceipts` | ลบ reader row แล้วแทรกทั้งแถวใหม่ | อ่านรายการที่เปลี่ยนตามเดิม แล้วใช้ renderer เดียวกันเก็บ reader img ตาม user ID |
| `task-timeline.js:291` ปัจจุบัน | ทุกการเปิด/เลือกแท็บเริ่ม GET ใหม่ระหว่างคำขอเดิมค้าง | รวมเฉพาะคำขอ task และ revision เดียวกัน; เก็บเจตนา mark-read; revision เปลี่ยนยังขอข้อมูลใหม่ |
| `resources/js/components/realtime-sync.js:21` | กำหนด textContent/hidden ทุก payload รวมไม่มี event | ตรวจค่าก่อนเขียน รวม cursor attribute; idle 10 payload จาก 30 เป็น 0 mutation ใน browser fixture |
| `resources/js/components/routine-topbar.js:23` | ตัวเลข attention ถูกเขียนทุก response | ตรวจค่าก่อนเขียน; pending/refresh queue และช่วงเวลาเดิม |
| `resources/js/mytasks-task-modal.js:116` | สร้าง assignee img ใหม่เมื่อเปิด workspace | ใช้ img ที่ URL ตรงกันและ fallback icon เดิม |
| `resources/js/pages/tickets/desk.js:34`, `reporter.js:38` | แทน region ทั้งก้อนแม้ HTML เท่าเดิม | `isEqualNode` ก่อน replace; การเปลี่ยนข้อมูลจริงยังแทนตามเดิม |
| `app/Http/Controllers/RealtimeSyncController.php:24` | eager-load `updates.user`, `updates.attachments`, เนื้อความเต็ม | เลือกเฉพาะ `id,work_order_id,user_id,is_comment`; receipts/permission/API response เดิม |
| `public/.htaccess:3` | กฎ cache ใน repository ครอบ artwork แต่ไม่ระบุ CSS/JS/fonts | เพิ่มชนิด fingerprinted assets ในกฎเดิม; gzip เฉพาะ fingerprinted CSS/JS |

ไม่ยืนยันว่าการสร้าง img ซ้ำทุกครั้งทำให้ส่งไฟล์ซ้ำ: browser benchmark แสดงชัดว่าใน Chromium รอบนี้ warm media transfer เป็นศูนย์ทั้งสองเวอร์ชัน

## 3. Full System Audit Coverage

| ขอบเขต | Source of truth / ผลตรวจ |
|---|---|
| My Tasks, table, board, subtask, assignment | `resources/js/pages/mytasks/table-kanban.js`, `task-state.js`, `task-details.js`, `mytasks-task-modal.js`: card เดิมอัปเดตตาม task; `ensureCardFor` มี pending set; ไม่เปลี่ยน filter/search/reorder/workflow |
| Chat/reply/mention/pin/read/history | `task-timeline.js`, `task-comments-model.js`, `TaskCommentController`, `TaskCommentPresenter`, `TaskCommentService`: แก้ renderer และ pending history; เก็บ task ID/revision guards และสิทธิ์เดิม |
| Task/project attachments | `MediaController`, `ProtectedMedia`, `attachment-store.js`, `attachment-download.js`: URL download ไม่ได้ fetch เอกสารล่วงหน้า; policy authorization ก่อน file response; คง `private, no-store` |
| Work Board user/admin | `DepartmentWorkBoardQuery`, `work-board/department.js:27`: init guard; Spotlight ขอเมื่อเปิด, AbortController + request ID กันสลับสมาชิก; ปิดแล้วทิ้งข้อมูล ไม่เพิ่ม persistent preview cache |
| Cover/static/animated frame | `ProfileAppearance`, `settings/appearance.js:4`, `profile-frames.js:1`: cover URL เท่าเดิมไม่สร้าง img ใหม่; lazy frame module/gallery และ IntersectionObserver มีอยู่แล้ว; src ของ frame ตรวจความเท่าก่อนกำหนด; reduced motion ใช้ poster ตามเดิม |
| Topbar/settings | คงงานถอดกรอบเฉพาะ topbar ที่ผู้ใช้สั่งในรอบก่อน; ไม่มีการลบ catalog/frame component; settings modal โหลด appearance/gallery ภายหลังตามเดิม |
| Social Community | `social/feed.js:77`, `social/comments.js:61`, `SocialPostPolicy`: pending guard/pagination, dedup ID, lazy comments, แก้เฉพาะ comment จาก action; ไม่เพิ่ม cache ของ protected post media |
| Daily Logs | `WorkLogController:53`, `daily-logs/index.js:366`, `timeline.js`: live fingerprint ก่อนโหลด cards, pending/expired guards, card reconciliation เดิม; แก้เฉพาะ topbar counter |
| Workspace | `workspace/renderer.js:36`, `attachments.js`, `WorkspaceBoardPolicy`: keyed elements + signature และการสร้าง SVG image เดิม; upload/download ผ่าน endpoint ตรวจสิทธิ์ ไม่แก้ระบบวาด |
| Smart Ticket | `tickets/desk.js`, `reporter.js`, `detail.js`, `ticket-alert.js`, `TicketPolicy`: คง 15 วินาที/notification triggers/เสียง; หลีกเลี่ยง replace region ที่เท่ากัน |
| Notification/realtime | `realtime-sync.js`, `NotificationService`, `RealtimeSyncController`: init/pending guards เดิม, cursor/has_more/event dedup เดิม; payload contract ไม่เปลี่ยน; query เฉพาะ receipts เบาลง |
| CSS/JS/fonts/icons | Vite entry/import เดิม; CDN versions/font weights ไม่เปลี่ยนเพื่อรักษาหน้าตา; ไม่ย้าย dependencies หรือเพิ่ม framework; explicit cache ขยายเฉพาะ fingerprinted assets |

ตารางนี้แยก **source audit + regression tests** จาก browser benchmark: ไม่ได้อ้างว่าเปิดทุก production page ด้วย browser หรือทำทุก workflow ผ่าน UI จริง

## 4. Duplicate Requests ที่กำจัด

- GET history ของ task เดียวกันที่ revision เท่ากันและยังค้างอยู่: 5 → 1 ใน rapid-open fixture
- ยังคง GET เมื่อเปิดใหม่ภายหลังคำขอเดิมจบ เพื่อ reconcile ข้อมูลที่พลาดระหว่างปิด modal
- `/timeline` และ `/comments` ยังแยกกัน: endpoint แรกให้ activity/legacy updates ส่วน endpoint หลังมี read-through/unread reconciliation การตัดตัวใดตัวหนึ่งโดยไม่มีสัญญาข้อมูลเทียบเท่าจะเปลี่ยนพฤติกรรม
- ไม่ลดจำนวน `/realtime/sync`, routine polling หรือ mark-read ที่จำเป็น
- ไม่อ้างว่ากำจัด media download ซ้ำที่ browser ไม่ได้ส่งจริงใน baseline

## 5. DOM Rendering

ใช้ renderer เฉพาะ timeline ของ My Tasks ภายใต้ `.task-timeline-*` ไม่เพิ่ม frontend framework หรือ Vite entry ไฟล์ใหม่ import จาก `task-timeline.js` ซึ่งอยู่ใต้ entry หน้าเดิม

State เป็น WeakMap ของ container; ใช้ task/tab เป็น context, comment ID เป็น key, activity ที่ไม่มี ID ใช้ index ภายใน context; template ใช้ markup ที่ escape แล้วจาก renderer เดิม เก็บ image node เมื่อ src เดิม ไม่ย้ายรูปเดิมไป cache นอก DOM ไม่เก็บข้อมูลผู้ใช้ใน localStorage

กรณีเปลี่ยน pin/note/readers จะ patch เฉพาะ attributes/text/children ที่ต่าง รักษา avatar และรูปแนบที่ตรงกัน รวม reader avatar ตาม user ID ข้ามงานหรือแท็บล้าง context เพื่อไม่แสดงข้อมูลข้าม task

Mutation count เป็นจำนวน MutationObserver records ไม่ใช่จำนวน DOM nodes จึงต้องอ่านควบคู่กับ addedImages: cold render แบบ incremental มี records มากขึ้นจาก 61 เป็น 159 แต่ image additions ลดจาก 220 เป็น 110 ไม่สรุปว่าทุก metric ลดลง

## 6. Before / After Metrics

Raw results: [before](bandwidth-before.json), [after](bandwidth-after.json), [query plan](bandwidth-query-plan.json), [Laravel HTTP](bandwidth-laravel-http.json), [Apache](bandwidth-apache.json), [real-page browser QA](bandwidth-pages.json)

Chromium 158 headless บน loopback ใช้ source ที่ HEAD ผ่าน `git show` สำหรับ baseline และ working tree สำหรับ after ไม่ checkout/revert ไฟล์ผู้ใช้ Fixture 100 comments, 10 attachment records, avatar URL เดียว ใช้ไฟล์ WebP เดิมเป็น test bytes โดยไม่แก้ไฟล์; native lazy loading ดาวน์โหลด 9 จาก 10 รูปตาม viewport ในรอบนี้

| Scenario / metric | Before | After |
|---|---:|---:|
| Cold: media requests / body bytes | 10 / 173,840 | 10 / 173,840 |
| Cold: image additions | 220 | 110 |
| Warm: image additions สำหรับ 10 ข้อความใหม่ | 1,155 | 10 |
| Warm: avatar แรกเป็น DOM node เดิม | ไม่ใช่ | ใช่ |
| Warm: dispatch time รวม 10 events (ms) | 262.6 | 36.3 |
| Warm: media requests / body bytes | 0 / 0 | 0 / 0 |
| Idle: 10 empty realtime payloads / DOM mutations | 30 | 0 |
| Reopen: image additions | 240 | 0 |
| Rapid-open 5 ครั้ง: API requests | 5 | 1 |
| Rapid-open: API response body bytes | 149,930 | 29,986 |
| Explicit avatar revalidation: HTTP 304 / body bytes | 1 / 0 | 1 / 0 |
| Browser JavaScript exceptions | 0 | 0 |
| Receipt query plan / 100 comments: query count | 6 | 4 |
| Receipt query plan: loaded model attribute JSON bytes | 222,393 | 5,793 |
| Receipt query plan: elapsed ms (หนึ่งตัวอย่าง) | 10.7998 | 3.5743 |

Query-plan bytes เป็นขนาดข้อมูล model ใน PHP ที่ serialize เพื่อวัด fixture ไม่ใช่ network payload หรือ DB wire bytes; receipts ก่อน–หลังเท่ากัน การลด query ไม่ได้เปลี่ยน response contract

Timing เป็นตัวอย่างบนเครื่องนี้ ไม่ใช่ SLA; `elapsedMs` ของ browser มีเวลารอ settle โดยเจตนา ใช้ `dispatchMs` ประเมินงาน synchronous; heapBytes ใน raw JSON เป็น snapshot ที่ GC มีผล จึงไม่ใช้สรุป memory leak หรือเปอร์เซ็นต์ memory improvement

## 7. Bandwidth Reduction Percentage

- Rapid-open history payload: `(149930 - 29986) / 149930` = **80%**
- Warm profile/comment media เทียบ HEAD: **ไม่มี measured reduction** (ทั้งคู่ 0 bytes ไม่หารด้วยศูนย์)
- 25 Laravel clients: cold profile bodies 434,600 bytes; conditional requests 0 bytes = ไม่ส่งเนื้อภาพซ้ำทั้งหมดในรอบ conditional แต่เป็น **พฤติกรรม cache ที่มีอยู่แล้วใน HEAD** ไม่ใช่ 100% improvement จาก patch นี้
- Local Apache layout CSS: 69,343 → 12,550 bytes เมื่อ gzip (**81.90%** ของ response body ใน static-asset test); ไม่ใช่ขนาดภาพและไม่ใช่ผลทั้งระบบ
- เปอร์เซ็นต์ลด bandwidth production หรือ profile media 80–95%: **ยังพิสูจน์ไม่ได้** ต้องเทียบ access logs/HAR บน deployment ที่ตรวจรับแล้ว

## 8. Profile Media Cache Behavior

ไม่เปลี่ยน `MediaController.php:41` หรือ `ProtectedMedia`: ใช้ content ETag แล้วผูกกับ path + authenticated account ID + session ID, `private, no-cache, must-revalidate`, middleware auth/active/password ก่อน controller และ 304 ตรวจ If-None-Match หลังสิทธิ์ผ่าน URL avatar ไม่มี timestamp busting; path/bytes ใหม่เปลี่ยน validator; การลบรูปตอบ 404; date-only validator ไม่อนุญาต 304 แทน account/session identity

ETag ใช้ content hash จึงอ่านไฟล์เพื่อคำนวณทุก revalidation (O(file size) disk I/O + hash CPU) ไม่เพิ่ม metadata-only memoization เพราะจะพลาดไฟล์ที่เปลี่ยน bytes แต่ size/mtime เท่าเดิม ซึ่ง regression test ครอบอยู่ ไม่เพิ่ม schema หรือ sidecar cache ที่ต้อง invalidate แยก

HTTP ผ่าน Laravel จริง: สร้าง DB SQLite, sessions, views, logs และสำเนาภาพไว้ใต้ temp; 25 บัญชี (admin/viewer/head/member) ใช้ cookie jar แยกกัน ทั้ง 25 cold requests ได้ 200, ทั้ง 25 conditional requests ได้ 304/0 body bytes; นำ validator คนละบัญชีมาใช้ได้ 200 พร้อม validator ใหม่ 75 realtime requests ได้ 200 ทุกคำขอ

Median TTFB ใน raw result เป็นเวลารวมคิว PHP development server ที่ serialize requests ไม่ใช่การทดสอบ capacity ของ DirectAdmin ไม่ใช้ความเร็ว warm/cold นี้สรุปประสิทธิภาพ hosting

## 9. Comment & Attachment Performance

รักษา draft/reply/selected uploads/scroll guards เดิม; incoming comment dedup ด้วย ID; request/response ผูก task ID และ revision; pending history ที่ shared request ยังส่งเจตนาอ่านต่อหลังข้อมูลมา ทั้งการส่งข้อความ/ปักหมุด/realtime ที่เปลี่ยน revision จะไม่ถูก GET เก่าทับ

ไฟล์เอกสารไม่ fetch จนเลือกเปิด/download; image preview/full-size และ download endpoint เดิม; ไม่เปลี่ยนชื่อไฟล์ MIME การรองรับ PNG/JPEG/WebP หรือ protected attachment headers ทุกชนิด รูปแนบใน timeline ยังคง lazy loading

Browser fixture วัด WebP; MIME/PNG/JPEG/upload/download ตรวจผ่าน PHP regression suite ไม่ได้วัด browser transfer แยกทุกนามสกุล

## 10. Work Board & Animated Frames

คง artwork, animation, cover layout, member-card dimensions, IntersectionObserver visibility, reduced-motion poster และ gallery lazy import ตามเดิม ไม่สร้าง URL ใหม่หรือ cache ส่วนบุคคล ไม่มีการโหลด frame catalog เพิ่ม

Real-page QA ในฐานทดสอบที่ seed catalog แล้ว: static `tech-armor` และ animated `space-cat` แสดงในหน้าทีม; รอ settings initialization และ overlay readiness ก่อนตรวจ (fixed delay อย่างเดียวจับภาพเร็วเกินไปได้) ตรวจ animated img โหลดสำเร็จจริงก่อนเปลี่ยน `prefers-reduced-motion: reduce` และยืนยันว่า URL เปลี่ยนเป็น poster ไม่ใช่ animation ไม่มี broken avatar/frame หรือ JS exception รายละเอียดใน `bandwidth-pages.json`

**ข้อกำหนด Topbar ขัดกัน:** คำสั่งรอบก่อนให้ถอดกรอบเฉพาะ topbar และมี diff ดังกล่าวอยู่ก่อนเริ่ม audit; เอกสารรอบนี้บอกให้รักษากรอบบน topbar ได้ถามเพื่อยืนยันแล้ว ระหว่างไม่มีคำตอบจึงรักษาผลแก้รอบก่อน (avatar ไม่มีกรอบ) ไม่ restore ทับงานนั้น กรอบส่วนอื่นยังทำงาน การตรวจรับต้องยืนยันข้อนี้ก่อนถือว่า acceptance ของ topbar ตรงกัน

## 11. Security & Permissions

ใช้ tests ของ `ProtectedMediaAuthorizationTest`, `ProfileAppearanceTest`, `TaskCommentReadReceiptTest`, `TaskCommentImageTest`, `TaskAuthorizationTest`, `WorkspaceMediaAuthorizationTest`, Social และ Tickets policies ครอบ unauthorized/outsider/viewer/disabled/password-setup, cross-account/session ETag, session regeneration, guest/expired access, upload replacement/deletion และ conditional request ที่ไม่มีสิทธิ์

ไฟล์แนบยัง `private, no-store`; ไม่เพิ่ม max-age ให้ protected media; ไม่เปลี่ยน route/middleware/policy; ไม่เพิ่ม public URL ของ avatar/cover; ไม่เพิ่ม persistent image cache; static immutable header จำกัด URI `/build/assets/` และชื่อมี fingerprint

gzip เปิดเฉพาะ fingerprinted public CSS/JS ไม่เปิด gzip ใหม่ให้ authenticated HTML/JSON, uploads หรือ binary attachments เพื่อลดขอบเขตการเปลี่ยนแปลงด้าน security dynamic compression ของ hosting เดิมต้องตรวจที่ deployment

## 12. Functional Regression Results

- `npm.cmd run build`: ผ่าน Vite resolve entry/import ทั้งหมด
- `npm.cmd test`: **1,604 ผ่าน, 0 ล้ม**
- Targeted profile/media/receipt suite ก่อนเพิ่ม query-plan test: **43 ผ่าน / 502 assertions**
- `RealtimeSyncTest` หลังเพิ่ม query projection regression: **4 ผ่าน / 24 assertions**
- `BandwidthPerformanceTest`: ผ่าน 3 assertions (query plan/result equivalence)
- `php artisan test` ทั้งชุด: **1,943 ผ่าน, 1 skipped, 1 ล้มของเดิม / 14,333 assertions** (149.30 วินาที)
- Chromium fixture: ไม่มี JavaScript exception; ทดสอบ cold/warm/idle/reopen/rapid/conditional
- Real Laravel HTTP: 25 clients และ 75 sync requests ผ่าน; ไม่ทดสอบ production load
- Real-page browser smoke: My Tasks ที่ 1,440 และ 390 px และหน้าทีม Work Board ผ่าน shell/avatar/overflow checks; ตรวจ [desktop screenshot](screenshots/mytasks-1440.png), [mobile screenshot](screenshots/mytasks-390.png), [Work Board screenshot](screenshots/work-board.png) แล้ว ไม่มี page overflow หรือ avatar เสีย
- `git diff --check`: ผ่าน; ไม่เพิ่ม inline CSS/JS ใน Blade, `file_get_contents` โหลด CSS, CSS entry หรือ dependency; ไม่แก้ original media

มี test failure ของเดิมที่เห็นตั้งแต่ก่อน audit: `WorkLogRoutineMaterializationTest::test_the_calendar_plan_management_lists_templates_and_is_private` ที่บรรทัด 397 คาดชื่อแผน weekday บนปฏิทินแผนก แต่ไม่พบในวันที่รัน ไม่แก้ logic ปฏิทินในงาน optimization นี้

## 13. Production Compatibility

ยังเป็น Laravel/Blade/Vite + Bootstrap เดิม; ไม่เพิ่ม package/schema/service/server daemon ไม่มี WebSocket ใช้ polling เดิม: active realtime 3 วินาที, background ticket 10 วินาทีตาม opt-in, routine topbar 60 วินาที, daily-log live fingerprint 10 วินาที, ticket desk 15 วินาที

Apache 2.4.66 local test ประมวลผล `.htaccess` จริง: syntax ผ่าน, CSS ส่ง `public, max-age=31536000, immutable`, `Vary: Accept-Encoding`, gzip decode กลับเป็น bytes เดิม; WebP ไม่ gzip และเทียบ bytes กับไฟล์ build ตรงกัน ใช้ `<IfModule>` รองรับ host ที่ไม่มี module (ไม่มีผล optimization เมื่อไม่มี module)

DirectAdmin อาจใช้ Apache/LiteSpeed หรือ nginx frontend ต้องตรวจ effective headers หลัง deploy; local test ไม่ใช่หลักฐานว่า hosting อ่าน `.htaccess` แล้ว

## 14. Rollback Plan

ยังไม่มี commit/deploy ให้ review diff ก่อนรับงาน บันทึก snapshot ของ deployment และ manifest/assets ชุดเดิมก่อน deploy ตามกระบวนการปกติ หาก rollback ให้คืน **เฉพาะ optimization diff ของรอบนี้** พร้อม Vite build/manifest ที่เป็นชุดเดียวกัน ไม่ใช้ `git reset --hard` หรือ restore ทั้ง working tree เพราะมีงานเดิมก่อนเริ่ม audit

ไฟล์ runtime รอบนี้: `RealtimeSyncController.php`, `.htaccess`, `realtime-sync.js`, `routine-topbar.js`, `mytasks-task-modal.js`, `task-timeline.js`, `task-timeline-renderer.js`, `tickets/desk.js`, `tickets/reporter.js` ไม่มี database migration จึงไม่ต้อง rollback schema

## 15. ข้อจำกัดและสิ่งที่ต้องยืนยัน

1. ยังไม่ได้ตรวจ production access logs/HAR, deployed HEAD, proxy cache, connection/transfer headers, hosting CPU/I/O; ไม่รับประกัน reduction ของ Webalizer ทั้งเดือน
2. Browser performance benchmark ใช้ fixture และ real application modules; เพิ่ม browser smoke บน Laravel pages จริงสำหรับ My Tasks desktop/mobile และหน้าทีม Work Board แต่ไม่ใช่ browser E2E ทุก Blade route/role หรือทุก tablet/mobile state
3. 25 HTTP clients ใช้ Laravel จริง แต่ PHP development server serialize งาน, SQLite และ session files แยก temp ไม่ใช่ multi-worker/shared-hosting throughput; ไม่อ้างผล capacity สำหรับผู้ใช้จริง 20–30 คน
4. ไม่เปลี่ยน static/animated artwork; gallery ใช้ source audit + regression tests และ Work Board เพิ่ม real-page smoke แล้ว ยังต้องตรวจ browser/ข้อมูลจริงบน deployment ที่จะใช้งาน
5. ข้อขัดกันเรื่อง Topbar และ test ปฏิทินของเดิมข้างต้นยังต้องตรวจรับ จึงยังไม่ประกาศว่าผ่าน acceptance ทุกข้อหรือพร้อม deploy แบบไม่มีเงื่อนไข

## ไฟล์และวิธีทำซ้ำ

Runtime ใหม่เพิ่มเพียง `resources/js/pages/mytasks/task-timeline-renderer.js` import ผ่าน `task-timeline.js` เดิม ไม่เพิ่ม CSS/JS entry point; ใช้ namespace เดิมทั้งหมด

Tests แก้/เพิ่ม `tests/js/mytasks-task-comments.test.js`, `realtime-sync.test.js`, `tickets-desk.test.js`, `tests/Feature/RealtimeSyncTest.php`, `BandwidthPerformanceTest.php` และเครื่องมือใต้ `tests/performance/`

งานเดิมจากรอบก่อนที่ตั้งใจรักษา: `user-dropdown.blade.php`, `profile-appearance.css`, `ProfileAppearanceTest.php`, `settings-modal.test.js`; ไม่แก้ `.claude/` หรือ `deploy/build-update.mjs`

```powershell
npm.cmd run build
npm.cmd test
php artisan test
node tests/performance/bandwidth-browser.mjs docs/audits/bandwidth-before.json --baseline
node tests/performance/bandwidth-browser.mjs docs/audits/bandwidth-after.json
node tests/performance/laravel-http.mjs docs/audits/bandwidth-laravel-http.json --browser
# ตรวจเฉพาะหน้าจอ ไม่รัน concurrent HTTP benchmark ซ้ำ
node tests/performance/laravel-http.mjs docs/audits/bandwidth-pages.json --browser --browser-only
$env:SMARTGOAL_PERF_REPORT = "$PWD/docs/audits/bandwidth-query-plan.json"
php artisan test --filter=BandwidthPerformanceTest
# APACHE_ROOT ตั้งเป็น installation ที่มีอยู่; CHROME_PATH ตั้งได้หาก Chromium ไม่อยู่ default path
node tests/performance/apache-static.mjs
```

Browser baseline ใช้ HEAD ปัจจุบัน ณ เวลารัน; หลัง commit ต้องระบุ/ปรับ baseline reference ก่อนเปรียบเทียบอีกครั้ง ไม่มีคำสั่งใด load test production

อ้างอิงมาตรฐาน: [RFC 9111 HTTP Caching](https://www.rfc-editor.org/rfc/rfc9111.html) สำหรับ private/no-cache revalidation และ [Apache mod_deflate](https://httpd.apache.org/docs/2.4/mod/mod_deflate.html) สำหรับ static text compression

## Final QA

ผลรอบ optimization เดิม: Build ผ่าน; JS 1,604 ผ่านทั้งหมด; PHP 1,943 ผ่าน, 1 skipped (ตรวจ MySQL column width บน SQLite ไม่ได้), 1 failure ปฏิทินที่บรรทัด 397 การยืนยันด้วย clock เดียวกันและผลตรวจ regression ของ `72d0e6e` อยู่ในหัวข้อถัดไป

ตรวจ original media ด้วย `git diff --name-only -- resources/images` ไม่มีการเปลี่ยนแปลง; ตรวจ `git diff --check` ผ่าน งานยังเป็น working-tree diff สำหรับตรวจรับ ไม่มี commit/push/deploy

ตรวจ browser screenshot ของ My Tasks desktop/mobile และ Work Board แล้ว; static/animated frame และ reduced-motion smoke ผ่าน เป็น targeted real-page QA เพิ่มจาก performance fixture ไม่ใช่การยืนยันทุกหน้า/role บน production

## Regression Review — Commit `72d0e6e` บน `main`

### ปัญหาและการแก้

ยืนยันว่า `resources/js/pages/tickets/reporter.js` บรรทัด 38–40 เป็น regression ที่เพิ่มจาก optimization: guard `current && replacement && !current.isEqualNode(replacement)` มี `else if (current) current.remove()` ต่อท้าย เมื่อมี element ทั้งคู่และเหมือนกัน guard แรกจึงเป็น false แล้วตกเข้า remove ทำให้ card/modal/history หาย และการ refresh ครั้งถัดไปอาจ append กลับมาเป็น element ใหม่

แก้ให้ตัดสินการมี element ก่อน แล้วตรวจ equality ภายใน branch ที่มีทั้งคู่:

| current | replacement | การทำงาน |
|---|---|---|
| มี | มีและเหมือนกัน | เก็บ DOM เดิม ไม่ mutate |
| มี | มีและต่างกัน | replace ด้วยข้อมูลจาก server |
| มี | ไม่มี | remove |
| ไม่มี | มี | append เพียงครั้งเดียว |

ไฟล์ runtime ที่แก้รอบ regression นี้มีเพียง `reporter.js` ไม่เปลี่ยน UI, workflow, realtime interval, media permission, asset loading, original media หรือ optimization ส่วนอื่น ไม่มี entry/import/dependency ใหม่

### Regression Tests

เพิ่ม 9 tests ใน `tests/js/tickets-reporter.test.js`: equal/changed ครบ card + detail modal + history modal; current-only และ replacement-only แยกทดสอบทั้ง 3 regions โดยต้องเก็บ sibling ที่เหมือนเดิม; refresh ผ่าน realtime event 8 รอบ ต้องมี region อย่างละหนึ่งและรักษา card/history/image node identity พร้อมตรวจ MutationObserver

รันทดสอบชุดเดียวกัน **ก่อนแก้ runtime** บน `72d0e6e`: 21 tests, 13 ผ่าน, **8 ล้ม** (รวม unchanged, missing/added region ที่มี sibling เหมือนเดิม และ realtime refresh) หลังแก้: **21 ผ่านทั้งหมด** จึงมีหลักฐานว่า tests ตรวจจับ regression นี้ได้จริง

### ตรวจ Runtime Diff เพิ่มเติม

ตรวจครบ 11 runtime paths จาก `git diff 644a4e9 72d0e6e -- app public resources` รวม surrounding branches และค้น `isEqualNode`/`else`/`remove` เพิ่ม ไม่พบ destructive fall-through แบบเดียวกันเพิ่มเติมใน diff ที่ตรวจ:

| ไฟล์/กลุ่ม | ผลตรวจ branch |
|---|---|
| `tickets/desk.js` | equality guard ไม่มี remove/append else ต่อ จึงข้ามเมื่อเท่ากันได้ตามเจตนา |
| `task-timeline-renderer.js` | matched nodes อยู่ใน patch branch; remove ใช้ชุด unused/unwanted; empty entry มี branch แยกและไม่ลบเมื่อ markup เท่ากัน |
| `task-timeline.js` | pending history guard return เฉพาะ task/revision ตรงกัน; revision ใหม่ยัง fetch; finally ล้างเฉพาะ flight ของตน; receipts ยังตรวจ task/tab ก่อน render |
| `mytasks-task-modal.js` | same-avatar early return อยู่ก่อน fallback; ไม่มี destructive else ต่อจาก equality guard |
| `realtime-sync.js`, `routine-topbar.js` | guards เฉพาะการเขียนค่าเดิม ไม่มี else ลบ node และไม่เปลี่ยน timer/pending behavior |
| `RealtimeSyncController.php` | เปลี่ยน relation projection เท่านั้น branch authorization และ response เดิม |
| `.htaccess`, `profile-appearance.css`, `user-dropdown.blade.php` | cache/compression guards และ topbar wrapper ตาม diff ไม่มี branch ลบ region แบบ reporter; ไม่แก้ไฟล์กลุ่มนี้เพิ่ม |

นี่เป็นผลตรวจ diff ตาม scope ไม่ใช่การรับรองว่าไม่มี bug ชนิดอื่นในทุกระบบ

### ยืนยัน PHP Failure เทียบ `644a4e9` ด้วย Clock เดียวกัน

ใช้ `tests/performance/compare-php-clock.mjs` export source snapshots ของทั้งสอง commit ลง temp โดยไม่ checkout/restore working tree ใช้ vendor ชุดเดียวกัน และ override PSR-4/classmap ของ App/Tests/Database ให้ชี้ source ของ snapshot นั้นจริง ตั้ง APP_BASE_PATH, test APP_KEY, SQLite `:memory:`, storage และ compiled views แยก ไม่มี `.env` production ใน snapshot

PHP 8.3.36 / PHPUnit 11.5.55 / timezone UTC พร้อม business date Asia/Bangkok / phpunit config SHA-256 ตรงกันทั้ง 4 runs: `3d2ae80ee044c9d20c942c6b28cb7d6f6f537b811e7931fcc776031573511f9d` ใช้ manifest ชุดเดียวกันเพราะ assertion นี้ไม่ได้ดาวน์โหลด assets

| เวลาไทยที่ตรึง (ทั้งสอง commit) | `644a4e9` | `72d0e6e` |
|---|---|---|
| อาทิตย์ 29 พ.ย. 2026 03:00 (`2026-11-28 20:00:00 UTC`) | ล้ม assertion เดิมที่บรรทัด 397; 6 assertions | ล้ม assertion เดิมที่บรรทัด 397; 6 assertions |
| จันทร์ 30 พ.ย. 2026 03:00 (`2026-11-29 20:00:00 UTC`) | ผ่าน; 7 assertions | ผ่าน; 7 assertions |

ยืนยันได้ว่า failure ของ `WorkLogRoutineMaterializationTest::test_the_calendar_plan_management_lists_templates_and_is_private` มีอยู่ก่อน optimization และสัมพันธ์กับวันที่ทดสอบ test นี้ไม่ได้ตรึง clock และสร้าง template จ–ศ โดย default ส่วน `WorkLogQueryService::calendarFor()` ตรวจ weekday ตามวันที่จริง ตัว test, controller และ query service ที่เกี่ยวข้องไม่มี diff ระหว่างสอง commit ไม่แก้ logic ปฏิทินหรือแก้ test นี้เพื่อกลบ failure ภายใน scope รอบนี้

หลักฐาน: [clock comparison JSON](bandwidth-regression-php.json); raw logs `storage/logs/calendar-{commit}-{sunday|monday}.log`

### ผลตรวจรอบ Regression

- Build: ผ่าน (Vite 4.86 วินาที)
- JavaScript ทั้งชุด: **1,613 ผ่าน, 0 ล้ม** (38.56 วินาที)
- PHP ทั้งชุด: **1,943 ผ่าน, 1 skipped, 1 failure เดิม / 14,333 assertions** (157.20 วินาที)
- Targeted reporter JS: **21 ผ่าน**
- Targeted browser QA: **ผ่านทั้ง 1,440 และ 390 px** — refresh ข้อมูลเดิมจริง 5 รอบต่อ viewport, DOM mutations **0**, image elements เดิม **2 ตัว** ยังอยู่, card/detail modal/history อย่างละหนึ่ง เปิด modal ได้และเลื่อน refresh ระหว่างเปิด ก่อน refresh อีกหนึ่งครั้งหลังปิด (6 requests รวม) ไม่มี page overflow หรือ JS exception
- `git diff --check`: ผ่าน; ไม่มีการเปลี่ยน original media, UI/CSS/Blade, controller, policy หรือ realtime interval ใน patch รอบนี้

เครื่องมือ browser ขยาย fixture/runner เดิมด้วย `--reporter` ใช้ 4 บัญชีจำลองและ authenticated reporter หนึ่งบัญชี, ticket ที่สร้างผ่าน `TicketSubmissionService` และ PNG สังเคราะห์ใน temp ใช้ media permission จริง ไม่ใช้ภาพ production ไม่เพิ่ม endpoint หรือ inline CSS/JS ใน Blade

Browser scenario อยู่ใน `tests/performance/tickets-reporter-scenario.js` โหลดเป็น test instrumentation ก่อนแอป initialize ผ่าน CDP เพื่อสังเกต fetch ที่ reporter bind ไว้ตั้งแต่เริ่ม รอ response body และ Bootstrap shown/hidden events จริงก่อน assert ไม่ใช้ fixed delay เป็นหลักฐานว่า refresh เสร็จแล้ว และไม่เปลี่ยน response/timer ของแอป หลักฐาน: [browser JSON](bandwidth-regression-browser.json), [desktop](screenshots/tickets-reporter-1440.png), [mobile](screenshots/tickets-reporter-390.png)

```powershell
node --test tests/js/tickets-reporter.test.js
npm.cmd run build
npm.cmd test
php artisan test
node tests/performance/compare-php-clock.mjs
node tests/performance/laravel-http.mjs docs/audits/bandwidth-regression-browser.json --browser --browser-only --reporter
```

ไม่มี commit, push หรือ deploy สำหรับการแก้ regression รอบนี้ และไม่แตะ `.claude/` ของผู้ใช้
