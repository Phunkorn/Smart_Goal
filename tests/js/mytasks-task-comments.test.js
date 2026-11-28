import test from 'node:test';
import assert from 'node:assert/strict';
import {canComposeComment, commentDeepLink, extractMentionIds, filterMentionCandidates, insertMention, mentionQueryAt, mentionsEveryone, prependComment, shouldMarkCommentsRead, shouldRevealComments, shouldSubmitOnEnter, splitMentionSegments, unreadCountAfterRead, withoutTaskDeepLink} from '../../resources/js/pages/mytasks/task-comments-model.js';
import {click, pressKey} from './helpers/dom.js';
import {mountTaskWorkspace} from './helpers/task-workspace-fixture.js';
import {attachmentStore} from '../../resources/js/pages/mytasks/attachment-store.js';
import {taskStateStore} from '../../resources/js/pages/mytasks/task-state-store.js';

let timelineFixture = 0;

// Full server history and controllable transport for cross-task async regressions.
async function reconciliationUI(t, fetchImpl, initial = {}, {serveTimeline = true} = {}) {
    const ui = await mountTaskWorkspace({taskId: 7, secondTaskId: 8}, {url: 'http://localhost/my-tasks?view=board'});
    t.after(ui.cleanup);
    const meta = ui.document.querySelector('[data-task-management-data]');
    const data = JSON.parse(meta.textContent);
    for (const id of ['7', '8']) {
        data[id].comments_history_url = `/tasks/${id}/comments`;
        data[id].timeline_url = `/tasks/${id}/timeline`;
        const badge = ui.document.querySelector(`[data-unread-comments="${id}"]`);
        badge.querySelector('strong').textContent = String(initial[id]?.updates?.length || 0);
    }
    meta.textContent = JSON.stringify(data);
    Object.assign(taskStateStore(ui.document), data);
    // ไทม์ไลน์ตั้งต้นถูกขอผ่าน timeline_url ตอนเปิดงาน (ไม่ได้ฝังในหน้าแล้ว)
    // helper ตอบเองเพื่อไม่ให้ลำดับ request ของ fetchImpl แต่ละเทสต์เลื่อน
    globalThis.fetch = (url, options = {}) => {
        const match = String(url).match(/^\/tasks\/(\d+)\/timeline$/);
        if (serveTimeline && match && !options.method) {
            const entry = initial[match[1]] || {};
            return Promise.resolve(ok({task_id: Number(match[1]), updates: entry.updates || [], activity: entry.activity || []}));
        }
        return fetchImpl(url, options);
    };
    await import(`../../resources/js/pages/mytasks/task-timeline.js?fixture=${++timelineFixture}`);
    return ui;
}

const syntheticComment = (id, note, extra = {}) => ({id, note, author: 'Test', is_comment: true, readers: [], ...extra});
const ok = (payload) => ({ok: true, json: async () => payload});
const history = (id, comments) => ok({task_id: id, comments, read_through_id: 0});
const content = (ui) => ui.document.querySelector('[data-timeline-items]').textContent;
const countFor = (ui, id) => ui.document.querySelector(`[data-unread-comments="${id}"] strong`).textContent;

test('send A then switch B preserves B draft, images and reply; A response stays in A', async (t) => {
    let release;
    const ui = await reconciliationUI(t, (url, options = {}) => {
        if (options.method === 'POST' && String(url).endsWith('/comments')) return new Promise((resolve) => { release = resolve; });
        if (options.method === 'POST') return Promise.resolve(ok({task_id: Number(String(url).split('/')[2]), unread_comments: 0}));
        return Promise.resolve(history(Number(String(url).split('/')[2]), []));
    });
    click(ui.boardTitleFor(7));
    await flush();
    ui.compose().value = 'Sent A';
    click(ui.sendUpdate());
    click(ui.boardTitleFor(8));
    await flush();
    ui.compose().value = 'Draft B';
    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        category: 'comment', task_id: 8, comment: syntheticComment(80, 'Reply B'),
    }}));
    click(ui.replyButton(80));
    const file = new ui.window.File(['image'], 'b.png', {type: 'image/png'});
    Object.defineProperty(ui.imageInput(), 'files', {configurable: true, value: [file]});
    ui.imageInput().dispatchEvent(new ui.window.Event('change', {bubbles: true}));
    release(ok({comment: syntheticComment(70, 'Sent A', {is_mine: true})}));
    await flush();
    assert.equal(ui.compose().value, 'Draft B');
    assert.equal(ui.replyPreview().hidden, false);
    assert.equal(ui.previews().hidden, false);
    assert.doesNotMatch(content(ui), /Sent A/);
    assert.equal(countFor(ui, 7), '1');
    click(ui.boardTitleFor(7));
    assert.match(content(ui), /Sent A/);
});

test('own response and duplicate realtime deliveries count and render once', async (t) => {
    const comment = syntheticComment(70, 'Saved', {is_mine: true});
    const ui = await reconciliationUI(t, async (url, options = {}) => {
        if (options.method === 'POST' && String(url).endsWith('/comments')) return ok({comment});
        if (options.method === 'POST') return ok({task_id: 7, unread_comments: 0});
        return history(7, []);
    });
    click(ui.boardTitleFor(7)); await flush();
    ui.compose().value = 'Saved'; click(ui.sendUpdate()); await flush();
    for (let i = 0; i < 2; i++) ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {category: 'comment', task_id: 7, comment}}));
    assert.equal(countFor(ui, 7), '1');
    assert.equal(ui.document.querySelectorAll('[data-comment-id="70"]').length, 1);
});

test('opening chat reconciles missed server history and complete old messages without notifications', async (t) => {
    const comments = [syntheticComment(72, 'Latest'), syntheticComment(71, 'Old')];
    const ui = await reconciliationUI(t, async (url, options = {}) => options.method === 'POST'
        ? ok({task_id: 7, unread_comments: 0}) : history(7, comments));
    click(ui.boardTitleFor(7)); await flush();
    assert.match(content(ui), /Latest/); assert.match(content(ui), /Old/);
    assert.equal(countFor(ui, 7), '2');
    click(ui.boardTitleFor(8)); click(ui.boardTitleFor(7)); await flush();
    assert.equal(ui.document.querySelectorAll('[data-comment-id="72"]').length, 1);
});

test('history A arriving after opening B updates only A and does not reopen a closed modal', async (t) => {
    let release;
    const ui = await reconciliationUI(t, (url) => String(url).includes('/7/')
        ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(history(8, [])));
    click(ui.boardTitleFor(7)); click(ui.boardTitleFor(8));
    release(history(7, [syntheticComment(71, 'History A')])); await flush();
    assert.doesNotMatch(content(ui), /History A/);
    click(ui.boardTitleFor(7)); assert.match(content(ui), /History A/);
    click(ui.taskModal.querySelector('[data-close-task]'));
    release(history(7, [syntheticComment(72, 'Later A')])); await flush();
    assert.equal(ui.taskModal.hidden, true);
});

test('older history cannot overwrite a newer realtime comment or pin state', async (t) => {
    const pending = [];
    const ui = await reconciliationUI(t, () => new Promise((resolve) => pending.push(resolve)));
    click(ui.boardTitleFor(7));
    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        category: 'comment', task_id: 7, comment: syntheticComment(71, 'New', {pinned: true}),
    }}));
    pending[0](history(7, [syntheticComment(71, 'Stale', {pinned: false})])); await flush();
    assert.match(content(ui), /New/); assert.doesNotMatch(content(ui), /Stale/);
    assert.equal(ui.pinnedBanner().hidden, false);
});

