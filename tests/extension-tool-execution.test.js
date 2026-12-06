const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { buildExtensionCatalog } = require("../extensions/catalog");
const { buildToolRegistrySnapshot } = require("../extensions/tool-registry");
const { createToolExecutionAdapters } = require("../extensions/tool-execution");
const { parse } = require("../agent/parser");
const { toolNames } = require("../agent/tools/registry");

const processor = require("../agent/modules/text/processor");
const productionAgent = require("../agent");
const echo = require("../agent/tools/echo");

const fence = "`".repeat(3);

function batch(body) {
    return ["@agent-" + "start", body, "@agent-" + "end"].join("\n");
}

function textPayload(value) {
    return [fence, value, fence].join("\n");
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-execution-"));
    const directory = fs.realpathSync.native(temporary);
    const root = path.join(directory, "tools");
    const cwd = path.join(directory, "project");

    fs.mkdirSync(root);
    fs.mkdirSync(cwd);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function tool(id, source, overrides = {}) {
        const extension = path.join(root, id);

        fs.mkdirSync(extension, { recursive: true });
        fs.writeFileSync(path.join(extension, "help.md"), "# Test tool");
        fs.writeFileSync(path.join(extension, "index.cjs"), source);

        fs.writeFileSync(path.join(extension, "extension.json"), JSON.stringify({
            version: 1,
            kind: "tools",
            id,
            definition: {
                description: "Test dynamic Agent execution.",
                runtime: "node",
                entrypoint: "index.cjs",
                platforms: ["win32", "linux"],
                arguments: [
                    { name: "name", type: "string", required: true },
                    { name: "count", type: "integer", default: 3 },
                    { name: "enabled", type: "boolean", default: false }
                ],
                payload: "none",
                ...overrides
            }
        }));

        return extension;
    }

    async function snapshot(options = {}) {
        const catalog = await buildExtensionCatalog("tools", root, options);

        return buildToolRegistrySnapshot(catalog);
    }

    // Only local, test-created fixtures receive this test authorization.
    // No production trust decision is simulated by application code.
    async function adapters(toolIds, verifyAuthorization = async () => true) {
        return createToolExecutionAdapters(await snapshot(), {
            toolIds, verifyAuthorization
        });
    }

    return { directory, root, cwd, tool, snapshot, adapters };
}

function parseWithAdapters(source, adapters) {
    const parsed = parse(source, new Set(toolNames), adapters.getDefinitions());

    assert.equal(parsed.ok, true, parsed.error);

    return parsed.modules;
}

function execute(f, adapters, source, observe = () => {}) {
    const modules = parseWithAdapters(source, adapters);

    return new Promise((resolve, reject) => {
        const output = [];

        try {
            const started = processor.run({
                input: modules,
                cwd: f.cwd,
                tools: Object.freeze({ echo, ...adapters.tools }),
                onOutput(value, metadata) {
                    const text = String(value ?? "");

                    output.push({ text, metadata });
                    observe(text, metadata);
                },
                onExit(exit) {
                    resolve({
                        exit,
                        output,
                        text: output.map(item => item.text).join("")
                    });
                }
            });

            if (!started.ok) {
                reject(new Error(started.error || "Agent processor refused execution."));
            }
        } catch (error) {
            reject(error);
        }
    });
}

test("Execution adapters require explicit candidate selection and an authorization verifier", async t => {
    const f = fixture(t);

    f.tool("example-tool", "module.exports = () => ({ ok: true });");

    const snapshot = await f.snapshot();

    assert.throws(() => createToolExecutionAdapters(snapshot), /explicit list/);

    assert.throws(() => createToolExecutionAdapters(snapshot, {
        toolIds: ["example-tool"]
    }), /authorization verifier/);

    assert.throws(() => createToolExecutionAdapters(snapshot, {
        toolIds: ["missing-tool"], verifyAuthorization: () => true
    }), /unique candidate/);

    assert.throws(() => createToolExecutionAdapters(snapshot, {
        toolIds: ["example-tool", "example-tool"], verifyAuthorization: () => true
    }), /Duplicate selected/);

    assert.throws(() => createToolExecutionAdapters(snapshot, {
        toolIds: ["echo"], verifyAuthorization: () => true
    }), /Reserved dynamic tool ID/);

    const none = createToolExecutionAdapters(snapshot, {
        toolIds: [], verifyAuthorization: () => true
    });

    assert.deepEqual(Object.keys(none.tools), []);
    assert.equal(none.getDefinitions().size, 0);
});

