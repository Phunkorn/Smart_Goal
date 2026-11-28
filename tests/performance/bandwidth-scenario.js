// Browser-only fixture. The application modules and DOM hooks are the real ones.
const metadata = document.querySelector('[data-task-management-data]');
const data = JSON.parse(metadata.textContent);
for (const id of ['7', '8']) {
    data[id].timeline_url = `/tasks/${id}/timeline`;
    data[id].comments_history_url = `/tasks/${id}/comments`;
}
metadata.textContent = JSON.stringify(data);
await import('/resources/js/mytasks-task-modal.js');
await import('/resources/js/pages/mytasks/task-timeline.js');
const {applyRealtimePayload} = await import('/resources/js/components/realtime-sync.js');
const settle = () => new Promise((done) => setTimeout(done, 300));
const open = () => document.querySelector('.board-reference-task__open[data-task-id="7"]').click();
// Match the shell's persistent notification hooks.
document.body.insertAdjacentHTML('beforeend', '<span data-notification-count hidden>0</span><span data-notification-summary class="gray">0 รายการ</span>');
window.runBenchmarkPhase = async (phase) => {
    const mutations = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(document.body, {subtree: true, childList: true, attributes: true, characterData: true});
    const avatar = document.querySelector('[data-comment-id="1"] img');
    const started = performance.now();
    let dispatchMs = 0;
    if (phase === 'cold') open();
    if (phase === 'warm') {
        for (let i = 101; i <= 110; i++) {
            const start = performance.now();
            document.dispatchEvent(new CustomEvent('smartgoal:realtime-notification', {detail: {category: 'comment', task_id: 7, comment: {id: i, author: 'New', avatar_url: '/media/profile-images/1', note: `New ${i}`, is_comment: true, readers: [], images: []}}}));
            dispatchMs += performance.now() - start;
            await settle();
        }
    }
    if (phase === 'idle') {
        for (let i = 0; i < 10; i++) applyRealtimePayload(document, {unread_count: 0, events: [], comment_receipts: {task_id: 7, receipts: {}}});
    }
    if (phase === 'reopen') open();
    if (phase === 'rapid') for (let i = 0; i < 5; i++) open();
    if (phase === 'revalidate') await fetch('/media/profile-images/1', {cache: 'no-cache'});
    await settle();
    observer.disconnect();
    return {domMutations: mutations.length, addedImages: mutations.flatMap((r) => [...r.addedNodes]).reduce((n, node) => n + (node.nodeName === 'IMG' ? 1 : 0) + (node.querySelectorAll?.('img').length || 0), 0), retainedFirstAvatar: !avatar || avatar === document.querySelector('[data-comment-id="1"] img'), comments: document.querySelectorAll('[data-timeline-items] [data-comment-id]').length, dispatchMs: Number(dispatchMs.toFixed(2)), elapsedMs: Number((performance.now() - started).toFixed(2)), heapBytes: performance.memory?.usedJSHeapSize ?? null};
};
window.benchmarkReady = true;
