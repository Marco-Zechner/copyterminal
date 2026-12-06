const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const agent = require("../agent");
const { createExtensionConfig } = require("../extensions/config");
const { createToolTrustStore } = require("../extensions/tool-trust-store");
const { createToolTrustService } = require("../extensions/tool-trust");
const { createAuthorizedAgentRegistry } = require("../extensions/authorized-agent");
const { renderToolHelpBytes } = require("../extensions/tool-help");
const { definition } = require("./helpers/dynamic-tool-fixtures");

const ID = "example-tool";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-authorized-agent-"));
    const root = fs.realpathSync.native(temporary);
    const tools = path.join(root, "tools");
    const data = path.join(root, "data");
    const cwd = path.join(root, "project");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(tools);
    fs.mkdirSync(cwd);

    function bundle(id, documentation = "# Approved fixture documentation") {
        const directory = path.join(tools, id);

        fs.mkdirSync(directory);

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "tools", id, definition: definition()
        }));

        fs.writeFileSync(path.join(directory, "help.md"), documentation);

        const marker = path.join(cwd, `${id}-launched.txt`);

        const implementation = [
            'const fs = require("node:fs");',
            `fs.writeFileSync(${JSON.stringify(marker)}, "launched");`,
            'module.exports = ({ args, payload }) => ({',
            '    ok: true, output: "AUTHORIZED_WORKER:" + args.message + ":" + args.count + ":" + payload',
            '});'
        ].join("\n");

        const entrypoint = path.join(directory, "index.cjs");

        fs.writeFileSync(entrypoint, implementation);

        return { directory, entrypoint, marker, implementation };
    }

    const first = bundle(ID);
    const second = bundle("unselected-tool", "# Unselected fixture documentation");

    const config = createExtensionConfig(data);
    config.save({ tools });

    const store = createToolTrustStore(data);

    let confirmations = 0;

    const trust = createToolTrustService({
        config, store,
        async confirmApproval() {
            confirmations++;

            return true;
        }
    });

    const registry = createAuthorizedAgentRegistry({ config, store, trust });

    return {
        root, tools, data, cwd, first, second, config, store, trust, registry,
        confirmations: () => confirmations
    };
}

function batch(lines) {
    return ["@agent-start", ...lines, "@agent-end"].join("\n");
}

function invocation(id = ID) {
    const fence = "`".repeat(3);

    return batch([
        `~~:${id} message=probe`,
        fence,
        "exact payload",
        fence
    ]);
}

async function execute(snapshot, source, cwd) {
    const output = [];

    let resolve;

    const done = new Promise(accept => { resolve = accept; });

    const result = snapshot.service.run({
        input: source, cwd,
        onOutput(value) {
            output.push(String(value ?? ""));
        },
        onExit: resolve
    });

    assert.equal(result.ok, true, result.error);

    const exit = await done;

    return { exit, output: output.join("") };
}

test("Authorized registry excludes untrusted tools while preserving built-in Agent capabilities", async t => {
    const f = fixture(t);
    const snapshot = await f.registry.build();

    assert.deepEqual(snapshot.toolIds, []);
    assert.deepEqual(snapshot.bindings, []);
    assert.equal(snapshot.service.parse(invocation()).ok, false);
    assert.equal(snapshot.service.parse(batch(["~~:echo builtin"])).ok, true);
    assert.equal(f.confirmations(), 0);
    assert.equal(fs.existsSync(f.first.marker), false);
    assert.equal(fs.existsSync(f.second.marker), false);
    assert.match(snapshot.generation, /^[0-9a-f]{64}$/);

    assert.ok(Object.isFrozen(snapshot));
    assert.ok(Object.isFrozen(snapshot.toolIds));
    assert.ok(Object.isFrozen(snapshot.bindings));
});

