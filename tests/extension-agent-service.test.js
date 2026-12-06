const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const agent = require("../agent");
const { buildExtensionCatalog } = require("../extensions/catalog");
const { buildToolRegistrySnapshot } = require("../extensions/tool-registry");
const { describePlatform } = require("../shell/runtime-metadata");
const { definition, batch } = require("./helpers/dynamic-tool-fixtures");

const fence = "`".repeat(3);

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-agent-service-"));
    const root = fs.realpathSync.native(temporary);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function tool(id, content, schema = definition()) {
        const directory = path.join(root, id);

        fs.mkdirSync(directory);

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: schema
        }));

        fs.writeFileSync(path.join(directory, "help.md"), `# ${id}\n\n${content}`);

        fs.writeFileSync(path.join(directory, "index.cjs"), [
            'module.exports = ({ args, payload }) => ({',
            '    ok: true,',
            '    output: "DYNAMIC_WORKER_RESULT:" + JSON.stringify({ args, payload }) + "\\n"',
            '});'
        ].join("\n"));

        return directory;
    }

    const selectedDirectory = tool("example-tool", "Selected tool documentation.");
    tool("unselected-tool", "Unselected tool documentation.");

    async function snapshot() {
        return buildToolRegistrySnapshot(await buildExtensionCatalog("tools", root));
    }

    async function service(verifyAuthorization, toolIds = ["example-tool"]) {
        return agent.createWithDynamicTools(await snapshot(), {
            toolIds, verifyAuthorization
        });
    }

    return { root, selectedDirectory, snapshot, service };
}

function invocation(id = "example-tool", message = "example") {
    return batch([
        `~~:${id} message=${message}`,
        fence,
        "literal payload",
        fence
    ].join("\n"));
}

function dynamicModule(parsed) {
    assert.equal(parsed.ok, true, parsed.error);

    const module = parsed.modules.find(item => item.dynamicTool === true);

    assert.ok(module, "Expected a dynamic module.");

    return module;
}

async function execute(service, input, cwd) {
    const output = [];

    let resolveExit;
    const completion = new Promise(resolve => { resolveExit = resolve; });

    const started = await service.run({
        input, cwd,
        appVersion: "extension-service-test",
        appStartedAt: "test",
        runtimeInfo: {
            ...describePlatform(process.platform),
            ok: true,
            version: "test-runtime"
        },
        onOutput(chunk) {
            output.push(typeof chunk === "string" ? chunk : JSON.stringify(chunk));
        },
        onExit(...args) {
            resolveExit(args);
        }
    });

    assert.equal(started.ok, true, started.error);

    const exit = await completion;

    return { exit, output: output.join("\n") };
}

test("Default Agent parsing and diagnostics do not recognize discovered dynamic tools", async t => {
    const f = fixture(t);
    const selected = await f.service(async () => false);
    const source = invocation();

    assert.equal(agent.parse(source).ok, false);
    assert.equal(agent.diagnose(source).diagnostics.length, 1);

    assert.equal(dynamicModule(selected.parse(source)).type, "example-tool");
    assert.deepEqual(selected.diagnose(source).diagnostics, []);

    const unselected = invocation("unselected-tool");

    assert.equal(selected.parse(unselected).ok, false);
    assert.equal(selected.diagnose(unselected).diagnostics.length, 1);

    assert.equal(agent.parse(batch("~~:echo unchanged")).ok, true);
    assert.deepEqual(agent.diagnose(batch("~~:echo unchanged")).diagnostics, []);
});

test("Unified service parsing carries the same selection into Help and renderer metadata", async t => {
    const f = fixture(t);
    let authorizationCalls = 0;

    const selected = await f.service(async () => {
        authorizationCalls++;
        return false;
    });

    const parsed = selected.parse(batch("~~:help"));
    const help = parsed.modules.find(item => item.type === "help");

    assert.deepEqual(help.dynamicHelpNames, ["example-tool"]);

    const module = dynamicModule(selected.parse(invocation()));

    assert.equal(module.dynamicDefinition.payload, "text");
    assert.equal(module.dynamicDefinition.arguments[0].name, "message");
    assert.equal(module.value, "literal payload");

    assert.deepEqual(selected.diagnose(invocation()).diagnostics, []);
    assert.equal(authorizationCalls, 0, "Inspection must not request execution authorization.");
});