test('network error retains snapshot and board count', async (t) => {
    const ui = await reconciliationUI(t, async () => { throw new Error('offline'); }, {'7': {updates: [syntheticComment(70, 'Existing')], activity: []}});
    click(ui.boardTitleFor(7)); await flush();
    assert.match(content(ui), /Existing/); assert.equal(countFor(ui, 7), '1');
});

// ไทม์ไลน์ถูกขอตอนเปิดงาน ไม่ได้ฝังมากับหน้า — เทสต์ด้านล่างคุมคำตอบของ /timeline เอง
const timelineUI = (t, handler) => {
    const calls = [];
    return reconciliationUI(t, (url, options = {}) => {
        const path = String(url);
        if (/\/timeline$/.test(path)) { calls.push(path); return handler(path, calls.length); }
        if (options.method === 'POST') return Promise.resolve(ok({task_id: Number(path.split('/')[2]), unread_comments: 0}));
        return Promise.resolve(history(Number(path.split('/')[2]), []));
    }, {}, {serveTimeline: false}).then((ui) => Object.assign(ui, {timelineCalls: calls}));
};
const timelinePayload = (id, updates, activity = []) => ok({task_id: id, updates, activity});
const legacyUpdate = (id, note) => ({id, note, author: 'Legacy', is_comment: false, readers: []});
const activityEntry = (note) => ({author: 'ระบบ', avatar_url: null, note, at: '1 ม.ค. 2569 09:00', is_mine: false});

test('opening a task loads its timeline once, shows loading first, then updates and activity', async (t) => {
    let release;
    const ui = await timelineUI(t, () => new Promise((resolve) => { release = resolve; }));
    click(ui.boardTitleFor(7));
    assert.match(content(ui), /กำลังโหลด/);
    assert.doesNotMatch(content(ui), /ยังไม่มีรายการอัปเดต/);
    release(timelinePayload(7, [syntheticComment(71, 'Loaded comment'), legacyUpdate(70, 'Legacy note')], [activityEntry('เปลี่ยนสถานะงาน')]));
    await flush();
    assert.match(content(ui), /Loaded comment/);
    assert.match(content(ui), /Legacy note/);
    click(ui.taskModal.querySelector('[data-timeline-tab="activity"]'));
    assert.match(content(ui), /เปลี่ยนสถานะงาน/);
    click(ui.taskModal.querySelector('[data-close-task]'));
    click(ui.boardTitleFor(7));
    await flush();
    assert.match(content(ui), /Loaded comment/);
    assert.deepEqual(ui.timelineCalls, ['/tasks/7/timeline']);
});

test('a failed timeline says so and the next open retries', async (t) => {
    const ui = await timelineUI(t, (path, attempt) => attempt === 1
        ? Promise.resolve({ok: false, json: async () => ({})})
        : Promise.resolve(timelinePayload(7, [syntheticComment(72, 'Second try')])));
    click(ui.boardTitleFor(7));
    await flush();
    assert.match(content(ui), /โหลดรายการไม่สำเร็จ/);
    click(ui.taskModal.querySelector('[data-close-task]'));
    click(ui.boardTitleFor(7));
    await flush();
    assert.match(content(ui), /Second try/);
    assert.equal(ui.timelineCalls.length, 2);
});

test('a realtime comment that arrives while the timeline loads is kept', async (t) => {
    let release;
    const ui = await timelineUI(t, (path, attempt) => attempt === 1
        ? new Promise((resolve) => { release = resolve; })
        : Promise.resolve(timelinePayload(7, [syntheticComment(71, 'Earlier')])));
    click(ui.boardTitleFor(7));
    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        category: 'comment', task_id: 7, comment: syntheticComment(75, 'Live while loading'),
    }}));
    release(timelinePayload(7, [syntheticComment(71, 'Earlier')]));
    await flush();
    assert.match(content(ui), /Live while loading/);
    assert.match(content(ui), /Earlier/);
});

test('a timeline response for task 7 never renders inside task 8', async (t) => {
    const pending = {};
    const ui = await timelineUI(t, (path) => new Promise((resolve) => { pending[path] = resolve; }));
    click(ui.boardTitleFor(7));
    click(ui.boardTitleFor(8));
    pending['/tasks/7/timeline'](timelinePayload(7, [syntheticComment(70, 'Only for seven')]));
    await flush();
    assert.doesNotMatch(content(ui), /Only for seven/);
    pending['/tasks/8/timeline'](timelinePayload(8, [syntheticComment(80, 'Eight own')]));
    await flush();
    assert.match(content(ui), /Eight own/);
    click(ui.boardTitleFor(7));
    await flush();
    assert.match(content(ui), /Only for seven/);
    assert.doesNotMatch(content(ui), /Eight own/);
});

test('opening the same unchanged task rapidly shares its pending history request and still marks it read', async (t) => {
    const pending = [];
    const ui = await reconciliationUI(t, () => new Promise((resolve) => pending.push(resolve)));
    click(ui.boardTitleFor(7));
    click(ui.taskModal.querySelector('[data-timeline-tab="updates"]'));
    assert.equal(pending.length, 1);
    pending[0](history(7, [syntheticComment(70, 'Current', {pinned: true})])); await flush();
    assert.match(content(ui), /Current/);
    assert.equal(pending.length, 2, 'explicit read follows the shared GET');
    assert.equal(ui.pinnedBanner().hidden, false);
});

test('new messages, changed receipts and pins retain existing avatar and attachment nodes', async (t) => {
    const comment = syntheticComment(70, 'Original', {avatar_url: '/media/profile-images/1', images: [{id: 3, url: '/media/comments/3', name: 'original.png'}]});
    const ui = await reconciliationUI(t, async (url, options = {}) => options.method === 'POST'
        ? ok({task_id: 7, unread_comments: 0}) : history(7, [comment]), {'7': {updates: [comment]}});
    click(ui.boardTitleFor(7)); await flush();
    const article = ui.document.querySelector('[data-comment-id="70"]');
    const images = [...article.querySelectorAll('img')];
    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {category: 'comment', task_id: 7, comment: syntheticComment(71, 'New')}}));
    await flush();
    const receipt = (readers) => ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:comment-receipts', {detail: {task_id: 7, receipts: {'70': readers}}}));
    const reader = {id: 2, name: 'Reader', avatar_url: '/media/profile-images/2'};
    receipt([reader]);
    const readerImage = article.querySelector('[data-reader-id="2"] img');
    receipt([reader, {id: 3, name: 'Other'}]);
    assert.equal(article, ui.document.querySelector('[data-comment-id="70"]'));
    assert.deepEqual([...article.querySelectorAll('.task-timeline-entry__avatar img, [data-comment-images] img')], images);
    assert.equal(article.querySelector('[data-reader-id="2"] img'), readerImage);
});

test('activity entries without IDs all survive incremental rendering', async (t) => {
    const ui = await timelineUI(t, () => Promise.resolve(timelinePayload(7, [], [activityEntry('First'), activityEntry('Second')])));
    click(ui.boardTitleFor(7)); await flush();
    click(ui.taskModal.querySelector('[data-timeline-tab="activity"]'));
    assert.match(content(ui), /First/);
    assert.match(content(ui), /Second/);
    assert.equal(ui.document.querySelectorAll('[data-timeline-items] article').length, 2);
});

test('a send completing after closing the modal cannot reopen it', async (t) => {
    let release;
    const ui = await reconciliationUI(t, (url, options = {}) => options.method === 'POST'
        ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(history(7, [])));
    click(ui.boardTitleFor(7)); await flush();
    ui.compose().value = 'Closed send'; click(ui.sendUpdate());
    click(ui.taskModal.querySelector('[data-close-task]'));
    release(ok({comment: syntheticComment(70, 'Closed send', {is_mine: true})})); await flush();
    assert.equal(ui.taskModal.hidden, true); assert.equal(countFor(ui, 7), '1');
    click(ui.boardTitleFor(7)); assert.match(content(ui), /Closed send/);
});