test("An explicitly approved tool participates in parsing, diagnostics and real Agent execution", { timeout: 30000 }, async t => {
    const f = fixture(t);
    const approval = await f.trust.enable(ID);
    const snapshot = await f.registry.build();

    assert.deepEqual(snapshot.toolIds, [ID]);
    assert.deepEqual(snapshot.bindings, [approval.record]);

    assert.equal(snapshot.service.parse(invocation()).ok, true);
    assert.equal(snapshot.service.parse(invocation("unselected-tool")).ok, false);
    assert.equal(snapshot.service.diagnose(invocation()).diagnostics.length, 0);

    const invalid = batch([`~~:${ID} unknown=argument`]);

    assert.equal(snapshot.service.parse(invalid).ok, false);
    assert.ok(snapshot.service.diagnose(invalid).diagnostics.length > 0);

    assert.equal(agent.parse(invocation()).ok, false);
    assert.equal(fs.existsSync(f.first.marker), false);

    const result = await execute(snapshot, invocation(), f.cwd);

    assert.equal(result.exit.code, 0, result.output);
    assert.match(result.output, /AUTHORIZED_WORKER:probe:3:exact payload/);
    assert.equal(fs.readFileSync(f.first.marker, "utf8"), "launched");
    assert.equal(fs.existsSync(f.second.marker), false);
    assert.equal(f.confirmations(), 1);
});

test("Selected Help is retained from the approved observation rather than reread later", { timeout: 30000 }, async t => {
    const f = fixture(t);

    await f.trust.enable(ID);

    const original = await f.registry.build();
    const help = batch([`~~:help tool=${ID}`]);

    const before = await execute(original, help, f.cwd);

    assert.equal(before.exit.code, 0, before.output);
    assert.match(before.output, /Approved fixture documentation/);
    assert.doesNotMatch(before.output, /Unselected fixture documentation/);

    fs.writeFileSync(path.join(f.first.directory, "help.md"), "# MODIFIED_HELP_NOT_APPROVED");

    // An existing snapshot describes its original version. Its retained
    // documentation must not silently acquire replacement file contents.
    const retained = await execute(original, help, f.cwd);

    assert.equal(retained.exit.code, 0, retained.output);
    assert.match(retained.output, /Approved fixture documentation/);
    assert.doesNotMatch(retained.output, /MODIFIED_HELP_NOT_APPROVED/);

    const refreshed = await f.registry.build();

    assert.deepEqual(refreshed.toolIds, []);
    assert.notEqual(refreshed.generation, original.generation);
    assert.equal(f.store.get(ID).state, "changed");
    assert.equal(f.store.get(ID).fingerprint, null);
    assert.equal(fs.existsSync(f.first.marker), false);
});

test("Changing an approved implementation blocks a previously prepared worker and persistently revokes trust", { timeout: 30000 }, async t => {
    const f = fixture(t);

    await f.trust.enable(ID);

    const snapshot = await f.registry.build();

    fs.appendFileSync(f.first.entrypoint, "\n// Changed after preparation.");

    const result = await execute(snapshot, invocation(), f.cwd);

    assert.notEqual(result.exit.code, 0, result.output);
    assert.match(result.output, /not authorized for execution/i);
    assert.equal(fs.existsSync(f.first.marker), false);
    assert.equal(f.store.get(ID).state, "changed");

    fs.writeFileSync(f.first.entrypoint, f.first.implementation);

    const refreshed = await f.registry.build();

    assert.deepEqual(refreshed.toolIds, []);
    assert.equal(refreshed.service.parse(invocation()).ok, false);
    assert.equal(f.store.get(ID).state, "changed");
});

test("Manual disable and identical reapproval reject older execution revisions", { timeout: 30000 }, async t => {
    const f = fixture(t);
    const original = await f.trust.enable(ID);
    const first = await f.registry.build();
    const unchanged = await f.registry.build();

    assert.equal(first.generation, unchanged.generation);

    const disabled = f.trust.disable(ID, {
        expectedRevision: original.record.revision
    });

    const empty = await f.registry.build();

    assert.deepEqual(empty.toolIds, []);
    assert.notEqual(empty.generation, first.generation);

    const reapproved = await f.trust.enable(ID, {
        expectedRevision: disabled.revision
    });

    const current = await f.registry.build();

    assert.equal(reapproved.record.fingerprint, original.record.fingerprint);
    assert.notEqual(current.generation, first.generation);

    const stale = await execute(first, invocation(), f.cwd);

    assert.notEqual(stale.exit.code, 0);
    assert.equal(fs.existsSync(f.first.marker), false);

    const accepted = await execute(current, invocation(), f.cwd);

    assert.equal(accepted.exit.code, 0, accepted.output);
    assert.equal(fs.existsSync(f.first.marker), true);
});

