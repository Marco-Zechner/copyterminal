const { toolCall, ensureNewline } = require("../../tools/file-utils");

let activeRun = null;

function run({ input, cwd, tools, onOutput, onExit }) {
    if (activeRun) return { ok: false, error: "An agent process is already running." };
    if (!Array.isArray(input)) return { ok: false, error: "Invalid Agent module list." };

    const state = { stopped: false, onExit };
    activeRun = state;

    void (async () => {
        try {
            for (const module of input) {
                if (activeRun !== state || state.stopped) return;

                if (module.type === "unknown") {
                    onOutput(toolCall("unknown") + ensureNewline(module.value));
                } else if (module.type === "text") {
                    onOutput(module.value);
                } else {
                    const tool = tools[module.type];

                    if (tool) {
                        const args = module.type === "write"
                            ? { ...module.args, content: module.value }
                            : module.type === "read" || module.type === "delete"
                                ? module.args
                                : module.value;

                        const result = await tool.run(args, { cwd, validCodeBlock: module.validCodeBlock });

                        if (result !== undefined && result !== null) onOutput(String(result));
                    }
                }

                await new Promise(resolve => setTimeout(resolve, 1));
            }

            if (activeRun !== state) return;

            activeRun = null;
            state.onExit({ code: 0, signal: null });
        } catch (error) {
            if (activeRun !== state) return;

            activeRun = null;
            onOutput(`\r\n[Agent error] ${error.message}\r\n`);
            state.onExit({ code: 1, signal: null });
        }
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