test("Service selection remains stable when the caller's selected IDs change", async t => {
    const f = fixture(t);
    const snapshot = await f.snapshot();
    const ids = ["example-tool"];

    const pending = agent.createWithDynamicTools(snapshot, {
        toolIds: ids,
        verifyAuthorization: async () => false
    });

    ids[0] = "unselected-tool";

    const selected = await pending;

    assert.equal(selected.parse(invocation()).ok, true);
    assert.equal(selected.parse(invocation("unselected-tool")).ok, false);
});

test("Dynamic service construction requires explicit valid selection and authorization verifier", async t => {
    const f = fixture(t);
    const snapshot = await f.snapshot();

    await assert.rejects(agent.createWithDynamicTools(snapshot), /explicit selected tool IDs/);

    await assert.rejects(agent.createWithDynamicTools(snapshot, {
        toolIds: ["example-tool"]
    }), /authorization verifier/);

    await assert.rejects(agent.createWithDynamicTools(snapshot, {
        toolIds: ["example-tool", "example-tool"],
        verifyAuthorization: async () => false
    }), /Duplicate/);

    await assert.rejects(agent.createWithDynamicTools(snapshot, {
        toolIds: ["missing-tool"],
        verifyAuthorization: async () => false
    }), /unique candidate/);

    const empty = await agent.createWithDynamicTools(snapshot, {
        toolIds: [],
        verifyAuthorization: async () => false
    });

    assert.equal(empty.parse(invocation()).ok, false);
    assert.equal(empty.parse(batch("~~:help")).ok, true);
});

test("Unreadable selected Help prevents publication of a partially composed service", async t => {
    const f = fixture(t);
    const snapshot = await f.snapshot();

    fs.unlinkSync(path.join(f.selectedDirectory, "help.md"));

    await assert.rejects(agent.createWithDynamicTools(snapshot, {
        toolIds: ["example-tool"],
        verifyAuthorization: async () => false
    }), /missing/i);

    assert.equal(agent.parse(invocation()).ok, false);
});

test("Construction cancellation prevents publication of the selected Agent service", async t => {
    const f = fixture(t);
    const snapshot = await f.snapshot();
    const controller = new AbortController();

    controller.abort(new Error("Service construction cancelled."));

    await assert.rejects(agent.createWithDynamicTools(snapshot, {
        toolIds: ["example-tool"],
        verifyAuthorization: async () => false,
        signal: controller.signal
    }), /Service construction cancelled/);
});

test("Selected Help executes through the real Agent processor without authorizing extension code", { timeout: 20000 }, async t => {
    const f = fixture(t);
    let authorizationCalls = 0;

    const service = await f.service(async () => {
        authorizationCalls++;
        return false;
    });

    const listing = await execute(service, batch("~~:help"), f.root);

    assert.match(listing.output, /Available tools:[^\r\n]*example-tool/);
    assert.doesNotMatch(listing.output, /unselected-tool/);

    const documentation = await execute(service, batch('~~:help tool="example-tool"'), f.root);

    assert.match(documentation.output, /Selected tool documentation/);
    assert.match(documentation.output, /Validated invocation definition/);
    assert.doesNotMatch(documentation.output, /DYNAMIC_WORKER_RESULT:/);
    assert.equal(authorizationCalls, 0);
});

test("Dynamic service executes explicitly selected tools using typed arguments and exact payloads", { timeout: 20000 }, async t => {
    const f = fixture(t);
    let authorizationCalls = 0;

    const service = await f.service(async (candidate, context) => {
        authorizationCalls++;

        assert.equal(candidate.entry.manifest.id, "example-tool");
        assert.equal(context.cwd, f.root);
        assert.equal(context.signal.aborted, false);

        // Test-only authorization of a temporary fixture.
        return true;
    });

    const source = batch([
        '~~:example-tool message="example value" note="" count=-5 enabled=false',
        fence,
        "first",
        "second",
        fence,
        "~~:echo AFTER_DYNAMIC_TOOL"
    ].join("\n"));

    const result = await execute(service, source, f.root);

    assert.equal(authorizationCalls, 1);

    const expected = JSON.stringify({
        args: { message: "example value", note: "", count: -5, enabled: false },
        payload: "first\nsecond"
    });

    assert.ok(result.output.includes(`DYNAMIC_WORKER_RESULT:${expected}`), result.output);
    assert.match(result.output, /AFTER_DYNAMIC_TOOL/);
});