test("Registry construction verifies removed approved installations even when no candidate remains", async t => {
    const f = fixture(t);

    await f.trust.enable(ID);

    const original = await f.registry.build();

    fs.renameSync(f.first.directory, path.join(f.root, "removed"));

    const refreshed = await f.registry.build();

    assert.deepEqual(refreshed.toolIds, []);
    assert.notEqual(refreshed.generation, original.generation);
    assert.equal(f.store.get(ID).state, "changed");

    assert.ok(refreshed.diagnostics.some(item =>
        item.id === ID && item.status === "unavailable"));

    assert.equal(refreshed.service.parse(batch(["~~:echo builtin"])).ok, true);
});

test("Approved documentation that cannot be represented safely is excluded without affecting another valid tool", async t => {
    const f = fixture(t);

    fs.writeFileSync(path.join(f.first.directory, "help.md"), Buffer.from([255, 254, 253]));

    await f.trust.enable(ID);
    await f.trust.enable("unselected-tool");

    const snapshot = await f.registry.build();

    assert.deepEqual(snapshot.toolIds, ["unselected-tool"]);
    assert.equal(snapshot.service.parse(invocation()).ok, false);
    assert.equal(snapshot.service.parse(invocation("unselected-tool")).ok, true);

    assert.equal(f.store.get(ID).state, "changed");
    assert.equal(f.store.get("unselected-tool").state, "enabled");

    assert.ok(snapshot.diagnostics.some(item =>
        item.id === ID && /valid UTF-8/i.test(item.message)));
});

test("Registry construction cancellation never publishes a partial selection or grants approval", async t => {
    const f = fixture(t);
    const approval = await f.trust.enable(ID);
    const controller = new AbortController();
    let checks = 0;

    await assert.rejects(f.registry.build({
        signal: controller.signal,
        checkpoint() {
            if (++checks === 5) controller.abort(new Error("Registry construction cancelled."));
        }
    }), /registry construction cancelled/i);

    assert.deepEqual(f.store.get(ID), approval.record);
    assert.equal(f.store.get("unselected-tool"), null);
    assert.equal(fs.existsSync(f.first.marker), false);

    assert.deepEqual((await f.registry.build()).toolIds, [ID]);
});

test("Fingerprint-bound Help rendering rejects bytes from a different observation", () => {
    const bytes = Buffer.from("# Expected documentation");
    const expectedEntry = {
        path: "help.md",
        type: "file",
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex")
    };

    const accepted = renderToolHelpBytes(ID, definition(), bytes, { expectedEntry });

    assert.match(accepted, /Expected documentation/);

    const changed = Buffer.from(bytes);
    changed[2] = 88;

    for (const entry of [
        expectedEntry,
        { ...expectedEntry, path: "other.md" },
        { ...expectedEntry, size: 999 },
        null
    ]) {
        assert.throws(() => renderToolHelpBytes(ID, definition(), changed, {
            expectedEntry: entry
        }), /documentation changed during bundle verification/i);
    }
});

