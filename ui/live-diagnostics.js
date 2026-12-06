(() => {
    const DEBOUNCE_MS = 400;
    const MAX_DIAGNOSTICS = 100;

    function sameSnapshot(a, b) {
        return a && b && a.mode === b.mode
            && a.source === b.source && a.error === b.error;
    }

    function normalizeResult(result, sourceLength) {
        if (result?.ok === false) {
            return {
                ok: false,
                error: String(result.error || "Live validation is unavailable.")
            };
        }

        if (result?.ok !== true || !Array.isArray(result.diagnostics)
            || result.diagnostics.length > MAX_DIAGNOSTICS
            || !Number.isSafeInteger(result.omitted) || result.omitted < 0) {
            return { ok: false, error: "Invalid diagnostic response." };
        }

        const diagnostics = [];

        for (const item of result.diagnostics) {
            if (!item || !["error", "warning"].includes(item.severity)
                || typeof item.message !== "string"
                || !Number.isSafeInteger(item.start)
                || !Number.isSafeInteger(item.end)
                || item.start < 0 || item.end < item.start
                || item.end > sourceLength) {
                return { ok: false, error: "Invalid diagnostic source range." };
            }

            diagnostics.push({
                severity: item.severity,
                code: String(item.code ?? ""),
                message: item.message,
                start: item.start,
                end: item.end,
                incomplete: item.incomplete === true
            });
        }

        return { ok: true, diagnostics, omitted: result.omitted };
    }

    function create({
        getSnapshot, validate, render,
        debounceMs = DEBOUNCE_MS,
        schedule = setTimeout,
        cancel = clearTimeout
    }) {
        let current = null;
        let timer = null;
        let active = null;
        let ready = false;
        let disposed = false;
        let published = null;

        function publish(phase, result = null) {
            published = { phase, snapshot: current, result };
            render(published);
        }

        function cancelPending() {
            if (timer !== null) {
                cancel(timer);
                timer = null;
            }

            ready = false;
        }

        function readSnapshot() {
            const snapshot = getSnapshot();

            return {
                mode: snapshot.mode,
                source: snapshot.source,
                error: snapshot.error ?? null
            };
        }

        async function pump() {
            if (disposed || active || !ready || !current) return;

            ready = false;

            const job = current;
            active = job;

            let result;

            try {
                result = normalizeResult(
                    await validate(job.mode, job.source),
                    job.source.length
                );
            } catch (error) {
                result = {
                    ok: false,
                    error: error?.message ?? String(error)
                };
            } finally {
                active = null;
            }

            if (disposed) return;

            // Recheck the live snapshot as well as object identity.
            // Programmatic edits may not dispatch a normal input event.
            if (current === job) refresh();

            if (current === job) {
                publish(result.ok ? "complete" : "unavailable", result);
            }

            // If newer input finished its debounce interval while the
            // previous request was active, validate that newest input now.
            void pump();
        }

        function refresh(force = false) {
            if (disposed) return;

            const next = readSnapshot();

            // Registry changes can invalidate diagnostics even when
            // the physical input and execution mode are unchanged.
            if (force !== true && sameSnapshot(current, next)) return;

            cancelPending();
            current = next;

            if (next.error) {
                publish("unavailable", { ok: false, error: next.error });
                return;
            }

            if (typeof next.source !== "string"
                || !["agent", "shell", "hotfix"].includes(next.mode)) {
                publish("unavailable", {
                    ok: false,
                    error: "Invalid diagnostic snapshot."
                });
                return;
            }

            if (!next.source.trim()) {
                publish("idle", { ok: true, diagnostics: [], omitted: 0 });
                return;
            }

            // Never retain diagnostic ranges belonging to older text.
            publish("pending");

            timer = schedule(() => {
                timer = null;

                if (disposed || current !== next) return;

                ready = true;
                void pump();
            }, debounceMs);
        }

        function dispose() {
            if (disposed) return;

            disposed = true;
            cancelPending();

            current = null;
            published = null;
        }

        return Object.freeze({
            refresh,
            dispose,
            getState: () => published
        });
    }

    const api = Object.freeze({ create, normalizeResult, DEBOUNCE_MS });

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.LiveDiagnostics = api;
    }
})();