let activeRun = null;

function run({ input, onOutput, onExit }) {
    if (activeRun) return { ok: false, error: "An agent process is already running." };

    const state = { stopped: false, onExit };
    activeRun = state;

    // Preserve line endings so the output matches the original text.
    const lines = input.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)?.filter(line => line.length > 0) ?? [];

    void (async () => {
        for (let i = 0; i < lines.length; i++) {
            if (activeRun !== state || state.stopped) return;

            onOutput(lines[i]);

            if (i < lines.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 1));
            }
        }

        if (activeRun !== state) return;

        activeRun = null;
        state.onExit({ code: 0, signal: null });
    })();

    return { ok: true };
}

function stop() {
    if (!activeRun) return { ok: false, error: "No agent process is running." };

    const state = activeRun;
    activeRun = null;
    state.stopped = true;

    state.onExit({ code: null, signal: "stopped" });

    return { ok: true };
}

module.exports = { run, stop };