test("Live preparation binds a real approved worker to its exact source and approval generation", { timeout: 30000 }, async t => {
    const f = fixture(t);
    const { createLiveAgentRegistry } = require("../extensions/live-agent");
    const live = createLiveAgentRegistry({ registry: f.registry });
    const owner = {};

    const unavailable = await live.prepare(owner, invocation());

    assert.equal(unavailable.ok, false);
    assert.equal(Object.hasOwn(unavailable, "preparationId"), false);
    assert.equal(fs.existsSync(f.first.marker), false);

    const approval = await f.trust.enable(ID);

    live.invalidate();

    const prepared = await live.prepare(owner, invocation());

    assert.equal(prepared.ok, true);
    assert.equal(prepared.toolBindings.length, 1);
    assert.equal(prepared.toolBindings[0].id, ID);
    assert.equal(prepared.toolBindings[0].fingerprint, approval.record.fingerprint);
    assert.equal(prepared.toolBindings[0].revision, approval.record.revision);

    const historicalModule = prepared.modules.find(module => module.dynamicTool === true);

    assert.ok(historicalModule);
    assert.deepEqual(historicalModule.dynamicBinding, prepared.toolBindings[0]);

    const retained = JSON.parse(JSON.stringify(historicalModule));

    assert.equal(retained.dynamicBinding.fingerprint, approval.record.fingerprint);
    assert.equal(retained.dynamicBinding.directory, approval.record.directory);

    historicalModule.dynamicBinding.fingerprint = "invented-historical-version";

    // Descriptive renderer metadata is not the internal authorization
    // record and cannot change the approved service.
    prepared.toolBindings[0].fingerprint = "0".repeat(64);
    prepared.toolBindings[0].revision = "invented-revision";

    const accepted = live.consume(owner, {
        preparationId: prepared.preparationId,
        source: invocation()
    });

    assert.equal(accepted.snapshot.bindings[0].fingerprint, approval.record.fingerprint);
    assert.equal(accepted.snapshot.bindings[0].revision, approval.record.revision);
    assert.equal(accepted.parsed.ok, true);

    const result = await execute(accepted.snapshot, invocation(), f.cwd);

    assert.equal(result.exit.code, 0, result.output);
    assert.match(result.output, /AUTHORIZED_WORKER:probe:3:exact payload/);
    assert.equal(fs.existsSync(f.first.marker), true);
});

test("A persistent revocation after preparation rejects the ticket before worker launch", async t => {
    const f = fixture(t);
    const { createLiveAgentRegistry } = require("../extensions/live-agent");
    const live = createLiveAgentRegistry({ registry: f.registry });
    const owner = {};

    const approved = await f.trust.enable(ID);
    const prepared = await live.prepare(owner, invocation());

    assert.equal(prepared.ok, true);

    // Simulate another CopyTerminal instance changing persistent trust.
    const other = createToolTrustStore(f.data);

    other.revoke(ID, {
        expectedRevision: approved.record.revision,
        reason: "disabled"
    });

    assert.throws(() => live.consume(owner, {
        preparationId: prepared.preparationId,
        source: invocation()
    }), { code: "AGENT_PREPARATION_STALE" });

    assert.equal(fs.existsSync(f.first.marker), false);
    assert.equal((await live.parse(invocation())).ok, false);
    assert.equal(f.store.get(ID).state, "disabled");
});

test("A content change after preparation remains blocked by the invocation verifier", { timeout: 30000 }, async t => {
    const f = fixture(t);
    const { createLiveAgentRegistry } = require("../extensions/live-agent");
    const live = createLiveAgentRegistry({ registry: f.registry });
    const owner = {};

    await f.trust.enable(ID);

    const prepared = await live.prepare(owner, invocation());

    fs.appendFileSync(f.first.entrypoint, "\n// Changed after preparation.");

    // Persistent records have not yet observed the changed bytes.
    // Consuming the prepared service does not itself execute a tool.
    const accepted = live.consume(owner, {
        preparationId: prepared.preparationId,
        source: invocation()
    });

    const result = await execute(accepted.snapshot, invocation(), f.cwd);

    assert.notEqual(result.exit.code, 0, result.output);
    assert.match(result.output, /not authorized for execution/i);
    assert.equal(fs.existsSync(f.first.marker), false);
    assert.equal(f.store.get(ID).state, "changed");

    live.invalidate();

    assert.equal((await live.parse(invocation())).ok, false);
});