test("Authorization is checked again for every dynamic invocation and denial follows section policy", { timeout: 20000 }, async t => {
    const f = fixture(t);
    let authorizationCalls = 0;

    const service = await f.service(async () => ++authorizationCalls === 1);

    const source = batch([
        '~~:section title="Authorization regression" error=stop',
        "~~:example-tool message=first",
        fence,
        "first payload",
        fence,
        "~~:example-tool message=second",
        fence,
        "second payload",
        fence,
        "~~:echo MUST_NOT_EXECUTE"
    ].join("\n"));

    const result = await execute(service, source, f.root);

    assert.equal(authorizationCalls, 2);
    assert.equal((result.output.match(/DYNAMIC_WORKER_RESULT:/g) ?? []).length, 1);
    assert.match(result.output, /not authorized for execution/);
    assert.doesNotMatch(result.output, /MUST_NOT_EXECUTE/);
});

function deferred() {
    let resolve, reject;

    const promise = new Promise((accept, decline) => {
        resolve = accept;
        reject = decline;
    });

    return { promise, resolve, reject };
}

async function until(predicate, message) {
    const deadline = performance.now() + 10000;

    while (!predicate()) {
        assert.ok(performance.now() < deadline, message);

        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

function startLifecycleRun(t, service, input, cwd) {
    const output = [];
    const events = [];
    const completion = deferred();
    let completed = false;

    const started = service.run({
        input, cwd,
        appVersion: "extension-lifecycle-test",
        appStartedAt: "test",
        runtimeInfo: {
            ...describePlatform(process.platform), ok: true, version: "test-runtime"
        },
        onOutput(text, metadata) {
            if (metadata?.event) events.push(metadata);
            else output.push(text);
        },
        onExit(result) {
            completed = true;
            completion.resolve(result);
        }
    });

    assert.equal(started.ok, true, started.error);

    t.after(async () => {
        if (!completed) service.stop();

        await completion.promise;
    });

    return {
        events,
        done: completion.promise,
        output: () => output.join(""),
        statuses: () => events.filter(event => event.event === "tool-end").map(event => event.status)
    };
}

function lifecycleInput(timeout = 20000) {
    return batch([
        `~~:section title="Cancellation probe" error=stop timeout=${timeout}`,
        "~~:example-tool message=probe",
        fence,
        "probe payload",
        fence,
        "~~:echo SAME_SECTION_CONTINUED",
        '~~:section title="Recovery" error=stop timeout=10000',
        "~~:echo NEXT_SECTION_CONTINUED"
    ].join("\n"));
}

function installLifecycleWorker(f, wait) {
    const marker = path.join(f.selectedDirectory, "worker-launched.txt");

    fs.writeFileSync(path.join(f.selectedDirectory, "index.cjs"), [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'fs.writeFileSync(path.join(__dirname, "worker-launched.txt"), "launched");',
        'module.exports = async () => {',
        '    console.log("DYNAMIC_LIFECYCLE_READY");',
        ...(wait ? [
            '    await new Promise(resolve => setTimeout(resolve, 60000));'
        ] : []),
        '    return { ok: true, output: "DYNAMIC_LIFECYCLE_COMPLETED" };',
        '};'
    ].join("\n"));

    return marker;
}

function requestCurrentSkip(service, action) {
    const current = service.getExecutionSnapshot();

    assert.ok(current, "Missing active execution snapshot.");
    assert.equal(current.tool.name, "example-tool");
    assert.equal(current.skip[action], true);

    const request = {
        action, runId: current.runId,
        sectionId: current.section.id, toolId: current.tool.id
    };

    const accepted = service.requestSkip(request);

    assert.equal(accepted.ok, true, accepted.error);
    assert.equal(service.requestSkip(request).ok, false, "Duplicate skip was accepted.");

    return request;
}

async function verifyAuthorizationCancellation(t, action, lateResult) {
    const f = fixture(t);
    const marker = installLifecycleWorker(f, false);
    const pending = deferred();
    let verificationSignal;
    let authorizationCalls = 0;

    const service = await f.service(async (_candidate, context) => {
        authorizationCalls++;
        verificationSignal = context.signal;

        return pending.promise;
    });

    // Ensure cleanup can release even a verifier that has not settled.
    t.after(() => pending.resolve(false));

    const run = startLifecycleRun(t, service,
        lifecycleInput(action === "deadline" ? 1500 : 20000), f.root);

    await until(() => authorizationCalls === 1,
        "Dynamic authorization did not start.");

    assert.equal(fs.existsSync(marker), false, "Worker launched before authorization.");

    const snapshot = service.getExecutionSnapshot();

    assert.equal(snapshot.tool.name, "example-tool");
    assert.equal(snapshot.counts.started, 1);
    assert.equal(snapshot.counts.returned, 0);

    let staleRequest;

    if (action === "stop") {
        assert.equal(service.stop().ok, true);
    } else if (action === "tool" || action === "section") {
        staleRequest = requestCurrentSkip(service, action);
    }

    // Completion must occur while the authorization promise remains
    // pending. Resolving it first would conceal the cancellation bug.
    const exit = await Promise.race([
        run.done,
        new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error(
                "Agent did not settle while authorization remained pending."
            )), 5000);

            run.done.then(() => clearTimeout(timer));
        })
    ]);

    assert.equal(verificationSignal.aborted, true);
    assert.equal(authorizationCalls, 1);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(service.getExecutionSnapshot(), null);

    if (action === "stop") {
        assert.equal(exit.signal, "stopped");
        assert.doesNotMatch(run.output(), /SAME_SECTION_CONTINUED/);
        assert.doesNotMatch(run.output(), /NEXT_SECTION_CONTINUED/);
    } else {
        if (action === "deadline") {
            // A deadline during authorization must have the same scheduler
            // semantics as a deadline interrupting an executing worker.
            // Use an independently executed reference case rather than
            // treating a timeout as an ordinary tool failure or Skip.
            const referenceFixture = fixture(t);
            const referenceMarker = installLifecycleWorker(referenceFixture, true);
            const referenceService = await referenceFixture.service(async () => true);

            const referenceRun = startLifecycleRun(t, referenceService,
                lifecycleInput(1500), referenceFixture.root);

            await until(() => referenceRun.output().includes("DYNAMIC_LIFECYCLE_READY"),
                "Reference worker did not start before its section deadline.");

            assert.equal(fs.existsSync(referenceMarker), true);

            const referenceExit = await referenceRun.done;

            // The fixture uses error=stop. A deadline must stop the
            // entire batch rather than continue into the recovery section.
            assert.deepEqual(exit, { code: null, signal: "timeout" });
            assert.deepEqual(referenceExit, { code: null, signal: "timeout" });

            assert.deepEqual(run.statuses(), referenceRun.statuses(),
                "Authorization timeout changed tool outcome accounting.");

            for (const timedRun of [run, referenceRun]) {
                const output = timedRun.output();

                assert.match(output, /Signal: timeout\b/);
                assert.match(output, /Tool calls requested: 3\b/);
                assert.match(output, /Tool calls started: 1\b/);
                assert.match(output, /Tool calls returned: 1\b/);
                assert.match(output, /Tool calls skipped: 2\b/);
                assert.match(output, /Tool calls interrupted: 1\b/);
                assert.match(output, /Sections timed out: 1\b/);
                assert.match(output, /Tool execution failures \(thrown\/structured\): 0\b/);

                assert.doesNotMatch(output, /DYNAMIC_LIFECYCLE_COMPLETED/);
                assert.doesNotMatch(output, /SAME_SECTION_CONTINUED/);
                assert.doesNotMatch(output, /NEXT_SECTION_CONTINUED/);
            }

            assert.equal(fs.existsSync(marker), false,
                "Cancelled authorization unexpectedly launched its worker.");
        } else {
            assert.deepEqual(exit, { code: 1, signal: null });

            // Explicit Skip has different continuation semantics from
            // a section timeout governed by error=stop.
            if (action === "tool") {
                assert.deepEqual(run.statuses(), ["interrupted", "done", "done"]);
                assert.match(run.output(), /SAME_SECTION_CONTINUED/);
            } else {
                assert.deepEqual(run.statuses(), ["interrupted", "skipped", "done"]);
                assert.doesNotMatch(run.output(), /SAME_SECTION_CONTINUED/);
            }

            assert.match(run.output(), /NEXT_SECTION_CONTINUED/);
        }
    }

    if (staleRequest) assert.equal(service.requestSkip(staleRequest).ok, false);

    const retainedOutput = run.output();
    const retainedEvents = JSON.stringify(run.events);

    // Late success must never launch a worker. Late rejection must
    // also remain handled after the original Agent run has settled.
    if (lateResult === "reject") pending.reject(new Error("Late verifier rejection."));
    else pending.resolve(true);

    const recovery = await execute(agent, batch("~~:echo AUTHORIZATION_RECOVERY"), f.root);

    assert.match(recovery.output, /AUTHORIZATION_RECOVERY/);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(run.output(), retainedOutput);
    assert.equal(JSON.stringify(run.events), retainedEvents);
}

