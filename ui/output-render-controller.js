(() => {
    const INTERVAL_MS = 150;

    function create({
        render,
        intervalMs = INTERVAL_MS,
        schedule = setTimeout,
        cancel = clearTimeout
    }) {
        let pending = null;
        let disposed = false;

        function cancelPending() {
            if (!pending) return;

            const request = pending;
            pending = null;
            cancel(request.timer);
        }

        function request() {
            if (disposed || pending) return;

            const next = { timer: null };

            pending = next;

            next.timer = schedule(() => {
                if (disposed || pending !== next) return;

                pending = null;

                // Always render the newest available output state,
                // never a captured partial stream or obsolete view.
                render(true);
            }, intervalMs);
        }

        function flush() {
            if (disposed || !pending) return;

            cancelPending();
            render(true);
        }

        function renderNow() {
            if (disposed) return;

            cancelPending();
            render(false);
        }

        function dispose() {
            disposed = true;
            cancelPending();
        }

        return Object.freeze({ request, flush, renderNow, dispose });
    }

    const api = Object.freeze({ create, INTERVAL_MS });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.OutputRenderController = api;
})();