test("Incomplete and invalid candidates cannot be selected for execution", async t => {
    const f = fixture(t);

    f.tool("valid", "module.exports = () => ({ ok: true });");
    f.tool("invalid", "module.exports = () => ({ ok: true });", {
        runtime: "unsupported"
    });

    const snapshot = await f.snapshot();

    assert.throws(() => createToolExecutionAdapters(snapshot, {
        toolIds: ["invalid"], verifyAuthorization: () => true
    }), /not ready for execution/);

    const incomplete = await f.snapshot({
        limits: { maxCandidates: 1 }
    });

    assert.equal(incomplete.complete, false);

    assert.throws(() => createToolExecutionAdapters(incomplete, {
        toolIds: ["valid"], verifyAuthorization: () => true
    }), /incomplete registry/);
});

test("Execution adapter snapshots are fixed and returned definition maps are independent", async t => {
    const f = fixture(t);

    f.tool("example-tool", "module.exports = () => ({ ok: true });");
    f.tool("another-tool", "module.exports = () => ({ ok: true });");

    const ids = ["example-tool"];
    const adapters = await f.adapters(ids);

    ids.push("another-tool");
    adapters.getDefinitions().clear();

    assert.deepEqual(Object.keys(adapters.tools), ["example-tool"]);
    assert.deepEqual([...adapters.getDefinitions().keys()], ["example-tool"]);

    assert.ok(Object.isFrozen(adapters));
    assert.ok(Object.isFrozen(adapters.tools));
    assert.ok(Object.isFrozen(adapters.tools["example-tool"]));

    assert.equal(adapters.getDefinitions().has("another-tool"), false);
});

test("Dynamic tools execute through the real Agent processor alongside built-in tools", {
    timeout: 15000
}, async t => {
    const f = fixture(t);
    const authorized = [];

    f.tool("no-payload", `
module.exports = ({ args, payload, cwd }) => {
    const fs = require("node:fs");
    fs.writeFileSync("none.json", JSON.stringify({ args, payload, cwd }));
    console.log("DYNAMIC_STREAM");
    return { ok: true, output: "DYNAMIC_FINAL\\n" };
};
`);

    f.tool("text-payload", `
module.exports = ({ args, payload }) => {
    require("node:fs").writeFileSync("text.json", JSON.stringify({ args, payload }));
    return { ok: true, output: "TEXT_COMPLETE\\n" };
};
`, { payload: "text" });

    const adapters = await f.adapters(["no-payload", "text-payload"], (candidate, context) => {
        authorized.push({ id: candidate.entry.manifest.id, cwd: context.cwd });

        return true;
    });

    const content = "  Grüße 世界\r\nsecond line  ";

    const source = batch([
        "~~:echo BEFORE_DYNAMIC",
        '~~:no-payload name="example" count=12',
        '~~:text-payload name="payload" enabled=true',
        textPayload(content),
        "~~:echo AFTER_DYNAMIC"
    ].join("\n"));

    const run = await execute(f, adapters, source);

    assert.equal(run.exit.code, 0, run.text);

    for (const expected of [
        "BEFORE_DYNAMIC", "DYNAMIC_STREAM", "DYNAMIC_FINAL",
        "TEXT_COMPLETE", "AFTER_DYNAMIC"
    ]) {
        assert.match(run.text, new RegExp(expected));
    }

    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.cwd, "none.json"), "utf8")), {
        args: { name: "example", count: 12, enabled: false },
        payload: null,
        cwd: f.cwd
    });

    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.cwd, "text.json"), "utf8")), {
        args: { name: "payload", count: 3, enabled: true },
        payload: content
    });

    assert.deepEqual(authorized, [
        { id: "no-payload", cwd: f.cwd },
        { id: "text-payload", cwd: f.cwd }
    ]);
});