test('read A response cannot clear B unread or mark comments delivered later as read', async (t) => {
    let releaseRead;
    let submitted;
    const ui = await reconciliationUI(t, (url, options = {}) => {
        if (options.method === 'POST') {
            submitted = JSON.parse(options.body);
            return new Promise((resolve) => { releaseRead = resolve; });
        }
        return Promise.resolve(history(Number(String(url).split('/')[2]), []));
    }, {'7': {updates: [syntheticComment(70, 'A')], activity: []}});
    click(ui.boardComment()); await flush();
    assert.equal(submitted.latest_comment_id, 70);
    click(ui.boardTitleFor(8)); await flush();
    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        category: 'comment', task_id: 7, comment: syntheticComment(71, 'Unseen A'),
    }}));
    releaseRead(ok({task_id: 7, latest_comment_id: 70, unread_comments: 1})); await flush();
    assert.equal(ui.boardComment().classList.contains('has-unread'), true);
    assert.doesNotMatch(content(ui), /Unseen A/);
});

test('pin response from A changes A only after switching B', async (t) => {
    let release;
    const ui = await reconciliationUI(t, (url, options = {}) => options.method === 'POST'
        ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(history(Number(String(url).split('/')[2]), [])),
    {'7': {updates: [syntheticComment(70, 'A')], activity: []}});
    click(ui.boardTitleFor(7)); await flush(); click(ui.pinButton(70));
    click(ui.boardTitleFor(8)); await flush();
    release(ok({comment: {id: 70, pinned: true}})); await flush();
    assert.equal(ui.pinnedBanner().hidden, true);
    click(ui.boardTitleFor(7)); assert.equal(ui.pinnedBanner().hidden, false);
});

async function bootTimeline(t, url, taskId = 7, mentionable = [], extra = {}) {
    const ui = await mountTaskWorkspace({taskId, mentionable, ...extra}, {url});
    t.after(ui.cleanup);
    timelineFixture += 1;
    await import(`../../resources/js/pages/mytasks/task-timeline.js?fixture=${timelineFixture}`);

    return ui;
}

test('opening a modal alone does not mark comments read but selecting Updates does', () => {
    assert.equal(shouldMarkCommentsRead('modal', 'updates'), false);
    assert.equal(shouldMarkCommentsRead('tab', 'updates'), true);
    assert.equal(shouldMarkCommentsRead('tab', 'activity'), false);
});

test('notification deep link opens the requested task on Updates', () => {
    assert.deepEqual(commentDeepLink('?open_task=42&task_tab=updates'), {taskId: '42', tab: 'updates'});
    assert.equal(shouldMarkCommentsRead('deep-link', 'updates'), true);
});

test('consuming a task deep link removes only its keys and preserves admin path, filters, and hash', () => {
    assert.equal(
        withoutTaskDeepLink('https://example.test/admin/work-board/3/member/9?view=calendar&status=late&search=alpha&page=2&open_task=7&task_tab=updates#schedule'),
        '/admin/work-board/3/member/9?view=calendar&status=late&search=alpha&page=2#schedule',
    );
});

test('valid deep link opens once, consumes URL state, and refresh state stays closed', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board&status=late&search=alpha&open_task=7&task_tab=updates#tasks');

    assert.equal(ui.taskModal.hidden, false);
    assert.equal(ui.document.querySelector('[data-workspace-title-text]').textContent.length > 0, true);
    assert.equal(ui.window.location.pathname, '/my-tasks');
    assert.equal(ui.window.location.search, '?view=board&status=late&search=alpha');
    assert.equal(ui.window.location.hash, '#tasks');

    click(ui.taskModal.querySelector('[data-close-task]'));
    assert.equal(ui.taskModal.hidden, true);

    timelineFixture += 1;
    await import(`../../resources/js/pages/mytasks/task-timeline.js?fixture=${timelineFixture}`);
    assert.equal(ui.taskModal.hidden, true);
});

test('missing or inaccessible deep-link target does not open another task', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=table&open_task=999&task_tab=updates');

    assert.equal(ui.taskModal.hidden, true);
    assert.equal(ui.window.location.search, '?view=table&open_task=999&task_tab=updates');
});

test('normal page load stays closed and a real task click still opens Workspace', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=table&search=alpha');

    assert.equal(ui.taskModal.hidden, true);
    click(ui.openTask());
    assert.equal(ui.taskModal.hidden, false);
});

test('a returned comment is rendered from the front of the Updates collection', () => {
    const timeline = {'42': {updates: [{id: 1, note: 'old'}], activity: []}};
    assert.deepEqual(prependComment(timeline, 42, {id: 2, note: 'new'}).map((item) => item.id), [2, 1]);
});

test('an incoming realtime comment updates the open timeline without a reload', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 501,
        category: 'comment',
        task_id: 7,
        comment: {id: 901, author: 'เพื่อนร่วมงาน', note: 'ข้อความที่เข้ามาใหม่', at: 'ตอนนี้'},
    }}));

    assert.match(ui.taskModal.querySelector('[data-timeline-items]').textContent, /ข้อความที่เข้ามาใหม่/);
    assert.equal(ui.boardComment().querySelector('strong').textContent, '3');
    await flush();
    assert.equal(ui.boardComment().classList.contains('has-unread'), false);
    assert.equal(fetches.calls.some((call) => String(call.url).endsWith('/comments/read')), true);
});

test('an incoming comment stays unread when its task workspace is not open', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 502,
        category: 'comment',
        task_id: 7,
        comment: {id: 902, author: 'เพื่อนร่วมงาน', note: 'ข้อความที่ยังไม่ได้เปิดอ่าน', at: 'ตอนนี้'},
    }}));

    assert.equal(ui.boardComment().querySelector('strong').textContent, '3');
    assert.equal(ui.boardComment().classList.contains('has-unread'), true);
    assert.equal(ui.taskModal.hidden, true);
});

test('successful read state clears the task unread badge count', () => {
    assert.equal(unreadCountAfterRead(5), 0);
});

test('comment composer requires both policy permission and an actionable URL', () => {
    assert.equal(canComposeComment({can_comment: true, comment_url: '/tasks/42/comments'}), true);
    assert.equal(canComposeComment({can_comment: false, comment_url: null}), false);
    assert.equal(canComposeComment({can_comment: true, comment_url: null}), false);
    assert.equal(canComposeComment(), false);
});


const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** ดักทุก fetch เพื่อพิสูจน์จำนวนครั้งจริง และคุมจังหวะ resolve เองสำหรับเคสกดรัว */
function captureFetch({defer = false} = {}) {
    const calls = [];
    let release = () => {};
    globalThis.fetch = (url, options = {}) => {
        calls.push({url, options});
        const payload = {
            ok: true,
            json: async () => ({unread_count: 0, comment: {id: 99, author: 'ผู้ทดสอบ', note: 'ข้อความ', at: '1 ม.ค. 2569 09:00', is_comment: true, is_mine: true, readers: []}}),
        };
        if (!defer) return Promise.resolve(payload);
        return new Promise((resolve) => { release = () => resolve(payload); });
    };

    return {
        calls,
        release: () => release(),
        commentPosts: () => calls.filter((call) => String(call.url).endsWith('/comments')),
    };
}