test("An authorized worker loads delayed relative dependencies from its verified execution copy", { timeout: 30000 }, async t => {
    const f = fixture(t);

    const helper = path.join(f.first.directory, "helper.cjs");
    const gate = path.join(f.cwd, "continue-worker.txt");

    fs.writeFileSync(helper, 'module.exports = "APPROVED_HELPER";');

    fs.writeFileSync(f.first.entrypoint, [
        'const fs = require("node:fs");',
        'module.exports = async ({ cwd }) => {',
        `    fs.writeFileSync(${JSON.stringify(f.first.marker)}, __dirname);`,
        `    const gate = ${JSON.stringify(gate)};`,
        '    const deadline = Date.now() + 15000;',
        '    while (!fs.existsSync(gate)) {',
        '        if (Date.now() >= deadline) throw new Error("Fixture gate timed out.");',
        '        await new Promise(resolve => setTimeout(resolve, 20));',
        '    }',
        '    return { ok: true, output: require("./helper.cjs") + ":" + cwd };',
        '};'
    ].join("\n"));

    await f.trust.enable(ID);

    const snapshot = await f.registry.build();
    const pending = execute(snapshot, invocation(), f.cwd);

    let stagedDirectory;
    let result;

    try {
        const deadline = Date.now() + 15000;

        while (!fs.existsSync(f.first.marker)) {
            assert.ok(Date.now() < deadline, "Approved worker did not launch.");

            await new Promise(resolve => setTimeout(resolve, 20));
        }

        while (!(stagedDirectory = fs.readFileSync(f.first.marker, "utf8"))) {
            assert.ok(Date.now() < deadline, "Worker marker remained empty.");

            await new Promise(resolve => setTimeout(resolve, 20));
        }

        assert.notEqual(stagedDirectory, f.first.directory);

        assert.equal(fs.readFileSync(path.join(stagedDirectory, "helper.cjs"), "utf8"),
            'module.exports = "APPROVED_HELPER";');

        fs.writeFileSync(helper, 'module.exports = "MODIFIED_HELPER";');
    } finally {
        fs.writeFileSync(gate, "continue");

        result = await pending;
    }

    assert.equal(result.exit.code, 0, result.output);
    assert.match(result.output, /APPROVED_HELPER/);
    assert.doesNotMatch(result.output, /MODIFIED_HELPER/);
    assert.ok(result.output.includes(f.cwd));

    assert.equal(fs.existsSync(stagedDirectory), false);
    assert.equal(fs.readFileSync(helper, "utf8"), 'module.exports = "MODIFIED_HELPER";');

    fs.unlinkSync(f.first.marker);

    const rejected = await execute(snapshot, invocation(), f.cwd);

    assert.notEqual(rejected.exit.code, 0);
    assert.equal(fs.existsSync(f.first.marker), false);
    assert.equal(f.store.get(ID).state, "changed");
    assert.equal(f.store.get(ID).fingerprint, null);
});

test("Failed authorized workers release their execution copy after settlement", { timeout: 30000 }, async t => {
    const f = fixture(t);

    fs.writeFileSync(f.first.entrypoint, [
        'const fs = require("node:fs");',
        `fs.writeFileSync(${JSON.stringify(f.first.marker)}, __dirname);`,
        'throw new Error("EXPECTED_WORKER_FAILURE");'
    ].join("\n"));

    await f.trust.enable(ID);

    const snapshot = await f.registry.build();
    const result = await execute(snapshot, invocation(), f.cwd);

    assert.notEqual(result.exit.code, 0, result.output);
    assert.match(result.output, /EXPECTED_WORKER_FAILURE/);

    const stagedDirectory = fs.readFileSync(f.first.marker, "utf8");

    assert.notEqual(stagedDirectory, f.first.directory);
    assert.equal(fs.existsSync(stagedDirectory), false);
    assert.ok(fs.existsSync(f.first.entrypoint));
    assert.equal(f.store.get(ID).state, "enabled");
});

