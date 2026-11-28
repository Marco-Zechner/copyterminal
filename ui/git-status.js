(function () {
    function formatGitStatus(tracking, now = Date.now()) {
        if (!tracking) return "";

        if (tracking.error) return "Git tracking unavailable";

        let age = "no commits";

        if (tracking.committedAt !== null) {
            const seconds = Math.max(0, Math.floor((now - tracking.committedAt) / 1000));

            if (seconds < 60) age = "just now";
            else if (seconds < 3600) age = `${Math.floor(seconds / 60)}m ago`;
            else if (seconds < 86400) age = `${Math.floor(seconds / 3600)}h ago`;
            else age = `${Math.floor(seconds / 86400)}d ago`;
        }

        const cycles = `${tracking.cycles} ${tracking.cycles === 1 ? "cycle" : "cycles"}`;

        return `${tracking.branch} · ${age} · ${cycles}`;
    }

    function createGitStatusController({ readRoot, getTracking, render, delayMs = 200 }) {
        let version = 0;
        let timer = null;

        function invalidate() {
            if (timer !== null) clearTimeout(timer);

            timer = null;
            return ++version;
        }

        function isCurrent(requestVersion, root) {
            return requestVersion === version && readRoot() === root;
        }

        async function load(requestVersion, root) {
            let tracking;

            try {
                const result = await getTracking(root);

                tracking = result?.ok
                    ? result.tracking ?? null
                    : { error: result?.error ?? "Unable to read Git tracking information." };
            } catch (error) {
                tracking = { error: error.message ?? String(error) };
            }

            if (isCurrent(requestVersion, root)) {
                render(tracking);
            }
        }

        function refresh() {
            const requestVersion = invalidate();
            return load(requestVersion, readRoot());
        }

        function rootChanged() {
            render(null);
            return refresh();
        }

        function schedule() {
            const requestVersion = invalidate();
            const root = readRoot();

            render(null);

            timer = setTimeout(() => {
                timer = null;
                void load(requestVersion, root);
            }, delayMs);
        }

        function dispose() {
            invalidate();
        }

        return Object.freeze({ refresh, rootChanged, schedule, dispose });
    }

    const api = Object.freeze({ formatGitStatus, createGitStatusController });

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        globalThis.CopyTerminalGitStatus = api;
    }
})();