test('Enter สั่งส่ง ส่วน Shift+Enter และ IME ต้องไม่ส่ง', () => {
    assert.equal(shouldSubmitOnEnter({key: 'Enter'}), true);
    assert.equal(shouldSubmitOnEnter({key: 'Enter', shiftKey: true}), false);
    assert.equal(shouldSubmitOnEnter({key: 'Enter', isComposing: true}), false);
    assert.equal(shouldSubmitOnEnter({key: 'Enter', keyCode: 229}), false);
    assert.equal(shouldSubmitOnEnter({key: 'a'}), false);
    assert.equal(shouldSubmitOnEnter(), false);
});

test('การกดไอคอนคอมเมนต์ถือว่าอ่านแล้ว แต่การเปิดงานเฉย ๆ ยังไม่ถือว่าอ่าน', () => {
    assert.equal(shouldMarkCommentsRead('comment-icon', 'updates'), true);
    assert.equal(shouldMarkCommentsRead('comment-icon', 'activity'), false);
    assert.equal(shouldMarkCommentsRead('modal', 'updates'), false);
});

test('กดชื่องานบนบอร์ดเปิด Task Workspace ตัวเดิม', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');

    assert.equal(ui.taskModal.hidden, true);
    click(ui.boardTitle());
    assert.equal(ui.taskModal.hidden, false);
});

test('กดไอคอนคอมเมนต์เปิดโมดัลตัวเดียวกันและเข้าแท็บอัปเดตทันที', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    const fetches = captureFetch();

    click(ui.boardComment());
    await flush();

    assert.equal(ui.document.querySelectorAll('[data-task-modal]').length, 1);
    assert.equal(ui.taskModal.hidden, false);
    assert.equal(ui.taskModal.querySelector('[data-timeline-tab="updates"]').getAttribute('aria-selected'), 'true');
    assert.equal(fetches.calls.some((call) => String(call.url).endsWith('/comments/read')), true);
});

test('ไอคอนคอมเมนต์ถือ task id และ metadata ของ opener ครบ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board', 7);
    const icon = ui.boardComment();

    assert.equal(icon.hasAttribute('data-open-task-modal'), true);
    assert.equal(icon.dataset.taskId, '7');
    assert.equal(icon.dataset.taskTab, 'updates');
    assert.equal(icon.dataset.unreadComments, '7');
});

test('เมื่ออ่านแล้ว ช่องคอมเมนต์ต้องยังอยู่ในกริดและจำนวนรวมไม่เปลี่ยน', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    captureFetch();

    const before = ui.boardRow().children.length;
    assert.equal(ui.boardComment().classList.contains('has-unread'), true);

    click(ui.boardComment());
    await flush();

    const icon = ui.boardComment();
    assert.notEqual(icon, null);
    assert.equal(ui.boardRow().children.length, before);
    assert.equal(icon.classList.contains('has-unread'), false);
    assert.equal(icon.querySelector('strong').textContent, '2');
    assert.equal(icon.getAttribute('aria-label'), 'ดูคอมเมนต์ 2 รายการ');
});

test('Enter ในกล่องคอมเมนต์ส่งข้อความและล้างกล่อง', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    ui.compose().value = 'ความคืบหน้าวันนี้';
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 1);

    // ส่งเป็น FormData ไม่ใช่ JSON แล้ว เพราะคอมเมนต์แนบรูปได้
    // และห้ามตั้ง Content-Type เอง เบราว์เซอร์ต้องเป็นผู้ใส่ boundary ของ multipart
    const {options} = fetches.commentPosts()[0];
    assert.equal(options.body.get('message'), 'ความคืบหน้าวันนี้');
    assert.equal(options.headers['Content-Type'], undefined, 'ห้ามตั้ง Content-Type ทับ multipart');
    assert.equal(ui.compose().value, '');
});

test('ข้อความของตัวเองอยู่ขวาและ realtime receipt แสดง avatar คนที่อ่านแล้ว', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    captureFetch();

    ui.compose().value = 'ข้อความของฉัน';
    pressKey(ui.compose(), 'Enter');
    await flush();

    const mine = ui.taskModal.querySelector('[data-comment-id="99"]');
    assert.equal(mine.classList.contains('is-mine'), true);
    assert.equal(ui.taskModal.querySelector('[data-timeline-items]').lastElementChild, mine);

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:comment-receipts', {detail: {
        task_id: 7,
        receipts: {'99': [{id: 2, name: 'Admin', avatar_url: null, read_at: '1 ก.ย. 2026 13:27'}]},
    }}));

    const reader = ui.taskModal.querySelector('[data-comment-id="99"] .task-timeline-reader');
    assert.match(reader.title, /Admin/);
    assert.match(reader.title, /13:27/);
});

test('realtime read receipt ไม่ดึง scroll กลับลงล่างขณะอ่านข้อความเก่า', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const items = ui.taskModal.querySelector('[data-timeline-items]');
    items.scrollTop = 24;

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:comment-receipts', {detail: {
        task_id: 7,
        receipts: {'1': [{id: 2, name: 'Admin', avatar_url: null}]},
    }}));

    assert.equal(items.scrollTop, 24);
});

/*
 * realtime-sync ส่งรายชื่อคนอ่านของงานที่เปิดอยู่มาทุกรอบ (ทุก 3 วินาที) แม้ไม่มีอะไรเปลี่ยน
 * ของเดิมวาดรายการแชทใหม่ทั้งก้อนทุกรอบ รูปและ avatar ทุกใบจึงถูกโหลดซ้ำจนแชทกระพริบ
 * ฟองเดิมต้องเป็น node ตัวเดิมตลอด — ถ้าถูกสร้างใหม่แปลว่ารายการถูกเขียนทับอีกแล้ว
 */
test('realtime receipt แตะเฉพาะแถวคนอ่าน และรอบที่ข้อมูลเหมือนเดิมต้องไม่แตะ DOM เลย', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    captureFetch();

    ui.compose().value = 'ข้อความของฉัน';
    pressKey(ui.compose(), 'Enter');
    await flush();

    const items = ui.taskModal.querySelector('[data-timeline-items]');
    const bubble = items.querySelector('[data-comment-id="99"]');
    const receive = (receipts) => ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:comment-receipts', {detail: {task_id: 7, receipts}}));
    const admin = {id: 2, name: 'Admin', avatar_url: null, read_at: '1 ก.ย. 2026 13:27'};

    receive({'99': [admin]});
    assert.equal(items.querySelector('[data-comment-id="99"]'), bubble, 'มีคนอ่านเพิ่มต้องไม่สร้างฟองใหม่');
    assert.equal(bubble.querySelectorAll('.task-timeline-reader').length, 1);

    const reader = bubble.querySelector('.task-timeline-reader');
    receive({'99': [{...admin}]});
    receive({'99': [{...admin}]});
    assert.equal(items.querySelector('[data-comment-id="99"]'), bubble, 'รอบ poll ที่ข้อมูลเหมือนเดิมต้องไม่สร้างฟองใหม่');
    assert.equal(bubble.querySelector('.task-timeline-reader'), reader, 'รอบ poll ที่ข้อมูลเหมือนเดิมต้องไม่แตะแถวคนอ่าน');
    assert.equal(bubble.querySelectorAll('.task-timeline-entry__readers').length, 1);

    receive({});
    assert.equal(items.querySelector('[data-comment-id="99"]'), bubble);
    assert.equal(bubble.querySelector('.task-timeline-entry__readers'), null, 'ไม่มีคนอ่านแล้วต้องเอาแถวคนอ่านออก');
});

