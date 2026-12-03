(function () {
    "use strict";

    function getIdentity(snapshot) {
        if (snapshot?.mode !== "agent" ||
            !snapshot.runId || !snapshot.section?.id || !snapshot.tool?.id) {
            return null;
        }

        return JSON.stringify([
            snapshot.runId, snapshot.section.id, snapshot.tool.id
        ]);
    }

    function createSkipController({ send, render }) {
        let mode = null;
        let current = null;
        let identity = null;
        let attempt = null;
        let error = "";

        function describe() {
            const available = mode === "agent" &&
                current?.phase === "running" &&
                identity !== null &&
                !attempt;

            return {
                hidden: mode !== "agent",
                toolEnabled: Boolean(available && current.skip?.tool === true),
                sectionEnabled: Boolean(available && current.skip?.section === true),
                error: Boolean(error),
                message: error || (attempt
                    ? attempt.accepted
                        ? "Skip requested; awaiting settlement."
                        : "Requesting cancellation..."
                    : "")
            };
        }

        function publish() {
            render(describe());
        }

        function update(frame) {
            mode = frame?.mode ?? frame?.snapshot?.mode ?? null;
            current = frame?.status === "live" ? frame.snapshot : null;

            // Temporary telemetry loss is not evidence that a tool settled.
            // Retain its request lock until a real transition is observed.
            if (mode !== "agent" || frame?.status === "idle") {
                identity = null;
                attempt = null;
                error = "";
                current = null;
            } else if (frame.status === "live") {
                const nextIdentity = getIdentity(current);

                if (nextIdentity !== identity) {
                    identity = nextIdentity;
                    attempt = null;
                    error = "";
                }
            }

            publish();
        }

        async function request(action) {
            const view = describe();

            if ((action !== "tool" && action !== "section") ||
                !identity ||
                !(action === "tool" ? view.toolEnabled : view.sectionEnabled)) {
                return false;
            }

            const payload = {
                action,
                runId: current.runId,
                sectionId: current.section.id,
                toolId: current.tool.id
            };

            const token = { identity, accepted: false };

            attempt = token;
            error = "";
            publish();

            let result;

            try {
                result = await send(payload);
            } catch (failure) {
                result = {
                    ok: false,
                    error: failure?.message || "Skip request failed."
                };
            }

            // An acknowledgement must not affect a subsequent operation.
            if (attempt !== token || identity !== token.identity) {
                return false;
            }

            if (result?.ok === true) {
                token.accepted = true;
            } else {
                attempt = null;
                error = typeof result?.error === "string" && result.error
                    ? result.error : "Skip request failed.";
            }

            publish();

            return result?.ok === true;
        }

        return Object.freeze({ update, request });
    }

    const api = Object.freeze({ createSkipController });

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.ExecutionSkip = api;
    }
})();