test("Authorization is checked for each invocation rather than cached by the adapter", {
    timeout: 15000
}, async t => {
    const f = fixture(t);
    let checks = 0;

    f.tool("example-tool", `
module.exports = ({ args }) => {
    require("node:fs").appendFileSync("executed.txt", args.name + "\\n");
    return { ok: true, output: "AUTHORIZED_EXECUTION\\n" };
};
`);

    const adapters = await f.adapters(["example-tool"], () => ++checks === 1);

    const source = batch([
        "~~:example-tool name=first",
        "~~:example-tool name=second",
        "~~:echo SHOULD_NOT_RUN"
    ].join("\n"));

    const run = await execute(f, adapters, source);

    assert.equal(checks, 2);
    assert.notEqual(run.exit.code, 0);
    assert.match(run.text, /not authorized for execution/);

    assert.equal(fs.readFileSync(path.join(f.cwd, "executed.txt"), "utf8"), "first\n");
    assert.equal(run.text.includes("SHOULD_NOT_RUN"), false);
});

test("Authorization rejection and exceptions prevent implementation loading", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.tool("example-tool", `
require("node:fs").writeFileSync("unexpected.txt", "loaded");
module.exports = () => ({ ok: true });
`);

    for (const verify of [
        () => false,
        () => undefined,
        () => "true",
        () => { throw new Error("AUTHORIZATION_FAILURE"); }
    ]) {
        const adapters = await f.adapters(["example-tool"], verify);

        const result = await adapters.tools["example-tool"].run({
            args: { name: "example" },
            payload: undefined
        }, {
            cwd: f.cwd,
            onOutput() {}
        });

        assert.equal(result.ok, false);
        assert.match(result.error, /not authorized|AUTHORIZATION_FAILURE/);
        assert.equal(fs.existsSync(path.join(f.cwd, "unexpected.txt")), false);
    }
});

test("Dynamic tool failures follow the existing section error policies", {
    timeout: 20000
}, async t => {
    const f = fixture(t);

    f.tool("failing-tool", `
module.exports = () => ({
    ok: false,
    error: "DYNAMIC_OPERATION_FAILED",
    output: "PARTIAL_DYNAMIC_OUTPUT\\n",
    exitCode: 7
});
`);

    const adapters = await f.adapters(["failing-tool"]);

    for (const [policy, sameSection, nextSection] of [
        ["stop", false, false],
        ["skip-section", false, true],
        ["continue-next-tool", true, true]
    ]) {
        const source = batch([
            '~~:section title="First" error=' + policy,
            "~~:failing-tool name=example",
            "~~:echo SAME_SECTION_MARKER",
            '~~:section title="Second"',
            "~~:echo NEXT_SECTION_MARKER"
        ].join("\n"));

        const run = await execute(f, adapters, source);

        assert.match(run.text, /DYNAMIC_OPERATION_FAILED/);
        assert.match(run.text, /PARTIAL_DYNAMIC_OUTPUT/);

        assert.equal(run.text.includes("SAME_SECTION_MARKER"), sameSection, policy);
        assert.equal(run.text.includes("NEXT_SECTION_MARKER"), nextSection, policy);
    }
});

test("Dynamic execution remains subject to section output budgets", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.tool("example-tool", `
module.exports = () => {
    console.log("A".repeat(8192));
    require("node:fs").writeFileSync("completed.txt", "completed");

    return { ok: true, output: "B".repeat(8192) };
};
`);

    const adapters = await f.adapters(["example-tool"]);

    const source = batch([
        '~~:section title="Bounded" maxOutputChars=200 maxLineLength=100',
        "~~:example-tool name=example",
        '~~:section title="Unbounded"',
        "~~:echo AFTER_BOUNDED_TOOL"
    ].join("\n"));

    const run = await execute(f, adapters, source);

    assert.equal(run.exit.code, 0, run.text.slice(-3000));
    assert.equal(fs.readFileSync(path.join(f.cwd, "completed.txt"), "utf8"), "completed");
    assert.match(run.text, /AFTER_BOUNDED_TOOL/);

    const humanFrames = run.output.filter(item =>
        !item.metadata?.event && item.metadata?.stream !== "diagnostic");

    const toolFrames = humanFrames.filter(item =>
        item.metadata?.outputOwner?.toolId === "agent-tool-1");

    assert.ok(toolFrames.length > 0, "Expected output owned by the dynamic tool.");

    const raw = toolFrames.map(item => item.text).join("");
    const processed = toolFrames.map(item => item.metadata?.processedText ?? item.text).join("");

    const allProcessed = humanFrames.map(item =>
        item.metadata?.processedText ?? item.text).join("");

    assert.ok(raw.includes("A".repeat(8192)), "Raw must preserve complete streamed output.");
    assert.ok(raw.includes("B".repeat(8192)), "Raw must preserve complete returned output.");

    assert.ok(processed.length <= 200, `Dynamic tool exceeded section budget: ${processed.length}`);
    assert.equal(processed.includes("A".repeat(101)), false);
    assert.equal(processed.includes("B".repeat(101)), false);

    assert.equal(allProcessed.includes("A".repeat(8192)), false);
    assert.equal(allProcessed.includes("B".repeat(8192)), false);
    assert.match(allProcessed, /AFTER_BOUNDED_TOOL/);
});