test('แถวคนอ่านที่เพิ่มใต้ข้อความล่าสุดต้องไม่ดันข้อความล่าสุดหลุดจอ แต่ไม่ดึงคนที่กำลังอ่านข้อความเก่า', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    captureFetch();

    ui.compose().value = 'ข้อความของฉัน';
    pressKey(ui.compose(), 'Enter');
    await flush();

    const items = ui.taskModal.querySelector('[data-timeline-items]');
    // jsdom ไม่มี layout จึงจำลองว่าแถวคนอ่านหนึ่งแถวสูง 24px
    Object.defineProperties(items, {
        scrollHeight: {configurable: true, get: () => 1000 + (items.querySelectorAll('.task-timeline-entry__readers').length * 24)},
        clientHeight: {configurable: true, value: 300},
    });
    const receive = (receipts) => ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:comment-receipts', {detail: {task_id: 7, receipts}}));

    items.scrollTop = 700;
    receive({'99': [{id: 2, name: 'Admin', avatar_url: null}]});
    assert.equal(items.scrollTop, 1024, 'อยู่ท้ายรายการอยู่แล้วต้องตามลงไปให้เห็นแถวคนอ่าน');

    receive({});
    items.scrollTop = 100;
    receive({'99': [{id: 3, name: 'Member', avatar_url: null}]});
    assert.equal(items.scrollTop, 100, 'กำลังอ่านข้อความเก่าต้องไม่ถูกดึงลงล่าง');
});

test('เปิดจากไอคอนคอมเมนต์หรือลิงก์แจ้งเตือนต้องพาไปที่การ์ดแชท เปิดจากชื่องานไม่ต้อง', () => {
    assert.equal(shouldRevealComments('comment-icon'), true);
    assert.equal(shouldRevealComments('deep-link'), true);
    assert.equal(shouldRevealComments('modal'), false);
    assert.equal(shouldRevealComments('tab'), false);
});

/*
 * บนจอแคบการ์ดเรียงลงมาเป็นชั้นเดียว การ์ดแชทอยู่ใต้ข้อมูลงานและไฟล์แนบ
 * คนที่กดไอคอนคอมเมนต์ต้องไม่ต้องเลื่อนหาแชทเอง
 */
test('กดไอคอนคอมเมนต์เลื่อนการ์ดแชทมาอยู่ในจอ ส่วนกดชื่องานไม่เลื่อนหน้า', async (t) => {
    const reveals = async (trigger) => {
        const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
        captureFetch();
        const calls = [];
        ui.taskModal.querySelector('[data-task-timeline]').scrollIntoView = (options) => calls.push(options);
        click(trigger(ui));
        await flush();

        return calls;
    };

    assert.deepEqual(await reveals((ui) => ui.boardTitle()), []);
    assert.deepEqual(await reveals((ui) => ui.boardComment()), [{block: 'nearest'}]);
});

test('ข้อความ realtime ใหม่ไม่ดึง scroll ถ้าผู้ใช้กำลังอ่านข้อความเก่า', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    captureFetch();
    const items = ui.taskModal.querySelector('[data-timeline-items]');
    Object.defineProperties(items, {
        scrollHeight: {configurable: true, value: 1000},
        clientHeight: {configurable: true, value: 300},
    });
    items.scrollTop = 100;

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 503,
        category: 'comment',
        task_id: 7,
        comment: {id: 903, author: 'เพื่อนร่วมงาน', note: 'ข้อความใหม่', at: 'ตอนนี้', is_comment: true},
    }}));

    assert.equal(items.scrollTop, 100);
});

test('Shift+Enter ขึ้นบรรทัดใหม่และต้องไม่ส่ง', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    ui.compose().value = 'บรรทัดแรก';
    const event = pressKey(ui.compose(), 'Enter', {shiftKey: true});
    await flush();

    assert.equal(fetches.commentPosts().length, 0);
    assert.equal(ui.compose().value, 'บรรทัดแรก');
    if (event) assert.equal(event.defaultPrevented, false);
});

test('ข้อความว่างหรือมีแต่ช่องว่างกด Enter แล้วต้องไม่ส่ง', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    ui.compose().value = '   \n  ';
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 0);
});

test('Enter ระหว่าง IME กำลังประกอบคำต้องไม่ส่ง', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    ui.compose().value = 'กำลังพิมพ์';
    pressKey(ui.compose(), 'Enter', {isComposing: true});
    await flush();

    assert.equal(fetches.commentPosts().length, 0);
    assert.equal(ui.compose().value, 'กำลังพิมพ์');
});

test('กด Enter รัว ๆ ระหว่างรอ response ต้องไม่เกิดคอมเมนต์ซ้ำ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch({defer: true});

    ui.compose().value = 'ส่งครั้งเดียว';
    pressKey(ui.compose(), 'Enter');
    pressKey(ui.compose(), 'Enter');
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 1);
    fetches.release();
    await flush();
});

test('ปุ่มส่งเดิมยังทำงานได้ตามปกติ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    ui.compose().value = 'ส่งด้วยปุ่ม';
    click(ui.sendUpdate());
    await flush();

    assert.equal(fetches.commentPosts().length, 1);
    assert.equal(ui.compose().value, '');
});

/*
 * แนบรูปในความคิดเห็น
 *
 * เก็บรูปที่เลือกไว้เป็นอาเรย์ของตัวเอง ไม่อ่านจาก input.files ตรง ๆ เพราะ FileList
 * แก้ไขไม่ได้ ผู้ใช้จึงเอารูปทีละใบออกไม่ได้เลยถ้าพึ่ง input อย่างเดียว
 */
const fakeImage = (window, name) => new window.File([new Uint8Array([1, 2, 3])], name, {type: 'image/png'});

const chooseImages = (ui, names) => {
    const input = ui.imageInput();
    // jsdom ไม่ให้เขียน input.files จึงต้องนิยาม property ทับเพื่อจำลองการเลือกไฟล์
    Object.defineProperty(input, 'files', {
        configurable: true,
        value: names.map((name) => fakeImage(ui.window, name)),
    });
    input.dispatchEvent(new ui.window.Event('change', {bubbles: true}));
};

test('รูปในคอมเมนต์เปิดเป็นกล่องดูรูปใน Workspace ไม่ใช่พาออกไปเปิด URL ของไฟล์', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 601,
        category: 'comment',
        task_id: 7,
        comment: {
            id: 951,
            author: 'เพื่อนร่วมงาน',
            note: 'ตามภาพครับ',
            at: 'ตอนนี้',
            images: [{url: '/media/comment-attachments/12', name: 'ภาพหน้าจอ.png'}],
        },
    }}));

    const thumbnail = ui.taskModal.querySelector('[data-open-comment-image]');
    assert.ok(thumbnail, 'รูปในฟองแชทต้องเป็นปุ่มเปิดกล่องดูรูป');
    assert.equal(thumbnail.tagName, 'BUTTON', 'ต้องไม่ใช่ลิงก์ที่พาผู้ใช้ออกจากบทสนทนา');

    click(thumbnail);

    const modal = ui.imageModal();
    assert.equal(modal.hidden, false);
    assert.equal(modal.querySelector('[data-comment-image-view]').getAttribute('src'), '/media/comment-attachments/12');
    assert.equal(modal.querySelector('[data-comment-image-name]').textContent, 'ภาพหน้าจอ.png');
    // ทางเปิดไฟล์จริงยังอยู่ สำหรับคนที่ต้องการโหลดหรือดูเต็มจอ
    assert.equal(modal.querySelector('[data-comment-image-source]').getAttribute('href'), '/media/comment-attachments/12');

    click(modal.querySelector('[data-close-comment-image]'));

    assert.equal(modal.hidden, true);
    // ปิดแล้วต้องไม่เหลือรูปเดิมค้างไว้ให้เห็นแวบหนึ่งตอนเปิดรูปใบถัดไป
    assert.equal(modal.querySelector('[data-comment-image-view]').getAttribute('src'), '');
    // Task Workspace ต้องยังเปิดอยู่ ผู้ใช้กลับไปอ่านบทสนทนาต่อได้ทันที
    assert.equal(ui.taskModal.hidden, false);
});

