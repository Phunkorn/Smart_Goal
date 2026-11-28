// Loaded by CDP before application initialization so reporter.js binds this observed fetch.
// Responses, event delivery and application timers are not changed.
(() => {
    const requests = [];
    const originalFetch = window.fetch.bind(window);
    window.fetch = (...args) => {
        const response = originalFetch(...args);
        if (new URL(args[0], location.href).pathname === '/tickets') {
            requests.push(response.then(r => r.clone().text()).then(() => new Promise(done => setTimeout(done, 100))));
        }
        return response;
    };
    window.ticketReporterRegression = async () => {
        await requests.at(-1);
        const initialRequests = requests.length;
        const page = document.querySelector('[data-ticket-reporter]');
        if (!page || page.dataset.ticketReporterReady !== 'true' || !window.bootstrap?.Modal) throw new Error('Reporter not initialized');
        const selectors = ['[data-ticket-reporter-region]', '[data-ticket-reporter-modal]', '[data-ticket-reporter-history]'];
        const regions = selectors.map(s => page.querySelector(s));
        const images = [...page.querySelectorAll('img')];
        if (regions.some(r => !r) || !images.length) throw new Error('Incomplete reporter fixture');
        const mutations = [];
        const observer = new MutationObserver(records => mutations.push(...records));
        observer.observe(page, {subtree:true, childList:true, attributes:true, characterData:true});
        const notify = () => document.dispatchEvent(new CustomEvent('smartgoal:realtime-notification', {detail:{category:'ticket'}}));
        try {
            for (let i = 0; i < 5; i++) {
                const count = requests.length;
                notify();
                if (requests.length !== count + 1) throw new Error('Reporter did not start the expected refresh');
                await requests.at(-1);
                if (selectors.some((s,j) => page.querySelector(s) !== regions[j]) || images.some(i => !i.isConnected) || page.querySelectorAll('img').length !== images.length) throw new Error('Unchanged reporter lost or replaced a region/image');
            }
            observer.disconnect();
            if (mutations.length) throw new Error('Unchanged reporter mutated');
            const modal = page.querySelector('[data-ticket-reporter-modal]');
            const transition = (name, action) => new Promise((done, fail) => {
                const timer = setTimeout(() => fail(new Error(name + ' timed out; modal class=' + modal.className)), 4000);
                modal.addEventListener(name, () => {clearTimeout(timer); done();}, {once:true});
                action();
            });
            await transition('shown.bs.modal', () => page.querySelector('[data-bs-target="#ticket-reporter-modal"]').click());
            if (!modal.classList.contains('show') || !page.contains(modal)) throw new Error('Details modal did not open in its reporter page');
            notify();
            if (requests.length !== initialRequests + 5) throw new Error('Refreshed while details modal was open');
            await transition('hidden.bs.modal', () => window.bootstrap.Modal.getInstance(modal).hide());
            await requests.at(-1);
            if (requests.length !== initialRequests + 6 || selectors.some(s => page.querySelectorAll(s).length !== 1)) throw new Error('Deferred refresh lost or duplicated a region');
            return {rounds:5, unchangedDomMutations:mutations.length, retainedImages:images.length, requests:requests.length - initialRequests, detailsModalOpened:true, deferredRefresh:true};
        } finally { observer.disconnect(); }
    };
})();