for (const [action, lateResult] of [
    ["stop", "resolve"],
    ["tool", "resolve"],
    ["section", "reject"],
    ["deadline", "resolve"]
]) {
    test(`Cancellation during pending authorization: ${action}, late ${lateResult}`, {
        timeout: 25000
    }, async t => {
        await verifyAuthorizationCancellation(t, action, lateResult);
    });
}

for (const action of ["tool", "section"]) {
    test(`Skip ${action} terminates a real dynamic worker and preserves scheduler accounting`, {
        timeout: 25000
    }, async t => {
        const f = fixture(t);
        const marker = installLifecycleWorker(f, true);

        const service = await f.service(async () => true);
        const run = startLifecycleRun(t, service, lifecycleInput(), f.root);

        await until(() => run.output().includes("DYNAMIC_LIFECYCLE_READY"),
            "Dynamic worker did not report readiness.");

        assert.equal(fs.existsSync(marker), true);

        const snapshot = service.getExecutionSnapshot();

        assert.equal(snapshot.tool.name, "example-tool");
        assert.equal(snapshot.tool.hasOutput, true);
        assert.equal(snapshot.counts.started, 1);

        const request = requestCurrentSkip(service, action);
        const exit = await run.done;

        assert.deepEqual(exit, { code: 1, signal: null }, run.output());

        assert.deepEqual(run.statuses(), action === "tool"
            ? ["interrupted", "done", "done"]
            : ["interrupted", "skipped", "done"]);

        assert.doesNotMatch(run.output(), /DYNAMIC_LIFECYCLE_COMPLETED/);
        assert.match(run.output(), /NEXT_SECTION_CONTINUED/);

        if (action === "tool") assert.match(run.output(), /SAME_SECTION_CONTINUED/);
        else assert.doesNotMatch(run.output(), /SAME_SECTION_CONTINUED/);

        assert.equal(service.getExecutionSnapshot(), null);
        assert.equal(service.requestSkip(request).ok, false);
    });
}

