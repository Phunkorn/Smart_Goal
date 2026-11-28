// Reconcile the timeline's own escaped markup. Keep unchanged bubbles and media connected.
const lists = new WeakMap();
const keyOf = (node) => {
    if (node.nodeType !== 1) return null;
    for (const name of ['data-comment-id', 'data-reader-id', 'data-open-comment-image', 'data-jump-to-comment']) {
        if (node.hasAttribute(name)) return `${name}:${node.getAttribute(name)}`;
    }
    if (node.tagName === 'IMG') return `IMG:${node.getAttribute('src')}`;
    return `${node.tagName}:${node.classList[0] || ''}`;
};

function patch(current, next) {
    if (current.nodeType !== 1) {
        if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
        return;
    }
    for (const {name} of [...current.attributes]) {
        if (!next.hasAttribute(name)) current.removeAttribute(name);
    }
    for (const {name, value} of next.attributes) {
        if (current.getAttribute(name) !== value) current.setAttribute(name, value);
    }
    const unused = new Set(current.childNodes);
    let cursor = current.firstChild;
    for (const child of [...next.childNodes]) {
        const key = keyOf(child);
        const match = [...unused].find((node) => node.nodeType === child.nodeType && keyOf(node) === key);
        const node = match || child;
        if (match) { unused.delete(match); patch(match, child); }
        if (node !== cursor) current.insertBefore(node, cursor);
        cursor = node.nextSibling;
    }
    unused.forEach((node) => node.remove());
}

export function reconcileTimelineItems(container, entries, context, emptyMarkup) {
    let state = lists.get(container);
    if (!state || state.context !== context) {
        container.replaceChildren();
        state = {context, entries: new Map()};
        lists.set(container, state);
    }
    const wanted = new Set();
    let cursor = container.firstElementChild;
    for (const {id, html} of entries) {
        const key = String(id);
        if (wanted.has(key)) continue;
        wanted.add(key);
        let item = state.entries.get(key);
        if (!item || item.html !== html) {
            const template = container.ownerDocument.createElement('template');
            template.innerHTML = html;
            const next = template.content.firstElementChild;
            if (item) patch(item.node, next);
            else item = {node: next};
            item.html = html;
            state.entries.set(key, item);
        }
        if (item.node !== cursor) container.insertBefore(item.node, cursor);
        cursor = item.node.nextElementSibling;
    }
    for (const [id, item] of state.entries) {
        if (!wanted.has(id)) { item.node.remove(); state.entries.delete(id); }
    }
    const empty = container.querySelector('.task-timeline-empty');
    if (entries.length) empty?.remove();
    else if (empty?.outerHTML !== emptyMarkup) {
        const template = container.ownerDocument.createElement('template');
        template.innerHTML = emptyMarkup;
        if (empty) patch(empty, template.content.firstElementChild);
        else container.append(template.content);
    }
}
