const test = require("node:test");
const assert = require("node:assert/strict");

const processor = require("../agent/modules/text/processor");
const { success, failure } = require("../agent/tools/tool-result");
const { DEFAULT_SECTION_CONFIG } = require("../agent/section-config");

function directive(args = {}) {
    return { type: "section", args };
}

function call(value) {
    return { type: "example", value };
}

function start(input, tools) {
    const events = [];
    const output = [];

    let resolveExit;

    const done = new Promise(resolve => { resolveExit = resolve; });

    const result = processor.run({
        input,
        tools,
        onOutput(text, metadata) {
            if (metadata?.event) events.push(metadata);
            else if (metadata?.stream !== "diagnostic") output.push(text);
        },
        onExit: resolveExit
    });

    assert.equal(result.ok, true, result.error);

    return { done, events, output };
}

function createTools() {
    const executed = [];
    const settings = [];

    const tools = {
        example: {
            run(value, context) {
                executed.push(value);
                settings.push(context.sectionSettings);

                if (value === "failure") return failure("Structured failure");
                if (value === "throw") throw new Error("Thrown failure");
                if (value === "malformed") return undefined;

                return success(`${value}\r\n`);
            }
        }
    };

    return { executed, settings, tools };
}

function statuses(run, event) {
    return run.events.filter(item => item.event === event).map(item => item.status);
}

test("implicit default section stops execution after a failure", async () => {
    const { executed, tools } = createTools();

    const run = start([
        call("first"),
        call("failure"),
        call("skipped"),
        directive({ title: "Later" }),
        call("also skipped")
    ], tools);

    assert.equal((await run.done).code, 1);
    assert.deepEqual(executed, ["first", "failure"]);
    assert.deepEqual(statuses(run, "tool-end"), ["done", "failed", "skipped", "skipped"]);
    assert.deepEqual(statuses(run, "section-end"), ["failed", "skipped"]);

    const sections = run.events.filter(event => event.event === "section-start");

    assert.equal(sections.length, 1);
    assert.equal(sections[0].sectionId, "agent-section-0");
    assert.equal(sections[0].implicit, true);
    assert.deepEqual(sections[0].settings, DEFAULT_SECTION_CONFIG);

    const output = run.output.join("");

    assert.match(output, /Tool calls requested: 4/);
    assert.match(output, /Tool calls started: 2/);
    assert.match(output, /Tool calls returned: 2/);
    assert.match(output, /Tool calls skipped: 2/);
    assert.match(output, /Tool execution failures \(thrown\/structured\): 1/);
});

test("skip-section resumes at the next directive and preserves stable tool IDs", async () => {
    const { executed, settings, tools } = createTools();

    const run = start([
        directive({ title: "First", error: "skip-section", combineLines: "true", maxOutputChars: "500" }),
        call("failure"),
        call("skipped one"),
        call("skipped two"),
        directive({ title: "Second" }),
        call("next")
    ], tools);

    assert.equal((await run.done).code, 1);
    assert.deepEqual(executed, ["failure", "next"]);
    assert.deepEqual(statuses(run, "tool-end"), ["failed", "skipped", "skipped", "done"]);
    assert.deepEqual(statuses(run, "section-end"), ["failed", "done"]);

    assert.deepEqual(
        run.events.filter(event => event.event === "tool-start").map(event => event.toolId),
        ["agent-tool-1", "agent-tool-4"]
    );

    assert.equal(settings[0].combineLines, true);
    assert.equal(settings[0].maxOutputChars, 500);

    assert.deepEqual(settings[1], {
        ...DEFAULT_SECTION_CONFIG,
        title: "Second"
    });
});