test("A section deadline cancels a dynamic worker and allows the next section to run", {
    timeout: 15000
}, async t => {
    const f = fixture(t);

    f.tool("slow-tool", `
module.exports = async () => {
    console.log("SLOW_TOOL_STARTED");

    await new Promise(resolve => setTimeout(resolve, 6000));

    require("node:fs").writeFileSync("unexpected.txt", "late completion");

    return { ok: true };
};
`);

    const adapters = await f.adapters(["slow-tool"]);

    const source = batch([
        '~~:section title="Timed" timeout=1500 error=skip-section',
        "~~:slow-tool name=example",
        "~~:echo SKIPPED_AFTER_TIMEOUT",
        '~~:section title="Recovery"',
        "~~:echo RECOVERED_AFTER_TIMEOUT"
    ].join("\n"));

    const run = await execute(f, adapters, source);

    assert.match(run.text, /RECOVERED_AFTER_TIMEOUT/);
    assert.equal(run.text.includes("SKIPPED_AFTER_TIMEOUT"), false);
    assert.equal(fs.existsSync(path.join(f.cwd, "unexpected.txt")), false);
});

test("Agent Stop cancels a dynamic invocation and releases the execution lock", {
    timeout: 20000
}, async t => {
    const f = fixture(t);
    let stopRequested = false;
    let stopResult;

    f.tool("slow-tool", `
module.exports = async () => {
    console.log("DYNAMIC_READY_FOR_STOP");

    await new Promise(resolve => setTimeout(resolve, 8000));

    require("node:fs").writeFileSync("unexpected.txt", "late completion");

    return { ok: true };
};
`);

    const adapters = await f.adapters(["slow-tool"]);

    const source = batch([
        "~~:slow-tool name=example",
        "~~:echo AFTER_STOP_MARKER"
    ].join("\n"));

    const stopped = await execute(f, adapters, source, text => {
        if (!stopRequested && text.includes("DYNAMIC_READY_FOR_STOP")) {
            stopRequested = true;
            stopResult = processor.stop();
        }
    });

    assert.equal(stopRequested, true);
    assert.equal(stopResult.ok, true);
    assert.notEqual(stopped.exit.code, 0);
    assert.equal(stopped.text.includes("AFTER_STOP_MARKER"), false);
    assert.equal(fs.existsSync(path.join(f.cwd, "unexpected.txt")), false);

    const recovered = await execute(f, adapters, batch("~~:echo AGENT_RECOVERED"));

    assert.equal(recovered.exit.code, 0);
    assert.match(recovered.text, /AGENT_RECOVERED/);
});

test("Creating execution adapters does not register dynamic tools in the production Agent", async t => {
    const f = fixture(t);

    f.tool("example-tool", "module.exports = () => ({ ok: true });");

    const adapters = await f.adapters(["example-tool"]);
    const source = batch("~~:example-tool name=example");

    assert.equal(parseWithAdapters(source, adapters).some(module => module.type === "example-tool"), true);

    const production = productionAgent.parse(source);

    assert.equal(production.ok, false);
    assert.match(production.error, /Unknown Agent invocation/);
});