const test = require("node:test");
const assert = require("node:assert/strict");

const processor = require("../agent/modules/text/processor");
const { failure } = require("../agent/tools/tool-result");

test("Agent cancellation preserves lifecycle warnings while suppressing ordinary late output", {
    timeout: 10000
}, async () => {
    const frames = [];
    let cancelled = false;

    const result = await new Promise(resolve => {
        const started = processor.run({
            input: [{ type: "exec", value: "simulated process" }],
            cwd: process.cwd(),
            tools: {
                exec: {
                    run(_value, context) {
                        return new Promise(settle => {
                            context.signal.addEventListener("abort", () => {
                                cancelled = true;

                                context.onOutput("ORDINARY_LATE_OUTPUT\r\n");

                                context.onOutput("[Process warning] Simulated descendant termination failure\r\n", {
                                    kind: "structural",
                                    processLifecycleWarning: true
                                });

                                settle(failure("Cancelled"));
                            }, { once: true });

                            queueMicrotask(() => processor.stop());
                        });
                    }
                }
            },
            onOutput(text, metadata) {
                if (!metadata?.event && metadata?.stream !== "diagnostic") {
                    frames.push(text);
                }
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(cancelled, true);

    const output = frames.join("");

    assert.match(output, /Simulated descendant termination failure/);
    assert.doesNotMatch(output, /ORDINARY_LATE_OUTPUT/);
    assert.notEqual(result.code, 0);
});