test("Selected Agent services share one execution lock and cannot bypass an active run", {
    timeout: 25000
}, async t => {
    const f = fixture(t);
    const marker = installLifecycleWorker(f, true);

    const first = await f.service(async () => true);
    const second = await f.service(async () => true);

    const run = startLifecycleRun(t, first, invocation(), f.root);

    await until(() => run.output().includes("DYNAMIC_LIFECYCLE_READY"),
        "First Agent service did not start its dynamic worker.");

    const snapshot = first.getExecutionSnapshot();

    assert.equal(fs.existsSync(marker), true);
    assert.equal(agent.getExecutionSnapshot().runId, snapshot.runId);
    assert.equal(second.getExecutionSnapshot().runId, snapshot.runId);

    for (const service of [agent, second]) {
        const attempted = service.run({
            input: batch("~~:echo MUST_NOT_START"), cwd: f.root,
            onOutput() { assert.fail("Concurrent run emitted output."); },
            onExit() { assert.fail("Concurrent run emitted completion."); }
        });

        assert.equal(attempted.ok, false);
        assert.match(attempted.error, /already running/);
    }

    assert.equal(first.stop().ok, true);

    const exit = await run.done;

    assert.equal(exit.signal, "stopped");
    assert.equal(agent.getExecutionSnapshot(), null);
    assert.equal(second.getExecutionSnapshot(), null);

    const recovery = await execute(second, batch("~~:echo SHARED_LOCK_RELEASED"), f.root);

    assert.match(recovery.output, /SHARED_LOCK_RELEASED/);
});