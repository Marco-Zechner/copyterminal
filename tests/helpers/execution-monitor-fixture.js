function createMonitorFixture(mode, sender, finishOutput) {
    const isAgent = mode === "agent";

    let snapshot = {
        runId: `monitor-browser-${mode}`,
        mode,
        phase: "running",
        elapsedMs: 12000,
        nativeInteraction: true,
        inputState: "open",
        skip: isAgent ? { tool: true, section: true } : undefined,
        counts: isAgent ? {
            requested: 7, started: 2, returned: 1,
            completed: 1, failed: 0, interrupted: 0,
            skipped: 0, settled: 1, timedOutSections: 0
        } : null,
        section: isAgent ? {
            id: "agent-section-1",
            title: "Monitor fixture section",
            implicit: false,
            timedOut: false,
            errorPolicy: "stop",
            deadline: {
                finite: true, paused: false,
                remainingMs: 48000, pauseRemainingMs: 900000
            }
        } : null,
        tool: {
            id: isAgent ? "agent-tool-2" : "shell",
            ordinal: isAgent ? 2 : null,
            name: isAgent ? "exec" : "shell",
            preview: isAgent ? "Write-Output MONITOR-FIXTURE" : "",
            elapsedMs: 8000, silenceMs: 5000,
            hasOutput: true, terminationRequested: false
        }
    };

    let finishing = false;
    let requests = 0;
    let hold = null;
    let finished = false;
    const skipRequests = [];

    function requestSkip(request) {
        if (finished || !isAgent) {
            return { ok: false, error: "No active Agent fixture." };
        }

        return new Promise(resolve => {
            skipRequests.push({
                request: structuredClone(request),
                resolve,
                settled: false
            });
        });
    }

    function respondSkip(index, response) {
        const pending = skipRequests[index];

        if (!pending || pending.settled) {
            throw new Error(`Unknown or settled skip request: ${index}`);
        }

        pending.settled = true;
        pending.resolve(response);
    }

    function read() {
        requests++;

        const result = {
            ok: true,
            snapshot: snapshot ? structuredClone(snapshot) : null,
            finishing
        };

        if (hold && !hold.resolve) {
            return new Promise(resolve => {
                hold.resolve = () => resolve(result);
            });
        }

        return result;
    }

    return Object.freeze({
        sender,
        mode,
        read,
        requestSkip,
        respondSkip,
        get skipRequests() {
            return skipRequests.map(entry => structuredClone(entry.request));
        },
        get snapshot() {
            return snapshot ? structuredClone(snapshot) : null;
        },
        get requests() {
            return requests;
        },
        get held() {
            return Boolean(hold?.resolve);
        },
        setSnapshot(value, isFinishing = false) {
            snapshot = value;
            finishing = isFinishing;
        },
        holdNext() {
            if (hold) throw new Error("A snapshot is already held.");
            hold = {};
        },
        release() {
            const previous = hold;
            hold = null;
            previous?.resolve?.();
        },
        finish() {
            if (finished) return;
            finished = true;

            for (const entry of skipRequests) {
                if (!entry.settled) {
                    entry.settled = true;
                    entry.resolve({ ok: false, error: "Fixture finished." });
                }
            }

            finishOutput();
        }
    });
}

module.exports = { createMonitorFixture };