test("Observed staging mismatches invalidate only the exact approval revision", async t => {
    const f = fixture(t);

    const first = await f.trust.enable(ID);

    const disabled = f.trust.disable(ID, {
        expectedRevision: first.record.revision
    });

    const second = await f.trust.enable(ID, {
        expectedRevision: disabled.revision
    });

    assert.equal(f.trust.invalidateObservedApproval(first.record), false);
    assert.deepEqual(f.store.get(ID), second.record);

    assert.equal(f.trust.invalidateObservedApproval(second.record), true);

    const changed = f.store.get(ID);

    assert.equal(changed.state, "changed");
    assert.equal(changed.fingerprint, null);
    assert.notEqual(changed.revision, second.record.revision);

    assert.equal(f.trust.invalidateObservedApproval(second.record), false);
    assert.deepEqual(f.store.get(ID), changed);

    assert.deepEqual((await f.registry.build()).toolIds, []);
});

async function createWaitingWorker(t) {
    const f = fixture(t);

    fs.writeFileSync(f.first.entrypoint, [
        'const fs = require("node:fs");',
        'module.exports = async () => {',
        `    fs.writeFileSync(${JSON.stringify(f.first.marker)}, __dirname);`,
        '    await new Promise(resolve => setTimeout(resolve, 20000));',
        '    return { ok: true, output: "UNEXPECTED_COMPLETION" };',
        '};'
    ].join("\n"));

    const approval = await f.trust.enable(ID);
    const snapshot = await f.registry.build();

    async function waitForCopy() {
        const deadline = Date.now() + 12000;

        while (Date.now() < deadline) {
            if (fs.existsSync(f.first.marker)) {
                const directory = fs.readFileSync(f.first.marker, "utf8");

                if (directory) return directory;
            }

            await new Promise(resolve => setTimeout(resolve, 20));
        }

        throw new Error("Staged worker did not launch.");
    }

    return { ...f, approval, snapshot, waitForCopy };
}

test("Stopping a staged authorized worker releases the copy and preserves approval", { timeout: 45000 }, async t => {
    const f = await createWaitingWorker(t);
    const pending = execute(f.snapshot, invocation(), f.cwd);

    let directory;
    let stopped;
    let result;

    try {
        directory = await f.waitForCopy();

        assert.notEqual(directory, f.first.directory);
        assert.ok(fs.existsSync(path.join(directory, "index.cjs")));
    } finally {
        stopped = f.snapshot.service.stop();
        result = await pending;
    }

    assert.equal(stopped.ok, true);
    assert.notEqual(result.exit.code, 0, result.output);
    assert.doesNotMatch(result.output, /UNEXPECTED_COMPLETION/);
    assert.equal(fs.existsSync(directory), false);
    assert.deepEqual(f.store.get(ID), f.approval.record);

    const next = await execute(f.snapshot, batch(["~~:echo recovered"]), f.cwd);

    assert.equal(next.exit.code, 0, next.output);
});

test("A section deadline terminates a staged worker before the following section and removes its execution copy", { timeout: 45000 }, async t => {
    const f = await createWaitingWorker(t);

    const source = invocation()
        .replace("@agent-start", '@agent-start\n~~:section title="Deadline" timeout=8000 error=stop')
        .replace("@agent-end", '~~:section title="Following section"\n~~:echo UNEXPECTED_NEXT_SECTION\n@agent-end');

    const pending = execute(f.snapshot, source, f.cwd);

    let directory;
    let result;

    try {
        directory = await f.waitForCopy();

        assert.notEqual(directory, f.first.directory);
        assert.ok(fs.existsSync(directory));
    } finally {
        result = await pending;
    }

    assert.equal(result.exit.signal, "timeout", result.output);
    assert.notEqual(result.exit.code, 0);
    assert.doesNotMatch(result.output, /UNEXPECTED_COMPLETION|UNEXPECTED_NEXT_SECTION/);
    assert.equal(fs.existsSync(directory), false);
    assert.deepEqual(f.store.get(ID), f.approval.record);

    const next = await execute(f.snapshot, batch(["~~:echo recovered"]), f.cwd);

    assert.equal(next.exit.code, 0, next.output);
});