test('ไฟล์ภาพในรายการไฟล์แนบเปิด modal เดียวกับรูปคอมเมนต์ และเอกสารยังเป็นลิงก์เดิม', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    attachmentStore(ui.document)['7'] = {
        can_upload: false,
        files: [
            {name: 'PC - 1.png', url: '/media/task-attachments/1'},
            {name: 'PC - 2.jpg', url: '/media/task-attachments/2'},
            {name: 'สรุป.pdf', url: '/media/task-attachments/3'},
        ],
    };
    click(ui.boardTitle());

    const images = ui.taskModal.querySelectorAll('[data-open-attachment-image]');
    assert.equal(images.length, 2);
    assert.equal(images[0].hasAttribute('target'), false);
    const documentLink = ui.taskModal.querySelector('.task-inline-files a[href="/media/task-attachments/3"]');
    assert.equal(documentLink.getAttribute('target'), '_blank');

    click(images[0]);
    const modal = ui.imageModal();
    assert.equal(modal.hidden, false);
    assert.equal(modal.querySelector('[data-comment-image-view]').getAttribute('src'), '/media/task-attachments/1');
    assert.equal(modal.querySelector('[data-comment-image-name]').textContent, 'PC - 1.png');

    click(modal.querySelector('[data-close-comment-image]'));
    assert.equal(modal.hidden, true);
    assert.equal(ui.taskModal.hidden, false);
});

/** จำลองการวางจากคลิปบอร์ด — jsdom ไม่มี ClipboardEvent ที่ตั้ง files ได้ */
const pasteInto = (ui, target, files) => {
    const event = new ui.window.Event('paste', {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'clipboardData', {configurable: true, value: {files}});
    target.dispatchEvent(event);

    return event;
};

test('วางรูปจากคลิปบอร์ดลงช่องคอมเมนต์ได้ โดยยังเลือกจากไอคอนไฟล์ได้เหมือนเดิม', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    const pasted = pasteInto(ui, ui.compose(), [fakeImage(ui.window, 'ภาพหน้าจอ.png')]);

    assert.equal(pasted.defaultPrevented, true, 'การวางรูปต้องไม่ถูกแปะเป็นข้อความในช่องพิมพ์ด้วย');
    assert.equal(ui.previews().hidden, false);
    assert.equal(ui.previews().querySelectorAll('.task-timeline__preview').length, 1);

    // ทางเดิมต้องยังใช้ได้ และรูปจากทั้งสองทางต้องสะสมรวมกัน
    chooseImages(ui, ['จากไอคอน.png']);
    assert.equal(ui.previews().querySelectorAll('.task-timeline__preview').length, 2);
});

test('วางข้อความธรรมดายังทำงานปกติ และไฟล์ที่ไม่ใช่รูปถูกปฏิเสธ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    const text = pasteInto(ui, ui.compose(), []);
    assert.equal(text.defaultPrevented, false, 'การวางข้อความต้องปล่อยให้เบราว์เซอร์จัดการตามปกติ');

    const pdf = new ui.window.File([new Uint8Array([1])], 'เอกสาร.pdf', {type: 'application/pdf'});
    const rejected = pasteInto(ui, ui.compose(), [pdf]);

    assert.equal(rejected.defaultPrevented, false);
    assert.equal(ui.previews().querySelectorAll('.task-timeline__preview').length, 0);
});

test('รูปที่เลือกแสดงพรีวิวและเอาออกทีละใบได้', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    chooseImages(ui, ['หนึ่ง.png', 'สอง.png']);

    assert.equal(ui.previews().hidden, false);
    assert.equal(ui.previews().querySelectorAll('.task-timeline__preview').length, 2);

    click(ui.previews().querySelector('[data-remove-comment-image="0"]'));

    assert.equal(ui.previews().querySelectorAll('.task-timeline__preview').length, 1);
    assert.match(ui.previews().querySelector('img').alt, /สอง\.png/);
});

test('ส่งคอมเมนต์พร้อมรูปด้วย FormData และล้างพรีวิวหลังส่งสำเร็จ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    chooseImages(ui, ['หน้าจอ.png']);
    ui.compose().value = 'ตามภาพครับ';
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 1);
    const body = fetches.commentPosts()[0].options.body;
    assert.equal(body.get('message'), 'ตามภาพครับ');
    assert.equal(body.getAll('images[]').length, 1);

    assert.equal(ui.compose().value, '');
    assert.equal(ui.previews().hidden, true, 'พรีวิวต้องถูกล้างหลังส่งสำเร็จ');
});

/*
 * ภาพหน้าจอเปล่า ๆ เป็นการสื่อสารที่สมบูรณ์ในตัวเอง ไม่ควรบังคับให้พิมพ์อะไรกำกับ
 */
test('ส่งได้แม้ไม่มีข้อความ ถ้ามีรูปแนบอยู่', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    chooseImages(ui, ['เฉย.png']);
    ui.compose().value = '';
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 1);
    assert.equal(fetches.commentPosts()[0].options.body.get('message'), '');
});

test('เกินสี่รูปต้องถูกตัดออก ไม่ใช่ส่งไปให้เซิร์ฟเวอร์ปฏิเสธ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    ui.window.Swal = {fire: () => Promise.resolve({isConfirmed: true})};

    chooseImages(ui, ['1.png', '2.png', '3.png', '4.png', '5.png']);

    assert.equal(ui.previews().querySelectorAll('.task-timeline__preview').length, 4);
});

/*
 * ตอบกลับแบบ quote — เลือกข้อความหนึ่งแล้วพิมพ์ตอบกลับข้อความนั้นโดยเฉพาะ
 */
test('กดตอบกลับแสดงแถบอ้างอิงและแนบ reply_to_id ไปกับคอมเมนต์ที่ส่ง', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 700,
        category: 'comment',
        task_id: 7,
        comment: {id: 950, author: 'หัวหน้าโครงการ', note: 'ข้อความต้นทาง', at: 'ตอนนี้', is_comment: true},
    }}));

    click(ui.replyButton(950));
    assert.equal(ui.replyPreview().hidden, false);
    assert.match(ui.replyPreview().textContent, /หัวหน้าโครงการ/);
    assert.match(ui.replyPreview().textContent, /ข้อความต้นทาง/);

    const fetches = captureFetch();
    ui.compose().value = 'ตอบกลับตรงนี้ครับ';
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 1);
    assert.equal(fetches.commentPosts()[0].options.body.get('reply_to_id'), '950');
    assert.equal(ui.replyPreview().hidden, true, 'ส่งสำเร็จต้องล้างแถบตอบกลับ');
});

/*
 * บั๊กจริงที่ผู้ใช้รายงาน: ตอบกลับคอมเมนต์ที่มีแต่รูป แล้วแถบ "กำลังตอบกลับ"
 * เห็นแค่ชื่อคน ไม่มีทั้งรูปและคำบรรยาย เพราะคอมเมนต์รูปล้วนมี note เป็นค่าว่างได้
 */
