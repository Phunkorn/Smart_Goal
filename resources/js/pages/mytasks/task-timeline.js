import {taskStateStore} from './task-state-store.js';
import {canComposeComment, commentDeepLink, extractMentionIds, filterMentionCandidates, insertMention, mentionQueryAt, mentionsEveryone, prependComment, shouldMarkCommentsRead, shouldRevealComments, shouldSubmitOnEnter, splitMentionSegments, withoutTaskDeepLink} from './task-comments-model.js';
import {modalStack} from '../../components/modal-stack.js';
import {shouldSendUpdate} from './task-workspace-model.js';
import {reconcileTimelineItems} from './task-timeline-renderer.js';

(() => {
    const root = document.querySelector('[data-workspace]');
    const modal = document.querySelector('[data-task-modal]');
    const panel = modal?.querySelector('[data-task-timeline]');
    const managementNode = document.querySelector('[data-task-management-data]');
    if (!root || !modal || !panel || !managementNode) return;

    /*
     * ไทม์ไลน์ (อัปเดต + กิจกรรม) ของแต่ละงานถูกขอจาก server เมื่อเปิดงานนั้นครั้งแรก
     * (management[id].timeline_url) ไม่ได้ฝังมากับหน้าแล้ว เพราะการสร้างไทม์ไลน์ของทุกงาน
     * คือส่วนใหญ่ของเวลาที่หน้า "งานของฉัน" ใช้ก่อนเปิดได้
     * timelineLoads[id]: 'loading' | 'loaded' | 'failed' — ที่ยังไม่มีคีย์คือยังไม่เคยขอ
     */
    const timeline = {};
    const timelineLoads = {};
    const management = taskStateStore(document);
    const mentionable = JSON.parse(document.querySelector('[data-mentionable-data]')?.textContent || '{}');
    let taskId = null;
    let tab = 'updates';
    let pendingReply = null;
    let mentionState = null;

    /*
     * ข้อความที่พิมพ์ค้างไว้ยังไม่ส่ง แยกเก็บตามงาน (taskId -> ข้อความ)
     *
     * panel และ textarea เป็น DOM ชุดเดียวที่ถูกใช้ซ้ำกับทุกงาน (ดู taskId ด้านบน)
     * ถ้าสลับงานโดยไม่ย้ายค่าเดิมออกก่อน ข้อความที่พิมพ์ค้างไว้ของงานก่อนหน้าจะไปโผล่
     * ในกล่องพิมพ์ของงานที่เพิ่งเปิด เหมือนเป็นฉบับร่างของงานใหม่ทั้งที่ยังไม่ได้พิมพ์เลย
     */
    const drafts = {};
    let composeVersion = 0;
    const sending = new Set();
    const historyRequests = {};
    const historyFlights = {};
    const revisions = {};
    const readThrough = {};
    const pinRequests = {};
    const totals = {};
    document.querySelectorAll('[data-unread-persistent]').forEach((badge) => {
        totals[badge.dataset.unreadComments] = Number(badge.querySelector('strong')?.textContent) || 0;
    });
    const isViewing = (id) => String(taskId) === String(id) && tab === 'updates' && !modal.hidden;
    const touch = (id) => { revisions[id] = (revisions[id] || 0) + 1; };
    const commentsFor = (id) => (timeline[String(id)]?.updates || []).filter((item) => item.is_comment !== false);
    const syncBadges = (id) => {
        const count = totals[id] ?? commentsFor(id).length;
        const unread = Number(management[id]?.unread_comments || 0);
        document.querySelectorAll(`[data-unread-comments="${CSS.escape(String(id))}"]`).forEach((badge) => {
            if (!badge.hasAttribute('data-unread-persistent')) {
                if (!unread) badge.remove();
                else if (badge.querySelector('b')) badge.querySelector('b').textContent = String(unread);
                return;
            }
            const label = count ? `ดูคอมเมนต์ ${count} รายการ` : 'ยังไม่มีคอมเมนต์';
            if (badge.querySelector('strong')) badge.querySelector('strong').textContent = count ? String(count) : '-';
            badge.classList.toggle('has-comments', count > 0);
            badge.classList.toggle('has-unread', unread > 0);
            badge.dataset.commentLabel = label;
            badge.title = label;
            badge.setAttribute('aria-label', label + (unread ? ' และมีคอมเมนต์ใหม่ที่ยังไม่ได้อ่าน' : ''));
        });
    };
    const acceptComment = (id, comment, {unread = false} = {}) => {
        const exists = commentsFor(id).some((item) => String(item.id) === String(comment.id));
        // Duplicate delivery must not replace richer history/receipts with an older event.
        if (exists) return false;
        totals[id] = (totals[id] ?? commentsFor(id).length) + 1;
        prependComment(timeline, id, comment);
        touch(id);
        if (unread && management[id]) management[id].unread_comments = Number(management[id].unread_comments || 0) + 1;
        syncBadges(id);
        return true;
    };

    const switchComposeDraft = (nextTaskId) => {
        composeVersion += 1;
        const input = panel.querySelector('[data-task-update-note]');
        if (input && taskId) drafts[taskId] = input.value;

        // รูปที่เลือกไว้และการ์ดตอบกลับผูกกับงานก่อนหน้าเสมอ พกไปงานอื่นไม่ได้ ต้องล้างทุกครั้งที่สลับ
        clearImages();
        cancelReply();
        closeMentionMenu();

        if (input) input.value = drafts[nextTaskId] || '';
    };

    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[character]));
    const readerAvatar = (reader) => `<span class="task-timeline-reader" data-reader-id="${escapeHtml(reader.id)}" title="${escapeHtml(`${reader.name} อ่านแล้ว${reader.read_at ? ` · ${reader.read_at}` : ''}`)}">${reader.avatar_url ? `<img src="${escapeHtml(reader.avatar_url)}" alt="">` : escapeHtml(Array.from(reader.name || '?')[0] || '?')}</span>`;
    const readReceipts = (item) => {
        const readers = Array.isArray(item.readers) ? item.readers : [];
        if (!readers.length) return '';
        const visible = readers.slice(0, 4);
        const names = readers.map((reader) => reader.name).join(', ');
        const remainder = readers.length - visible.length;
        return `<div class="task-timeline-entry__readers" aria-label="อ่านแล้วโดย ${escapeHtml(names)}">${visible.map(readerAvatar).join('')}${remainder > 0 ? `<span class="task-timeline-reader task-timeline-reader--more">+${remainder}</span>` : ''}</div>`;
    };
    /**
     * รูปในฟองแชท
     *
     * url มาจาก TaskCommentPresenter ซึ่งสร้างจาก route ที่ตรวจสิทธิ์แล้ว
     * ไม่ใช่ path ในดิสก์ แต่ยัง escape ทุกค่าเพราะชื่อไฟล์มาจากผู้ใช้
     */
    const commentImages = (item) => {
        const images = Array.isArray(item.images) ? item.images : [];
        if (!images.length) return '';

        return `<div class="task-timeline-entry__images" data-comment-images>${images.map((image) => `<button type="button" class="task-timeline-entry__image" data-open-comment-image="${escapeHtml(image.url)}" data-image-name="${escapeHtml(image.name)}" title="ดูรูป ${escapeHtml(image.name)}"><img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.name)}" loading="lazy"></button>`).join('')}</div>`;
    };

    /**
     * ไฮไลต์ @ชื่อ ในข้อความ — แยกช่วงจาก splitMentionSegments() (pure function ไม่รู้จัก DOM)
     * แล้วค่อย escape ทีละชิ้นที่นี่ เพื่อไม่ให้ข้อความของผู้ใช้ปนกับ HTML ที่ห่อ mention
     */
    const noteHtml = (item) => {
        const note = String(item.note ?? '');
        if (!note.trim()) return '';

        const names = (Array.isArray(item.mentions) ? item.mentions : []).map((mention) => mention.name);
        const html = splitMentionSegments(note, names)
            .map((segment) => segment.mention
                ? `<span class="task-timeline-mention">${escapeHtml(segment.text)}</span>`
                : escapeHtml(segment.text))
            .join('');

        return `<p>${html}</p>`;
    };

    /*
     * ข้อความต้นทางอาจเป็นรูปล้วน ๆ ก็ได้ เพราะ TaskCommentController ยอมให้คอมเมนต์ไม่มีข้อความ
     * ได้ (required_without:images) ถ้าเรนเดอร์แค่ note บล็อกอ้างถึงจะกลายเป็นกล่องเปล่า
     * ที่มีแต่ชื่อคน ผู้อ่านจึงไม่รู้ว่ากำลังพูดถึงรูปไหน
     */
    const replyImages = (source) => Array.isArray(source?.images) ? source.images : [];

    /** คำแทนข้อความเมื่อต้นทางมีแต่รูป เลียนแบบ LINE/Messenger คือบอกชนิดของสิ่งที่ถูกอ้างถึง */
    const replyLabel = (source) => {
        const note = String(source?.note || '').trim();
        if (note) return note;

        const count = replyImages(source).length;
        if (!count) return '';

        return count > 1 ? `รูปภาพ ${count} รูป` : 'รูปภาพ';
    };

    // ข้อความต้นทางที่กำลังตอบกลับ กดแล้วเลื่อนไปดูต้นฉบับในไทม์ไลน์
    const replyQuote = (item) => {
        if (!item.reply_to) return '';

        const [thumb] = replyImages(item.reply_to);
        // รูปย่อเป็นส่วนประกอบของปุ่ม jump ไม่ใช่ปุ่มซ้อน จึงเป็น alt="" ตามมาตรฐาน ARIA
        const thumbHtml = thumb
            ? `<img class="task-timeline-entry__quote-thumb" src="${escapeHtml(thumb.url)}" alt="" loading="lazy">`
            : '';

        return `<button type="button" class="task-timeline-entry__quote" data-jump-to-comment="${escapeHtml(item.reply_to.id)}">${thumbHtml}<span class="task-timeline-entry__quote-body"><strong>${escapeHtml(item.reply_to.author)}</strong><span class="task-timeline-entry__quote-text">${escapeHtml(replyLabel(item.reply_to))}</span></span></button>`;
    };

    // ปุ่มตอบกลับ/ปักหมุด แสดงเฉพาะคนที่คอมเมนต์ได้ (สิทธิ์เดียวกัน ตามที่ตกลงไว้)
    const commentActions = (item, taskManagement) => {
        if (item.is_comment !== true || !canComposeComment(taskManagement)) return '';

        const pinAttr = item.pinned ? 'data-unpin-comment' : 'data-pin-comment';
        const pinLabel = item.pinned ? 'เลิกปักหมุด' : 'ปักหมุด';
        const pinIcon = item.pinned ? 'bi-pin-angle-fill' : 'bi-pin-angle';

        return `<div class="task-timeline-entry__actions">
            <button type="button" data-reply-comment="${escapeHtml(item.id)}" title="ตอบกลับ" aria-label="ตอบกลับ"><i class="bi bi-reply-fill" aria-hidden="true"></i></button>
            <button type="button" ${pinAttr}="${escapeHtml(item.id)}" title="${pinLabel}" aria-label="${pinLabel}"><i class="bi ${pinIcon}" aria-hidden="true"></i></button>
        </div>`;
    };

    // ฟองที่มีแต่รูปไม่ต้องมีย่อหน้าข้อความว่างมาดันความสูง
    const entry = (item) => `<article class="task-timeline-entry${item.is_comment === true && item.is_mine ? ' is-mine' : ''}${item.pinned ? ' is-pinned' : ''}" data-comment-id="${escapeHtml(item.id)}"><span class="task-timeline-entry__avatar">${item.avatar_url ? `<img src="${escapeHtml(item.avatar_url)}" alt="">` : escapeHtml(Array.from(item.author || '?')[0] || '?')}</span><div class="task-timeline-entry__content"><strong>${escapeHtml(item.author)}</strong><div class="task-timeline-entry__bubble">${item.pinned ? '<span class="task-timeline-entry__pin-flag"><i class="bi bi-pin-angle-fill" aria-hidden="true"></i> ปักหมุดไว้</span>' : ''}${replyQuote(item)}${noteHtml(item)}${commentImages(item)}</div><small>${escapeHtml(item.at)}</small>${commentActions(item, management[String(taskId)])}${readReceipts(item)}</div></article>`;
    const compose = panel.querySelector('.task-timeline__compose');
    const lockedNotice = panel.querySelector('[data-comment-locked]');

    /*
     * ระหว่างรอไทม์ไลน์ของงานนี้ ห้ามบอกว่า "ยังไม่มีรายการ" เพราะผู้ใช้จะเข้าใจว่างานนี้ไม่มีอะไรเลย
     * ถ้าโหลดไม่สำเร็จก็ต้องบอกตรง ๆ และการเปิดงานครั้งถัดไปจะขอใหม่ (loadTimeline)
     */
    const emptyLabel = () => {
        const load = timelineLoads[String(taskId)];
        if (load === 'loading') return 'กำลังโหลด...';
        if (load === 'failed') return 'โหลดรายการไม่สำเร็จ ลองเปิดงานนี้อีกครั้ง';
        return tab === 'activity' ? 'ยังไม่มีรายการกิจกรรม'
            : management[String(taskId)]?.can_view_comments === false ? 'ไม่มีสิทธิ์อ่านความคิดเห็น' : 'ยังไม่มีรายการอัปเดต';
    };

    const isNearBottom = (items) => items.scrollHeight - items.scrollTop - items.clientHeight <= 48;

    const pinnedBanner = () => panel.querySelector('[data-comment-pinned]');

    const renderPinnedBanner = () => {
        const banner = pinnedBanner();
        if (!banner) return;

        const pinned = (timeline[String(taskId)]?.updates || []).find((item) => item.pinned === true);
        banner.hidden = !pinned;
        if (!pinned) return;

        banner.querySelector('[data-comment-pinned-author]').textContent = pinned.author;
        banner.querySelector('[data-comment-pinned-note]').textContent = String(pinned.note || '').slice(0, 140);
        banner.querySelector('[data-comment-pinned-jump]').dataset.jumpToComment = pinned.id;
        banner.querySelector('[data-comment-pinned-unpin]').dataset.unpinComment = pinned.id;
    };

    const render = ({scroll = 'preserve'} = {}) => {
        const entries = timeline[String(taskId)]?.[tab] || [];
        const visibleEntries = tab === 'updates' ? [...entries].reverse() : entries;
        const items = panel.querySelector('[data-timeline-items]');
        const previousScrollTop = items.scrollTop;
        panel.hidden = false;
        panel.querySelectorAll('[data-timeline-tab]').forEach((button) => {
            const active = button.dataset.timelineTab === tab;
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', String(active));
        });
        reconcileTimelineItems(items, visibleEntries.map((item, index) => ({id: item.id ?? `activity-${index}`, html: entry(item)})),
            `${taskId}:${tab}`, `<p class="task-timeline-empty">${emptyLabel()}</p>`);
        if (tab === 'updates') {
            if (scroll === 'bottom') {
                items.scrollTop = items.scrollHeight;
            } else {
                items.scrollTop = previousScrollTop;
            }
        }
        const taskManagement = management[String(taskId)];
        const canCompose = canComposeComment(taskManagement);
        const sendButton = panel.querySelector('[data-submit-task-update]');
        if (sendButton) sendButton.disabled = sending.has(String(taskId));
        if (compose) compose.hidden = tab !== 'updates' || !canCompose;
        if (lockedNotice) {
            lockedNotice.hidden = tab !== 'updates'
                || canCompose
                || taskManagement?.transitions?.is_final !== true;
        }
        if (tab === 'updates') renderPinnedBanner();
    };

    const updateNotificationCount = (count) => {
        const value = Number(count || 0);
        document.querySelectorAll('[data-notification-count]').forEach((badge) => {
            badge.textContent = value > 99 ? '99+' : String(value);
            badge.hidden = value === 0;
        });
        document.querySelectorAll('[data-notification-summary]').forEach((summary) => {
            summary.textContent = `${value} รายการ`;
            summary.classList.toggle('amber', value > 0);
            summary.classList.toggle('gray', value === 0);
        });
    };

    const markRead = async (id = String(taskId)) => {
        if (!isViewing(id)) return;
        const url = management[id]?.read_comments_url;
        const throughId = Math.max(0, ...commentsFor(id).map((item) => Number(item.id) || 0));
        if (!url) return;
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {'Accept': 'application/json', 'Content-Type': 'application/json', 'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]')?.content || ''},
                body: JSON.stringify({latest_comment_id: throughId}),
            });
            if (!response.ok) return;
            const payload = await response.json();
            if (payload.task_id != null && String(payload.task_id) !== id) return;
            if (throughId < (readThrough[id] || 0)) return;
            readThrough[id] = Math.max(throughId, Number(payload.latest_comment_id || 0));
            touch(id);
            // Preserve unread messages delivered while this request was in flight.
            const newer = commentsFor(id).filter((item) => Number(item.id) > readThrough[id] && !item.is_mine).length;
            if (management[id]) management[id].unread_comments = Math.max(newer, Number(payload.unread_comments || 0));
            syncBadges(id);
            if (isViewing(id)) updateNotificationCount(payload.unread_count);
            mergeReceipts(id, payload.receipts);
        } catch (_) {
            // Keep history and unread state; retry on the next explicit read.
        }
    };

    const reconcileHistory = async (id, shouldRead = false, scroll = 'preserve') => {
        const url = management[id]?.comments_history_url;
        if (!url) { if (shouldRead) markRead(id); return; }
        const revision = revisions[id] || 0;
        const pending = historyFlights[id];
        if (pending?.revision === revision) {
            pending.shouldRead ||= shouldRead;
            pending.scroll = scroll;
            return;
        }
        const flight = historyFlights[id] = {revision, shouldRead, scroll};
        const request = historyRequests[id] = (historyRequests[id] || 0) + 1;
        try {
            const response = await fetch(url, {headers: {'Accept': 'application/json'}, cache: 'no-store'});
            if (!response.ok) return;
            const payload = await response.json();
            if (historyRequests[id] !== request || String(payload.task_id) !== id || !Array.isArray(payload.comments)) return;
            // A send, realtime event or pin changed this task after the GET started.
            if ((revisions[id] || 0) !== revision) {
                if (isViewing(id)) reconcileHistory(id, flight.shouldRead, flight.scroll);
                return;
            }
            payload.comments.forEach((comment) => prependComment(timeline, id, comment));
            totals[id] = commentsFor(id).length;
            readThrough[id] = Math.max(readThrough[id] || 0, Number(payload.read_through_id || 0));
            if (management[id]) management[id].unread_comments = commentsFor(id).filter((item) => Number(item.id) > readThrough[id] && !item.is_mine).length;
            syncBadges(id);
            if (isViewing(id)) {
                render({scroll: flight.scroll});
                if (flight.shouldRead) markRead(id);
            }
        } catch (_) {
            // A failed refresh must never erase the page-load history.
        } finally {
            if (historyFlights[id] === flight) delete historyFlights[id];
        }
    };

    /*
     * ขอไทม์ไลน์ของงานนี้ครั้งแรกที่เปิด แล้วเก็บไว้ใช้ตลอดอายุหน้า (ครั้งต่อไปไม่ขอซ้ำ)
     *
     * รวมเข้ากับของที่มีอยู่ผ่าน prependComment เหมือน reconcileHistory คอมเมนต์ที่มาทาง realtime
     * หรือที่เพิ่งส่งระหว่างรอจึงไม่หาย ถ้ามีการส่ง/ปักหมุด/realtime ระหว่างที่ request ค้างอยู่
     * ให้ขอใหม่ เพื่อไม่ให้ข้อมูลเก่าจาก server ทับสถานะที่เพิ่งเปลี่ยน
     */
    const loadTimeline = async (id) => {
        if (timelineLoads[id] === 'loading' || timelineLoads[id] === 'loaded') return;
        const url = management[id]?.timeline_url;
        if (!url) return;
        timelineLoads[id] = 'loading';
        const revision = revisions[id] || 0;
        try {
            const response = await fetch(url, {headers: {'Accept': 'application/json'}, cache: 'no-store'});
            if (!response.ok) throw new Error('timeline');
            const payload = await response.json();
            if (String(payload.task_id) !== id || !Array.isArray(payload.updates) || !Array.isArray(payload.activity)) throw new Error('timeline');
            if ((revisions[id] || 0) !== revision) {
                delete timelineLoads[id];
                if (String(taskId) === id && !modal.hidden) loadTimeline(id);
                return;
            }
            timeline[id] ||= {updates: [], activity: []};
            payload.updates.forEach((item) => prependComment(timeline, id, item));
            timeline[id].activity = payload.activity;
            timelineLoads[id] = 'loaded';
        } catch (_) {
            timelineLoads[id] = 'failed';
        }
        if (String(taskId) !== id || modal.hidden) return;
        const followLatest = tab === 'updates' && isNearBottom(panel.querySelector('[data-timeline-items]'));
        render({scroll: followLatest ? 'bottom' : 'preserve'});
    };

    /*
     * พาการ์ดแชทมาอยู่ในจอเมื่อผู้ใช้ตั้งใจเปิดมาอ่านแชท
     *
     * บนจอแคบการ์ดเรียงลงมาเป็นชั้นเดียว การ์ดแชทอยู่ใต้ข้อมูลงานและไฟล์แนบ ส่วนบน Desktop
     * การ์ดอยู่ในจออยู่แล้ว block: 'nearest' จึงไม่ขยับอะไร
     * ต้องรอหนึ่งเฟรม เพราะ modalStack โฟกัสตัวควบคุมแรกของโมดัลใน requestAnimationFrame
     * ซึ่งดึงหน้ากลับขึ้นไปบนสุด เฟรมที่ขอทีหลังทำงานทีหลังเสมอ
     */
    const revealTimeline = () => requestAnimationFrame(() => panel.scrollIntoView?.({block: 'nearest'}));

    const selectUpdates = (source) => {
        tab = 'updates';
        document.body.dataset.realtimeTaskId = String(taskId);
        loadTimeline(String(taskId));
        render({scroll: 'bottom'});
        document.dispatchEvent(new CustomEvent('smartgoal:realtime-refresh'));
        reconcileHistory(String(taskId), shouldMarkCommentsRead(source, tab), 'bottom');
        if (shouldRevealComments(source)) revealTimeline();
    };

    const receiptsKey = (readers) => JSON.stringify(Array.isArray(readers) ? readers : []);

    /*
     * วาดเฉพาะแถว "อ่านแล้ว" ของฟองที่รายชื่อคนอ่านเปลี่ยนจริง
     *
     * realtime-sync ส่งรายชื่อคนอ่านของงานที่เปิดอยู่มาทุกรอบ (ทุก 3 วินาที) แม้ไม่มีอะไรเปลี่ยน
     * ของเดิม render() ใหม่ทั้งรายการทุกรอบ ฟอง รูป และ avatar ทุกใบจึงถูกสร้างและโหลดซ้ำ
     * รายการแชทเลยกระพริบตลอดเวลาที่เปิดงานค้างไว้
     */
    const mergeReceipts = (receiptTaskId, receipts) => {
        const updates = timeline[String(receiptTaskId)]?.updates;
        if (!updates || !receipts) return;

        const changed = updates.filter((item) => {
            if (item.is_comment === false) return false;

            const readers = receipts[String(item.id)] || [];
            if (receiptsKey(item.readers) === receiptsKey(readers)) return false;

            item.readers = readers;
            return true;
        });
        if (changed.length) touch(String(receiptTaskId));
        if (!changed.length || String(taskId) !== String(receiptTaskId) || tab !== 'updates' || modal.hidden) return;

        const items = panel.querySelector('[data-timeline-items]');
        const followLatest = isNearBottom(items);
        const heightBefore = items.scrollHeight;
        render();
        // แถวคนอ่านเพิ่มความสูงใต้ฟอง คนที่อยู่ท้ายรายการอยู่แล้วต้องยังเห็นข้อความล่าสุดครบ
        if (followLatest && items.scrollHeight > heightBefore) items.scrollTop = items.scrollHeight;
    };

    const triggerTaskId = (trigger) => trigger?.dataset.taskId
        || trigger?.closest('[data-row]')?.dataset.id
        || trigger?.closest('[data-board-task]')?.dataset.taskId;

    document.addEventListener('click', (event) => {
        // popover ของ @mention ปิดเมื่อคลิกนอกช่องพิมพ์และนอกตัวเมนูเอง
        if (mentionState && !event.target.closest('.task-timeline__note-wrap')) closeMentionMenu();

        const trigger = event.target.closest('[data-open-task-modal]');
        const openedTaskId = triggerTaskId(trigger);
        if (openedTaskId) {
            const nextTaskId = String(openedTaskId);
            if (nextTaskId !== taskId) switchComposeDraft(nextTaskId);
            taskId = nextTaskId;
            // ปุ่มคอลัมน์คอมเมนต์ประกาศแท็บที่ต้องการไว้ที่ตัวมันเอง เปิดจากชื่องานยังเป็นการเปิดงานเฉย ๆ
            selectUpdates(trigger.dataset.taskTab === 'updates' ? 'comment-icon' : 'modal');
        }

        const button = event.target.closest('[data-timeline-tab]');
        if (!button || !taskId) return;
        tab = button.dataset.timelineTab;
        loadTimeline(String(taskId));
        render({scroll: tab === 'updates' ? 'bottom' : 'preserve'});
        if (tab === 'updates') reconcileHistory(String(taskId), true, 'bottom');
    });

    const replyPreviewNode = () => panel.querySelector('[data-comment-reply-preview]');

    const startReply = (source) => {
        pendingReply = {id: source.id, author: source.author, note: source.note};
        const box = replyPreviewNode();
        if (box) {
            box.hidden = false;
            box.querySelector('[data-comment-reply-author]').textContent = source.author;
            box.querySelector('[data-comment-reply-note]').textContent = replyLabel(source).slice(0, 140);

            /*
             * ช่องรูปย่อถูกเติมและล้างที่นี่ที่เดียว การตอบกลับครั้งถัดไปต้องไม่เห็นรูปเก่าค้าง
             * จึงล้างทุกครั้งก่อน ไม่ใช่เฉพาะตอนมีรูป
             */
            const thumbBox = box.querySelector('[data-comment-reply-thumb]');
            if (thumbBox) {
                const [thumb] = replyImages(source);
                thumbBox.textContent = '';
                thumbBox.hidden = !thumb;
                if (thumb) {
                    const image = document.createElement('img');
                    image.src = thumb.url;
                    image.alt = '';
                    image.loading = 'lazy';
                    thumbBox.append(image);
                }
            }
        }
        panel.querySelector('[data-task-update-note]')?.focus();
    };

    const cancelReply = () => {
        pendingReply = null;
        const box = replyPreviewNode();
        if (!box) return;

        box.hidden = true;
        // ล้างรูปทิ้งด้วย ไม่งั้นการตอบกลับครั้งถัดไปจะเห็นรูปเก่าค้างอยู่ในกรอบก่อน DOM จะถูกเขียนทับ
        const thumbBox = box.querySelector('[data-comment-reply-thumb]');
        if (thumbBox) {
            thumbBox.textContent = '';
            thumbBox.hidden = true;
        }
    };

    const scrollToComment = (id) => {
        const target = panel.querySelector(`[data-comment-id="${CSS.escape(String(id))}"]`);
        if (!target) return;
        target.scrollIntoView({block: 'center', behavior: 'smooth'});
        target.classList.add('is-flash');
        setTimeout(() => target.classList.remove('is-flash'), 1200);
    };

    /** อัปเดตสถานะปักหมุดใน state ฝั่ง client ให้ตรงกับสิ่งที่ server ยืนยันกลับมา (ปักได้ทีละ 1 ข้อความ) */
    const applyPinResult = (id, comment) => {
        (timeline[String(id)]?.updates || []).forEach((item) => {
            if (item.is_comment !== true) return;
            item.pinned = comment.pinned === true && String(item.id) === String(comment.id);
            if (String(item.id) === String(comment.id)) item.pinned_at = comment.pinned_at;
        });
    };

    const togglePin = async (commentId, pin) => {
        const id = String(taskId);
        if (pinRequests[id]) return;
        const template = pin ? management[id]?.pin_comment_url : management[id]?.unpin_comment_url;
        const url = template?.replace('__COMMENT__', commentId);
        if (!url) return;
        pinRequests[id] = true;
        touch(id);

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {'Accept': 'application/json', 'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]')?.content || ''},
            });
            if (!response.ok) throw new Error();
            const payload = await response.json();
            touch(id);
            applyPinResult(id, payload.comment);
            if (isViewing(id)) render();
        } catch (_) {
            window.Swal?.fire({icon: 'error', title: pin ? 'ปักหมุดไม่สำเร็จ' : 'เลิกปักหมุดไม่สำเร็จ'});
        } finally {
            pinRequests[id] = false;
        }
    };

    panel.addEventListener('click', (event) => {
        const replyButton = event.target.closest('[data-reply-comment]');
        if (replyButton) {
            const source = (timeline[String(taskId)]?.updates || [])
                .find((item) => String(item.id) === String(replyButton.dataset.replyComment));
            if (source) startReply(source);
            return;
        }

        const pinButton = event.target.closest('[data-pin-comment]');
        if (pinButton) { togglePin(pinButton.dataset.pinComment, true); return; }

        const unpinButton = event.target.closest('[data-unpin-comment]');
        if (unpinButton) { togglePin(unpinButton.dataset.unpinComment, false); return; }

        const jumpButton = event.target.closest('[data-jump-to-comment]');
        if (jumpButton) { scrollToComment(jumpButton.dataset.jumpToComment); return; }
    });

    panel.querySelector('[data-cancel-comment-reply]')?.addEventListener('click', cancelReply);

    /**
     * ปุ่มส่งและปุ่ม Enter ใช้เส้นทางเดียวกันทั้งหมด รวมถึงการกันกดซ้ำ
     * แยก pending ตาม Task เพื่อยังเปิดหรือส่งข้อความของงานอื่นได้ระหว่างรอ
     */
    /*
     * รูปที่เลือกไว้แต่ยังไม่ได้ส่ง
     *
     * เก็บเป็นอาเรย์ของตัวเอง ไม่อ่านจาก input.files ตรง ๆ เพราะ FileList แก้ไขไม่ได้
     * ผู้ใช้จึงเอารูปทีละใบออกจากที่เลือกไว้ไม่ได้เลยถ้าพึ่ง input อย่างเดียว
     */
    let pendingImages = [];
    const MAX_IMAGES = 4;

    /*
     * ใช้ URL ของหน้าต่างที่เอกสารนี้อยู่ ไม่ใช่ global
     *
     * object URL ผูกกับ document ที่สร้างมัน การหยิบจาก view เดียวกันจึงถูกต้องกว่า
     * และทำให้โมดูลนี้ทำงานได้ในสภาพแวดล้อมที่ global URL เป็นคนละตัวกับของหน้าต่าง
     */
    const view = () => panel.ownerDocument?.defaultView ?? globalThis;

    const imageInput = () => panel.querySelector('[data-comment-image-input]');
    const previewBox = () => panel.querySelector('[data-comment-image-preview]');

    const renderPreviews = () => {
        const box = previewBox();
        if (!box) return;

        // ปล่อย object URL ของรอบก่อนก่อนสร้างชุดใหม่ ไม่งั้นหน่วยความจำรั่วทุกครั้งที่เลือกรูป
        box.querySelectorAll('img[src^="blob:"]').forEach((img) => view().URL.revokeObjectURL(img.src));
        box.innerHTML = '';
        box.hidden = pendingImages.length === 0;

        pendingImages.forEach((file, index) => {
            const item = document.createElement('span');
            item.className = 'task-timeline__preview';

            const image = document.createElement('img');
            image.src = view().URL.createObjectURL(file);
            image.alt = file.name;

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'task-timeline__preview-remove';
            remove.dataset.removeCommentImage = String(index);
            remove.setAttribute('aria-label', `เอารูป ${file.name} ออก`);
            remove.innerHTML = '<i class="bi bi-x-lg" aria-hidden="true"></i>';

            item.append(image, remove);
            box.append(item);
        });
    };

    const clearImages = () => {
        pendingImages = [];
        const input = imageInput();
        if (input) input.value = '';
        renderPreviews();
    };

    /*
     * รูปเข้ามาได้สองทาง คือเลือกจากไอคอนไฟล์ และวางด้วย Ctrl + V
     * ทั้งสองทางต้องผ่านเพดานจำนวนและการแจ้งเตือนชุดเดียวกัน จึงรวมไว้ที่ฟังก์ชันนี้ที่เดียว
     */
    const addImages = (incoming) => {
        if (!incoming.length) return false;

        const room = MAX_IMAGES - pendingImages.length;

        if (incoming.length > room) {
            window.Swal?.fire({icon: 'info', title: `แนบได้สูงสุด ${MAX_IMAGES} รูปต่อหนึ่งข้อความ`});
        }

        pendingImages = [...pendingImages, ...incoming.slice(0, Math.max(0, room))];
        renderPreviews();

        return true;
    };

    panel.addEventListener('change', (event) => {
        if (!event.target.matches('[data-comment-image-input]')) return;

        addImages([...event.target.files]);
        // ล้างค่า input เสมอ เพื่อให้เลือกไฟล์เดิมซ้ำแล้วยัง fire change อีกครั้ง
        event.target.value = '';
    });

    /*
     * วางรูปจากคลิปบอร์ดลงในช่องพิมพ์ได้เลย (Ctrl + V) เช่นภาพหน้าจอที่เพิ่งกดมา
     *
     * รับเฉพาะชนิดที่ฟองแชทเรนเดอร์ได้จริงและ TaskCommentController ยอมรับ
     * ส่วนการวางข้อความต้องทำงานตามปกติ จึงกัน default เฉพาะตอนที่มีรูปติดมาด้วยเท่านั้น
     */
    const PASTEABLE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

    panel.addEventListener('paste', (event) => {
        if (!event.target.matches('[data-task-update-note]')) return;

        const files = [...(event.clipboardData?.files || [])]
            .filter((file) => PASTEABLE_IMAGE_TYPES.includes(file.type));

        if (addImages(files)) event.preventDefault();
    });

    panel.addEventListener('click', (event) => {
        const remove = event.target.closest('[data-remove-comment-image]');
        if (!remove) return;

        pendingImages.splice(Number(remove.dataset.removeCommentImage), 1);
        renderPreviews();
    });

    /*
     * ดูรูปในคอมเมนต์และไฟล์แนบงานด้วยกล่องเดียวกัน
     *
     * ใช้ modalStack ตัวเดียวกับกล่องอื่นใน Workspace เพื่อให้การนับชั้น การล็อก body
     * ปุ่ม Escape และการคืนโฟกัสกลับไปที่รูปที่กด เป็นของเจ้าของเดียวกันทั้งหน้า
     */
    const imageModal = () => panel.ownerDocument.querySelector('[data-comment-image-modal]');
    const layers = () => modalStack(panel.ownerDocument);

    const closeImageModal = () => {
        const modal = imageModal();
        if (!modal) return;

        layers().close(modal);
        // ปล่อยรูปทิ้งเมื่อปิด ไม่ให้รูปเดิมค้างอยู่ตอนเปิดรูปใบถัดไป
        modal.querySelector('[data-comment-image-view]')?.setAttribute('src', '');
    };

    panel.ownerDocument.addEventListener('click', (event) => {
        const trigger = event.target.closest('[data-open-comment-image], [data-open-attachment-image]');
        const modal = imageModal();
        if (!modal) return;

        if (trigger) {
            event.preventDefault();
            const url = trigger.dataset.openCommentImage || trigger.dataset.openAttachmentImage;
            const name = trigger.dataset.imageName || 'รูปภาพ';
            const view = modal.querySelector('[data-comment-image-view]');
            if (view) {
                view.src = url;
                view.alt = name;
            }
            modal.querySelector('[data-comment-image-name]').textContent = name;
            modal.querySelector('[data-comment-image-source]')?.setAttribute('href', url);
            layers().open(modal, trigger);

            return;
        }

        // คลิกพื้นหลังของกล่อง (ไม่ใช่ตัวการ์ด) ถือเป็นการปิด เหมือนกล่องอื่นในหน้านี้
        if ((event.target === modal && layers().isTop(modal)) || event.target.closest('[data-close-comment-image]')) {
            closeImageModal();
        }
    });

    imageModal()?.addEventListener('modalstack:dismiss', closeImageModal);

    const sendUpdate = async () => {
        const input = panel.querySelector('[data-task-update-note]');
        const button = panel.querySelector('[data-submit-task-update]');
        if (!input || !button) return;

        const id = String(taskId);
        const sentComposeVersion = composeVersion;
        const message = input.value.trim();
        const url = management[id]?.comment_url;
        // Guard the source task even when the shared composer switches tasks.
        if (!shouldSendUpdate({taskId, url, message, pending: sending.has(id), imageCount: pendingImages.length})) return;
        sending.add(id);
        button.disabled = true;
        try {
            // ต้องเป็น FormData เมื่อมีไฟล์ และห้ามตั้ง Content-Type เอง
            // เบราว์เซอร์เป็นผู้ใส่ boundary ของ multipart ให้ ถ้าเขียนทับจะพังทั้งคำขอ
            const body = new FormData();
            body.append('message', message);
            pendingImages.forEach((file) => body.append('images[]', file));
            if (pendingReply) body.append('reply_to_id', pendingReply.id);
            extractMentionIds(message, mentionable[String(taskId)] || [])
                .forEach((id) => body.append('mentions[]', id));
            // "@all" คือคำสำรอง ไม่ใช่ผู้ใช้จริง เซิร์ฟเวอร์คำนวณรายชื่อผู้รับใหม่เองจาก mention_all
            if (mentionsEveryone(message)) body.append('mention_all', '1');

            const response = await fetch(url, {
                method: 'POST',
                headers: {'Accept': 'application/json', 'X-CSRF-TOKEN': document.querySelector('meta[name="csrf-token"]')?.content || ''},
                body,
            });
            if (!response.ok) throw new Error();
            const payload = await response.json();
            acceptComment(id, payload.comment);
            if (String(taskId) === id) {
                // Do not erase a draft typed after leaving and returning to this task.
                if (composeVersion === sentComposeVersion && input.value.trim() === message) {
                    input.value = '';
                    drafts[id] = '';
                }
                if (!modal.hidden) {
                    if (composeVersion === sentComposeVersion) {
                        clearImages();
                        cancelReply();
                        closeMentionMenu();
                    }
                    tab = 'updates';
                    render({scroll: 'bottom'});
                    reconcileHistory(id, true);
                }
            } else if ((drafts[id] || '').trim() === message) drafts[id] = '';
        } catch (_) {
            window.Swal?.fire({icon: 'error', title: 'ส่งความคิดเห็นไม่สำเร็จ', text: 'กรุณาลองใหม่อีกครั้ง'});
        } finally {
            sending.delete(id);
            button.disabled = sending.has(String(taskId));
        }
    };

    panel.querySelector('[data-submit-task-update]')?.addEventListener('click', sendUpdate);

    /*
     * @mention — popover เดียว ปิดด้วย Escape/คลิกนอกกล่อง ไม่ล็อก scroll ของหน้า
     * ตำแหน่งอิงกับ .task-timeline__note-wrap (CSS) ไม่ใช้พิกัด caret จริงเพราะ
     * textarea ธรรมดาไม่มี API อ่านตำแหน่ง caret เป็นพิกเซลได้โดยตรง
     */
    const mentionMenu = () => panel.querySelector('[data-comment-mention-menu]');

    const closeMentionMenu = () => {
        mentionState = null;
        const menu = mentionMenu();
        if (menu) { menu.hidden = true; menu.innerHTML = ''; }
    };

    /*
     * ตัวเลือกกล่าวถึงทุกคนในงานนี้ — "all" เป็นคำสำรอง ไม่ใช่ชื่อผู้ใช้จริง ใช้ label
     * แสดงในเมนูแทน name เพื่อไม่ให้ข้อความที่แทรกจริง (@all) มีคำอธิบายยาวปนไปด้วย
     * แสดงเฉพาะตอนมีคนอื่นในงานให้กล่าวถึงจริง ๆ (ไม่งั้นกล่าวถึงทุกคนก็คือกล่าวถึงตัวเองคนเดียว)
     */
    const ALL_MENTION = {id: 'all', name: 'all', label: 'ทุกคนในงานนี้'};

    const renderMentionMenu = (matches) => {
        const menu = mentionMenu();
        if (!menu) return;
        if (!matches.length) { menu.hidden = true; menu.innerHTML = ''; return; }

        menu.innerHTML = matches.map((person, index) => {
            const label = person.label ?? person.name;
            return `<li role="option" class="${index === 0 ? 'is-active' : ''}" data-mention-option="${escapeHtml(person.id)}" data-mention-name="${escapeHtml(person.name)}">${person.avatar_url ? `<img src="${escapeHtml(person.avatar_url)}" alt="">` : `<span class="task-timeline-mention-fallback">${escapeHtml(Array.from(label || '?')[0] || '?')}</span>`}<span>${escapeHtml(label)}</span></li>`;
        }).join('');
        menu.hidden = false;
    };

    const refreshMentionMenu = () => {
        const input = panel.querySelector('[data-task-update-note]');
        if (!input) return;

        const found = mentionQueryAt(input.value, input.selectionStart);
        if (!found) { closeMentionMenu(); return; }

        mentionState = found;
        const candidates = mentionable[String(taskId)] || [];
        const withAll = candidates.length ? [ALL_MENTION, ...candidates] : candidates;
        renderMentionMenu(filterMentionCandidates(withAll, found.query));
    };

    const selectMention = (person) => {
        const input = panel.querySelector('[data-task-update-note]');
        if (!input || !mentionState) return;

        const {text, caret} = insertMention(input.value, person, mentionState.start, input.selectionStart);
        input.value = text;
        input.setSelectionRange(caret, caret);
        closeMentionMenu();
        input.focus();
    };

    panel.addEventListener('input', (event) => {
        if (!event.target.matches('[data-task-update-note]')) return;
        refreshMentionMenu();
    });

    // mousedown (ไม่ใช่ click) กัน blur ของ textarea ปิดเมนูไปก่อนที่ click จะทันลงทะเบียน
    panel.addEventListener('mousedown', (event) => {
        if (event.target.closest('[data-mention-option]')) event.preventDefault();
    });

    panel.addEventListener('click', (event) => {
        const option = event.target.closest('[data-mention-option]');
        if (!option) return;
        selectMention({id: Number(option.dataset.mentionOption), name: option.dataset.mentionName});
    });

    /** true = ปุ่มถูกใช้นำทาง/เลือกใน mention popover แล้ว ไม่ต้องตกไปเป็น Enter-ส่งข้อความต่อ */
    const handleMentionKeydown = (event) => {
        const menu = mentionMenu();
        if (!mentionState || !menu || menu.hidden) return false;

        const options = [...menu.querySelectorAll('[data-mention-option]')];
        if (!options.length) return false;

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const activeIndex = options.findIndex((option) => option.classList.contains('is-active'));
            const nextIndex = event.key === 'ArrowDown'
                ? (activeIndex + 1) % options.length
                : (activeIndex - 1 + options.length) % options.length;
            options.forEach((option, index) => option.classList.toggle('is-active', index === nextIndex));
            return true;
        }

        if (event.key === 'Enter' || event.key === 'Tab') {
            const activeIndex = options.findIndex((option) => option.classList.contains('is-active'));
            const active = options[activeIndex] || options[0];
            event.preventDefault();
            selectMention({id: Number(active.dataset.mentionOption), name: active.dataset.mentionName});
            return true;
        }

        return false;
    };

    /*
     * Escape ของเมนู @mention ต้องปิดเฉพาะเมนู ไม่ใช่ทั้ง Task Workspace
     *
     * modalStack ดัก Escape ที่ document ในเฟส capture เพื่อปิดโมดัลชั้นบนสุดเสมอ (เหตุผลเดียวกับ
     * components/date-picker.js) ถ้าเราฟังแค่ที่ textarea ตามปกติ (bubble phase) เหตุการณ์จะไม่มีวัน
     * ไปถึงเลย เพราะ modalStack เห็นก่อนระหว่างเดินลงมา ฟังที่ window ในเฟส capture จึงมาก่อน
     * document แน่นอนไม่ว่าจะผูก listener ก่อนหรือหลัง แล้ว stopPropagation กันไม่ให้ modalStack เห็น
     */
    document.defaultView?.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !mentionState) return;
        event.stopPropagation();
        event.preventDefault();
        closeMentionMenu();
    }, true);

    // ผูกที่ textarea ตัวเดียว ไม่ดัก Enter ระดับ document เพื่อไม่ให้กระทบช่องกรอกอื่นในโมดัล
    panel.querySelector('[data-task-update-note]')?.addEventListener('keydown', (event) => {
        if (handleMentionKeydown(event)) return;
        if (!shouldSubmitOnEnter(event)) return;
        // Shift+Enter ไม่เข้าเงื่อนไขนี้ จึงตกไปเป็นการขึ้นบรรทัดใหม่ตามปกติของเบราว์เซอร์
        event.preventDefault();
        sendUpdate();
    });

    document.addEventListener('mytasks:access-changed', (event) => {
        const id = String(event.detail?.id || '');
        const meta = management[id];
        if (!id || !meta) return;

        if (event.detail.transitions) meta.transitions = event.detail.transitions;
        if (event.detail.interactions) {
            meta.can_comment = event.detail.interactions.can_comment === true;
            meta.comment_url = event.detail.interactions.comment_url || null;
        }
        if (String(taskId) === id) render();
    });

    document.addEventListener('smartgoal:realtime-notification', (event) => {
        const incoming = event.detail;
        if (incoming?.category !== 'comment' || ! incoming.task_id || ! incoming.comment) return;

        const incomingTaskId = String(incoming.task_id);
        const activelyViewing = isViewing(incomingTaskId);
        const items = panel.querySelector('[data-timeline-items]');
        const followIncoming = activelyViewing && isNearBottom(items);
        if (!acceptComment(incomingTaskId, incoming.comment, {unread: !incoming.comment.is_mine})) return;

        if (activelyViewing) {
            render({scroll: followIncoming ? 'bottom' : 'preserve'});
            markRead();
        }
    });

    document.addEventListener('smartgoal:comment-receipts', (event) => {
        const payload = event.detail;
        if (!payload?.task_id) return;
        mergeReceipts(payload.task_id, payload.receipts);
    });

    const deepLink = commentDeepLink(window.location.search);
    const deepLinkedTaskId = deepLink.taskId;
    if (deepLinkedTaskId) {
        const trigger = document.querySelector(`[data-row][data-id="${CSS.escape(deepLinkedTaskId)}"] [data-open-task-modal], [data-open-task-modal][data-task-id="${CSS.escape(deepLinkedTaskId)}"]`);
        if (trigger) {
            trigger.click();
            // ล้าง query เฉพาะเมื่อ Workspace เปิดสำเร็จจริง เพื่อไม่ให้ invalid/inaccessible id
            // ไปเปลี่ยน state หรือเปิด Task อื่นโดยไม่ตั้งใจ
            if (!modal.hidden) {
                taskId = deepLinkedTaskId;
                if (shouldMarkCommentsRead('deep-link', deepLink.tab)) selectUpdates('deep-link');
                window.history.replaceState(window.history.state, '', withoutTaskDeepLink(window.location.href));
            }
        }
    }
})();