test("continue-next-tool handles structured failures, exceptions and invalid results", async () => {
    const { executed, tools } = createTools();

    const run = start([
        directive({ error: "continue-next-tool" }),
        call("failure"),
        call("throw"),
        call("malformed"),
        call("success"),
        directive(),
        call("next")
    ], tools);

    assert.equal((await run.done).code, 1);

    assert.deepEqual(executed, ["failure", "throw", "malformed", "success", "next"]);
    assert.deepEqual(statuses(run, "tool-end"), ["failed", "failed", "failed", "done", "done"]);
    assert.deepEqual(statuses(run, "section-end"), ["failed", "done"]);

    const output = run.output.join("");

    assert.match(output, /Tool calls started: 5/);
    assert.match(output, /Tool calls returned: 4/);
    assert.match(output, /Tool execution failures \(thrown\/structured\): 3/);
    assert.match(output, /Tool calls skipped: 0/);
});

test("stop policy applies again after a continue-next-tool section", async () => {
    const { executed, tools } = createTools();

    const run = start([
        directive({ error: "continue-next-tool" }),
        call("failure"),
        call("continued"),
        directive(),
        call("failure"),
        call("not executed"),
        directive(),
        call("also not executed")
    ], tools);

    assert.equal((await run.done).code, 1);

    assert.deepEqual(executed, ["failure", "continued", "failure"]);
    assert.deepEqual(statuses(run, "tool-end"), ["failed", "done", "failed", "skipped", "skipped"]);
    assert.deepEqual(statuses(run, "section-end"), ["failed", "failed", "skipped"]);
});

test("empty sections are closed without counting as tool calls", async () => {
    const { tools } = createTools();

    const run = start([
        directive(),
        directive({ title: "Second" }),
        directive({ title: "Third" })
    ], tools);

    assert.equal((await run.done).code, 0);
    assert.deepEqual(statuses(run, "section-end"), ["done", "done", "done"]);
    assert.equal(run.events.filter(event => event.event === "tool-start").length, 0);
    assert.match(run.output.join(""), /Tool calls requested: 0/);
});

test("unknown text does not count as a failure or consume a tool ID", async () => {
    const { executed, tools } = createTools();

    const run = start([
        { type: "text", value: "Outside" },
        { type: "unknown", value: "Ordinary text" },
        call("first"),
        directive(),
        call("second")
    ], tools);

    assert.equal((await run.done).code, 0);
    assert.deepEqual(executed, ["first", "second"]);

    assert.deepEqual(
        run.events.filter(event => event.event === "tool-start").map(event => event.toolId),
        ["agent-tool-1", "agent-tool-2"]
    );

    assert.match(run.output.join(""), /Unknown content blocks: 1/);
});

test("user cancellation interrupts the active tool and skips later sections", async () => {
    let release;
    let signal;
    let laterExecuted = false;

    const run = start([
        directive({ error: "continue-next-tool" }),
        { type: "slow" },
        call("skipped"),
        directive(),
        call("also skipped")
    ], {
        slow: {
            run(value, context) {
                signal = context.signal;
                return new Promise(resolve => { release = resolve; });
            }
        },
        example: {
            run() {
                laterExecuted = true;
                return success();
            }
        }
    });

    assert.ok(signal instanceof AbortSignal);
    assert.equal(processor.stop().ok, true);
    assert.equal(signal.aborted, true);

    const overlapping = processor.run({ input: [], tools: {}, onOutput() {}, onExit() {} });

    assert.equal(overlapping.ok, false);

    release(failure("Cancelled"));

    const exit = await run.done;

    assert.equal(exit.signal, "stopped");
    assert.equal(exit.code, null);
    assert.equal(laterExecuted, false);

    assert.deepEqual(statuses(run, "tool-end"), ["interrupted", "skipped", "skipped"]);
    assert.deepEqual(statuses(run, "section-end"), ["interrupted", "skipped"]);

    assert.match(run.output.join(""), /Tool calls skipped: 2/);
    assert.match(run.output.join(""), /Tool calls interrupted: 1/);
    assert.match(run.output.join(""), /Tool execution failures \(thrown\/structured\): 0/);
});