test('ตอบกลับคอมเมนต์รูปล้วน แถบอ้างถึงต้องมีรูปย่อและคำว่า รูปภาพ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 702,
        category: 'comment',
        task_id: 7,
        comment: {
            id: 960,
            author: 'พันกร ศรีทอน',
            note: '',
            at: 'ตอนนี้',
            is_comment: true,
            images: [{url: '/media/comment-attachments/11', name: 'หน้าจอ.png'}],
        },
    }}));

    click(ui.replyButton(960));

    const preview = ui.replyPreview();
    assert.equal(preview.hidden, false);

    const thumb = preview.querySelector('[data-comment-reply-thumb] img');
    assert.ok(thumb, 'แถบอ้างถึงต้องมีรูปย่อของคอมเมนต์ต้นทาง');
    assert.match(thumb.getAttribute('src'), /comment-attachments\/11/);
    assert.equal(preview.querySelector('[data-comment-reply-thumb]').hidden, false);

    // คอมเมนต์รูปล้วนไม่มีข้อความ จึงต้องมีคำแทน ไม่ใช่ปล่อยว่าง
    assert.match(preview.textContent, /รูปภาพ/);

    click(preview.querySelector('[data-cancel-comment-reply]'));
    assert.equal(preview.querySelector('[data-comment-reply-thumb]').hidden, true, 'ยกเลิกแล้วรูปย่อต้องไม่ค้างไว้ให้การตอบกลับครั้งถัดไป');
    assert.equal(preview.querySelector('[data-comment-reply-thumb] img'), null);
});

/* ฟองที่ส่งไปแล้วก็ต้องเห็นรูปที่ถูกอ้างถึง ไม่ใช่เฉพาะแถบขณะพิมพ์ */
test('ฟองของการตอบกลับแสดงรูปย่อของข้อความต้นทางในบล็อกอ้างถึง', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 703,
        category: 'comment',
        task_id: 7,
        comment: {
            id: 961,
            author: 'เพื่อนร่วมงาน',
            note: 'รูปนี้ถูกแล้วครับ',
            at: 'ตอนนี้',
            is_comment: true,
            reply_to: {
                id: 960,
                author: 'พันกร ศรีทอน',
                note: '',
                images: [{url: '/media/comment-attachments/11', name: 'หน้าจอ.png'}],
            },
        },
    }}));

    const quote = ui.document.querySelector('[data-comment-id="961"] .task-timeline-entry__quote');
    assert.ok(quote, 'ฟองตอบกลับต้องมีบล็อกอ้างถึง');

    const thumb = quote.querySelector('.task-timeline-entry__quote-thumb');
    assert.ok(thumb, 'บล็อกอ้างถึงต้องแสดงรูปย่อของข้อความต้นทาง');
    assert.match(thumb.getAttribute('src'), /comment-attachments\/11/);
    assert.match(quote.textContent, /รูปภาพ/);
    assert.equal(quote.dataset.jumpToComment, '960', 'กดรูปย่อต้องเลื่อนไปต้นฉบับได้เหมือนเดิม');
});

test('ยกเลิกการตอบกลับซ่อนแถบและไม่แนบ reply_to_id', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 701,
        category: 'comment',
        task_id: 7,
        comment: {id: 951, author: 'เพื่อนร่วมงาน', note: 'ข้อความ', at: 'ตอนนี้', is_comment: true},
    }}));

    click(ui.replyButton(951));
    click(ui.replyPreview().querySelector('[data-cancel-comment-reply]'));
    assert.equal(ui.replyPreview().hidden, true);

    const fetches = captureFetch();
    ui.compose().value = 'ข้อความใหม่ ไม่ใช่การตอบกลับ';
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts()[0].options.body.get('reply_to_id'), null);
});

/*
 * ฉบับร่างที่พิมพ์ค้างไว้ยังไม่ส่งต้องแยกตามงาน — บั๊กจริงที่ผู้ใช้รายงาน: พิมพ์ในงานหนึ่งแล้วยังไม่ส่ง
 * เปิดงานอื่นต่อ ข้อความเดิมไปโผล่ในกล่องพิมพ์ของงานใหม่ เพราะ textarea เป็น DOM ตัวเดียวที่ใช้ซ้ำ
 * ทุกงาน (ดู switchComposeDraft ใน task-timeline.js)
 */
test('พิมพ์ข้อความค้างไว้ในงานหนึ่งแล้วเปิดงานอื่นโดยยังไม่ส่ง ต้องไม่เห็นข้อความเดิมของงานก่อนหน้า', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board', 7, [], {secondTaskId: 8});

    click(ui.boardTitleFor(7));
    ui.compose().value = 'สวัสดี';

    click(ui.boardTitleFor(8));
    assert.equal(ui.compose().value, '', 'ข้อความที่พิมพ์ไว้ในงานก่อนหน้าต้องไม่รั่วมาที่งานอื่น');

    click(ui.boardTitleFor(7));
    assert.equal(ui.compose().value, 'สวัสดี', 'กลับมางานเดิมต้องเห็นฉบับร่างที่พิมพ์ไว้คืนมาให้พิมพ์ต่อได้');
});

test('สลับไปงานอื่นต้องล้างการ์ดตอบกลับและรูปที่เลือกไว้ของงานก่อนหน้าไปด้วย', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board', 7, [], {secondTaskId: 8});
    click(ui.boardTitleFor(7));

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 800,
        category: 'comment',
        task_id: 7,
        comment: {id: 970, author: 'เพื่อนร่วมงาน', note: 'ข้อความต้นทาง', at: 'ตอนนี้', is_comment: true},
    }}));

    click(ui.replyButton(970));
    assert.equal(ui.replyPreview().hidden, false);
    chooseImages(ui, ['หน้าจอ.png']);
    assert.equal(ui.previews().hidden, false);

    click(ui.boardTitleFor(8));

    assert.equal(ui.replyPreview().hidden, true, 'การ์ดตอบกลับของงานก่อนต้องไม่ค้างอยู่ในงานใหม่');
    assert.equal(ui.previews().hidden, true, 'รูปที่เลือกไว้ในงานก่อนต้องไม่ค้างอยู่ในงานใหม่');
});

/*
 * ปักหมุด — ปักได้ทีละ 1 ข้อความต่องาน แสดงเป็นแถบด้านบนของไทม์ไลน์
 */
test('ปักหมุดคอมเมนต์แสดงแถบปักหมุด และเลิกปักหมุดซ่อนแถบ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());

    ui.document.dispatchEvent(new ui.window.CustomEvent('smartgoal:realtime-notification', {detail: {
        id: 710,
        category: 'comment',
        task_id: 7,
        comment: {id: 960, author: 'หัวหน้าแผนก', note: 'ข้อความสำคัญ', at: 'ตอนนี้', is_comment: true, pinned: false},
    }}));

    assert.equal(ui.pinnedBanner().hidden, true);

    globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ok: true, comment: {id: 960, pinned: true, pinned_at: 'ตอนนี้'}}),
    });

    click(ui.pinButton(960));
    await flush();

    assert.equal(ui.pinnedBanner().hidden, false);
    assert.match(ui.pinnedBanner().textContent, /หัวหน้าแผนก/);
    assert.match(ui.pinnedBanner().textContent, /ข้อความสำคัญ/);

    globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ok: true, comment: {id: 960, pinned: false, pinned_at: null}}),
    });

    click(ui.pinnedBanner().querySelector('[data-comment-pinned-unpin]'));
    await flush();

    assert.equal(ui.pinnedBanner().hidden, true);
});

/*
 * @mention — จำกัดเฉพาะคนในงานนี้ (mentionable ที่ฉีดผ่าน data-mentionable-data)
 */
test('พิมพ์ @ เปิดเมนูกล่าวถึงเฉพาะคนในงานนี้ เลือกชื่อแทรกลงข้อความ และส่งพร้อม mentions[]', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board', 7, [
        {id: 21, name: 'สมชาย ใจดี', avatar_url: null},
        {id: 22, name: 'สมหญิง รักงาน', avatar_url: null},
    ]);
    click(ui.boardTitle());

    const input = ui.compose();
    input.value = 'ฝากดูงานนี้ด้วยครับ @สม';
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new ui.window.Event('input', {bubbles: true}));

    const menu = ui.mentionMenu();
    assert.equal(menu.hidden, false);
    assert.equal(menu.querySelectorAll('[data-mention-option]').length, 2);

    click(menu.querySelector('[data-mention-option="21"]'));

    assert.equal(input.value, 'ฝากดูงานนี้ด้วยครับ @สมชาย ใจดี ');
    assert.equal(menu.hidden, true);

    const fetches = captureFetch();
    pressKey(input, 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 1);
    assert.deepEqual(fetches.commentPosts()[0].options.body.getAll('mentions[]'), ['21']);
});

