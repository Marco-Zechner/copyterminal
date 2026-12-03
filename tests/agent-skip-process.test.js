const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const agent = require("../agent");

const options = {
    skip: process.platform !== "win32",
    timeout: 30000
};

async function until(predicate, message) {
    const deadline = performance.now() + 10000;

    while (!predicate()) {
        if (performance.now() >= deadline) assert.fail(message);

        await sleep(10);
    }
}

async function verifySkip(t, action, nativeInteraction) {
    const output = [];
    const events = [];

    let resolveExit;
    let completed = false;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const input = [
        "@agent-start",
        "~~:section title=\"Cancellation probe\" error=stop timeout=20000",
        "~~:exec Write-Output 'SKIP_PROCESS_READY'; Start-Sleep -Seconds 60; Write-Output 'UNEXPECTED_PROCESS_COMPLETION'",
        "~~:echo SAME_SECTION_CONTINUED",
        "~~:section title=\"Recovery\" error=stop timeout=10000",
        "~~:echo NEXT_SECTION_CONTINUED",
        "@agent-end"
    ].join("\n");

    const started = agent.run({
        input,
        cwd: os.tmpdir(),
        nativeInteraction,
        onInputReady() { return {}; },
        onOutput(text, metadata) {
            if (metadata?.event) events.push(metadata);
            else output.push(text);
        },
        onExit(result) {
            completed = true;
            resolveExit(result);
        }
    });

    assert.equal(started.ok, true, started.error);

    t.after(async () => {
        if (!completed) agent.stop();

        await done;
    });

    await until(() => output.some(text => text.includes("SKIP_PROCESS_READY") &&
        !text.includes("Start-Sleep")), "PowerShell did not produce its ready marker");

    const current = agent.getExecutionSnapshot();

    assert.equal(current.tool.name, "exec");
    assert.equal(current.skip[action], true);

    const result = agent.requestSkip({
        action, runId: current.runId,
        sectionId: current.section.id,
        toolId: current.tool.id
    });

    assert.equal(result.ok, true, result.error);

    const exit = await done;
    const content = output.join("");

    assert.deepEqual(exit, { code: 1, signal: null }, content);

    assert.deepEqual(
        events.filter(event => event.event === "tool-end").map(event => event.status),
        action === "tool"
            ? ["interrupted", "done", "done"]
            : ["interrupted", "skipped", "done"]
    );

    assert.equal(agent.getExecutionSnapshot(), null);
}

test("Skip tool cancels a real Auto PowerShell operation", options, async t => {
    await verifySkip(t, "tool", true);
});

test("Skip section cancels a real non-interactive PowerShell operation", options, async t => {
    await verifySkip(t, "section", false);
});