test('Escape ปิดเมนูกล่าวถึงโดยไม่แทรกชื่อและไม่ส่งข้อความ', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board', 7, [
        {id: 21, name: 'สมชาย ใจดี', avatar_url: null},
    ]);
    click(ui.boardTitle());

    const input = ui.compose();
    input.value = '@สม';
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new ui.window.Event('input', {bubbles: true}));
    assert.equal(ui.mentionMenu().hidden, false);

    const fetches = captureFetch();
    pressKey(input, 'Escape');

    assert.equal(ui.mentionMenu().hidden, true);
    assert.equal(input.value, '@สม');
    assert.equal(fetches.commentPosts().length, 0);
});

test('mentionQueryAt จับคำค้นหลัง @ เฉพาะตอนกำลังพิมพ์คำนั้นอยู่จริง', () => {
    const typing = 'สวัสดี @สม';
    assert.deepEqual(mentionQueryAt(typing, typing.length), {start: typing.indexOf('@'), query: 'สม'});

    const email = 'อีเมลของฉันคือ user@example.com';
    assert.equal(mentionQueryAt(email, email.length), null, '@ กลางคำอย่างอีเมลต้องไม่เปิดเมนู');

    const finishedTyping = 'พิมพ์เสร็จแล้ว @สม ';
    assert.equal(mentionQueryAt(finishedTyping, finishedTyping.length), null, 'เคาะจบคำไปแล้วต้องไม่เปิดเมนูอีก');

    assert.deepEqual(mentionQueryAt('@', 1), {start: 0, query: ''});
});

test('filterMentionCandidates กรองตามชื่อและจำกัดไม่เกิน 8 รายการ', () => {
    const people = Array.from({length: 10}, (_, index) => ({id: index, name: `คน ${index}`}));
    assert.equal(filterMentionCandidates(people, '').length, 8);
    assert.deepEqual(filterMentionCandidates(people, '5').map((person) => person.id), [5]);
    assert.deepEqual(filterMentionCandidates(people, 'ไม่มีจริง'), []);
});

test('insertMention แทรก @ชื่อ ทับคำค้นและคืนตำแหน่ง caret ต่อจากชื่อ', () => {
    const text = 'ดูงานนี้ด้วย @สม ครับ';
    const start = text.indexOf('@');
    const end = start + '@สม'.length;

    const result = insertMention(text, {name: 'สมชาย ใจดี'}, start, end);

    assert.equal(result.text, 'ดูงานนี้ด้วย @สมชาย ใจดี  ครับ');
    assert.equal(result.caret, start + '@สมชาย ใจดี '.length);
});

test('extractMentionIds หาเฉพาะชื่อที่ปรากฏจริงและเป็นคนในรายชื่อที่อนุญาตเท่านั้น', () => {
    const candidates = [{id: 1, name: 'สมชาย'}, {id: 2, name: 'สมหญิง'}];
    assert.deepEqual(extractMentionIds('เชิญ @สมชาย และ @สมหญิง มาดูงานนี้', candidates), [1, 2]);
    assert.deepEqual(extractMentionIds('อีเมล user@สมชาย.com ไม่ใช่การกล่าวถึง', candidates), []);
    assert.deepEqual(extractMentionIds('ไม่มีใครถูกกล่าวถึงเลย', candidates), []);
});

test('splitMentionSegments แยกช่วง @ชื่อ ออกจากข้อความปกติโดยไม่ทำลายข้อความเดิม', () => {
    const segments = splitMentionSegments('เชิญ @สมชาย มาดูงานนี้ครับ', ['สมชาย']);
    assert.deepEqual(segments, [
        {text: 'เชิญ ', mention: false},
        {text: '@สมชาย', mention: true},
        {text: ' มาดูงานนี้ครับ', mention: false},
    ]);
});

/*
 * @all — กล่าวถึงทุกคนในงานนี้ ทั้งใน UI (ตัวเลือกในเมนู @) และผลลัพธ์ที่ส่งไปเซิร์ฟเวอร์
 */
test('mentionsEveryone ตรวจจับ "@all" เป็นคำสำรอง ไม่ปนกับคำอื่นที่ขึ้นต้นด้วย all', () => {
    assert.equal(mentionsEveryone('ประกาศ @all ช่วยดูด้วยครับ'), true);
    assert.equal(mentionsEveryone('@ALL ทุกคนโปรดทราบ'), true, 'ไม่สนตัวพิมพ์เล็กใหญ่');
    assert.equal(mentionsEveryone('งานนี้ @allowance เกินกำหนด'), false, 'คำอื่นที่ขึ้นต้นด้วย all ต้องไม่โดน');
    assert.equal(mentionsEveryone('ไม่มี mention เลย'), false);
});

test('splitMentionSegments ไฮไลต์ "@all" เป็น mention เสมอแม้ไม่มีชื่อจริงมาด้วย', () => {
    const segments = splitMentionSegments('ประกาศ @all ด่วน', []);
    assert.deepEqual(segments, [
        {text: 'ประกาศ ', mention: false},
        {text: '@all', mention: true},
        {text: ' ด่วน', mention: false},
    ]);
});

test('พิมพ์ @ เห็นตัวเลือกกล่าวถึงทุกคนในงานนี้ เลือกแล้วแทรก "@all" และส่งพร้อม mention_all', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board', 7, [
        {id: 21, name: 'สมชาย ใจดี', avatar_url: null},
    ]);
    click(ui.boardTitle());

    const input = ui.compose();
    input.value = 'ประกาศ @';
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new ui.window.Event('input', {bubbles: true}));

    const menu = ui.mentionMenu();
    assert.equal(menu.hidden, false);
    const allOption = menu.querySelector('[data-mention-option="all"]');
    assert.ok(allOption, 'ต้องมีตัวเลือกกล่าวถึงทุกคนในงานนี้ในเมนู @');
    assert.match(allOption.textContent, /ทุกคนในงานนี้/);

    click(allOption);
    assert.equal(input.value, 'ประกาศ @all ');
    assert.equal(menu.hidden, true);

    const fetches = captureFetch();
    pressKey(input, 'Enter');
    await flush();

    assert.equal(fetches.commentPosts().length, 1);
    assert.equal(fetches.commentPosts()[0].options.body.get('mention_all'), '1');
});

test('ไม่มีใครอื่นในงานนี้ให้กล่าวถึง เมนู @ ต้องไม่เสนอตัวเลือกกล่าวถึงทุกคน', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board', 7, []);
    click(ui.boardTitle());

    const input = ui.compose();
    input.value = '@';
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new ui.window.Event('input', {bubbles: true}));

    assert.equal(ui.mentionMenu().hidden, true);
});

test('ข้อความปกติที่ไม่มี @all ต้องไม่ส่ง mention_all ไปด้วย', async (t) => {
    const ui = await bootTimeline(t, 'http://localhost/my-tasks?view=board');
    click(ui.boardTitle());
    const fetches = captureFetch();

    ui.compose().value = 'ข้อความปกติ';
    pressKey(ui.compose(), 'Enter');
    await flush();

    assert.equal(fetches.commentPosts()[0].options.body.get('mention_all'), null);
});
