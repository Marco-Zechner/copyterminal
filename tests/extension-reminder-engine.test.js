const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { createReminderService } = require("../extensions/reminder-service");
const { detectNativeFileTool } = require("../extensions/reminder-native-file-tool");

const {
    createReminderEngine,
    MAX_NATIVE_CANDIDATES,
    MAX_GUIDANCE_READS,
    MAX_DELIVERED_REMINDERS,
    MAX_SERIALIZED_ENTRY_BYTES
} = require("../extensions/reminder-engine");

const SOURCE = "echo 'PRIVATE_SCRIPT_CONTENT' > src/private-source.js";

function record(ordinal = 1, value = SOURCE, status = "done", type = "bash") {
    return { ordinal, status, module: { type, value } };
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-reminder-engine-"));
    const root = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(root, "data"));
    const reminders = config.load().roots.reminders;
    const service = createReminderService({ config });

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function bundle(id, {
        priority = 50, cooldownRuns = 3, content = `Guidance for ${id}.`,
        relativePath = id
    } = {}) {
        const directory = path.join(reminders, relativePath);

        fs.mkdirSync(directory, { recursive: true });

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "reminders", id,
            definition: { detector: "native-file-tool", priority, cooldownRuns }
        }));

        fs.writeFileSync(path.join(directory, "reminder.md"), content);

        return directory;
    }

    return {
        config, service, reminders, bundle,
        engine: createReminderEngine({ config })
    };
}

function unusedService() {
    return {
        async list() { throw new Error("Discovery must not be called."); },
        async get() { throw new Error("Guidance must not be read."); }
    };
}

test("Unexecuted, interrupted, unrelated and dynamic invocations do not trigger discovery", async () => {
    let calls = 0;

    const engine = createReminderEngine({
        service: {
            async list() { calls++; throw new Error("Unexpected discovery."); },
            async get() { throw new Error("Unexpected retrieval."); }
        },
        async detect() { calls++; throw new Error("Unexpected detection."); }
    });

    const result = await engine.evaluate([
        record(1, SOURCE, "pending"),
        record(2, SOURCE, "skipped"),
        record(3, SOURCE, "interrupted"),
        record(4, SOURCE, "done", "write"),
        record(5, SOURCE, "done", "exec"),
        { ...record(6), module: { type: "bash", value: SOURCE, dynamicTool: true } }
    ]);

    assert.deepEqual(result, { entries: [], diagnostics: [], limited: false });
    assert.equal(calls, 0);
});

test("Real installed guidance is matched by priority and identity using a shared trigger", async t => {
    const f = fixture(t);

    f.bundle("z-low", { priority: 10 });
    f.bundle("b-high", { priority: 90 });
    f.bundle("a-high", { priority: 90, cooldownRuns: 7 });

    let detections = 0;
    const engine = createReminderEngine({
        config: f.config,
        async detect(module, context) {
            detections++;
            return detectNativeFileTool(module, context);
        }
    });

    const result = await engine.evaluate([
        record(1, "npm run build"),
        record(2, SOURCE, "failed"),
        record(3, SOURCE)
    ]);

    assert.deepEqual(result.entries.map(entry => entry.id), ["a-high", "b-high", "z-low"]);
    assert.equal(result.entries[0].cooldownRuns, 7);
    assert.equal(result.entries[0].content, "Guidance for a-high.");
    assert.equal(result.entries[0].trigger.ordinal, 2);
    assert.equal(result.entries[0].trigger.tool, "bash");
    assert.equal(result.entries[0].trigger.operation, "write-text");
    assert.equal(result.entries[0].trigger, result.entries[1].trigger);
    assert.equal(detections, 2);

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.limited, false);
    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.entries));
    assert.ok(Object.isFrozen(result.entries[0]));
    assert.ok(Object.isFrozen(result.entries[0].trigger.suggestedTools));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SCRIPT_CONTENT|private-source/);
});

test("Reminder delivery is capped without unnecessarily loading lower-priority guidance", async t => {
    const f = fixture(t);

    for (let i = 0; i < MAX_DELIVERED_REMINDERS + 3; i++) {
        f.bundle(`reminder-${i}`, { priority: i });
    }

    const reads = [];

    const engine = createReminderEngine({
        service: {
            list: f.service.list,
            async get(id, context) {
                reads.push(id);
                return f.service.get(id, context);
            }
        }
    });

    const result = await engine.evaluate([record()]);

    assert.equal(result.entries.length, MAX_DELIVERED_REMINDERS);
    assert.equal(reads.length, MAX_DELIVERED_REMINDERS);
    assert.deepEqual(result.entries.map(entry => entry.id), [
        "reminder-5", "reminder-4", "reminder-3"
    ]);
    assert.equal(result.limited, true);
});

test("Serialized context budgets include JSON escaping and do not truncate guidance", async t => {
    const f = fixture(t);

    f.bundle("oversized-serialized", { priority: 100, content: "\u0001".repeat(4000) });
    f.bundle("first", { priority: 90, content: "a".repeat(8000) });
    f.bundle("second", { priority: 80, content: "b".repeat(8000) });
    f.bundle("compact", { priority: 70, content: "Use guarded file tools." });

    const result = await f.engine.evaluate([record()]);

    assert.deepEqual(result.entries.map(entry => entry.id), ["first", "compact"]);
    assert.equal(result.entries[0].content, "a".repeat(8000));
    assert.equal(result.entries[1].content, "Use guarded file tools.");
    assert.ok(Buffer.byteLength(JSON.stringify(result.entries), "utf8") <= MAX_SERIALIZED_ENTRY_BYTES);
    assert.equal(result.limited, true);

    assert.deepEqual(result.diagnostics, [
        { code: "GUIDANCE_BUDGET", id: "oversized-serialized" },
        { code: "GUIDANCE_BUDGET", id: "second" }
    ]);
});

test("Native candidate evaluation is bounded even when later invocations would match", async t => {
    const f = fixture(t);
    f.bundle("example");

    let calls = 0;

    const engine = createReminderEngine({
        config: f.config,
        async detect(module, context) {
            calls++;
            return detectNativeFileTool(module, context);
        }
    });

    const records = Array.from({ length: MAX_NATIVE_CANDIDATES },
        (_, i) => record(i + 1, "npm run build"));

    records.push(record(records.length + 1));

    const result = await engine.evaluate(records);

    assert.equal(calls, MAX_NATIVE_CANDIDATES);
    assert.deepEqual(result.entries, []);
    assert.equal(result.limited, true);
});

test("Missing, incomplete and failing discovery do not start native detectors", async t => {
    const f = fixture(t);

    let calls = 0;
    const detect = async () => { calls++; throw new Error("Unexpected detector call."); };

    const missing = await createReminderEngine({ config: f.config, detect }).evaluate([record()]);
    assert.deepEqual(missing, { entries: [], diagnostics: [], limited: false });

    f.bundle("example");
    fs.writeFileSync(path.join(f.reminders, "extension.json"), "{}");

    const incomplete = await createReminderEngine({ config: f.config, detect }).evaluate([record()]);

    assert.deepEqual(incomplete.entries, []);
    assert.deepEqual(incomplete.diagnostics, [{ code: "DISCOVERY_INCOMPLETE", id: null }]);

    const failed = await createReminderEngine({
        service: {
            async list() { throw new Error("PRIVATE_DISCOVERY_FAILURE"); },
            async get() { throw new Error("Unexpected retrieval."); }
        },
        detect
    }).evaluate([record()]);

    assert.deepEqual(failed.entries, []);
    assert.deepEqual(failed.diagnostics, [{ code: "DISCOVERY_FAILED", id: null }]);
    assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_DISCOVERY_FAILURE/);
    assert.equal(calls, 0);
});

test("Malformed or changed guidance is isolated, with a bounded number of retrieval attempts", async t => {
    const f = fixture(t);

    f.bundle("invalid-text", { priority: 100, content: Buffer.from([255, 254]) });
    f.bundle("changed", { priority: 90 });
    f.bundle("valid", { priority: 80 });

    const engine = createReminderEngine({
        service: {
            list: f.service.list,
            async get(id, context) {
                const document = await f.service.get(id, context);

                if (id === "changed") {
                    return { ...document, definition: { ...document.definition, priority: 1 } };
                }

                return document;
            }
        }
    });

    const result = await engine.evaluate([record()]);

    assert.deepEqual(result.entries.map(entry => entry.id), ["valid"]);
    assert.deepEqual(result.diagnostics, [
        { code: "GUIDANCE_UNAVAILABLE", id: "invalid-text" },
        { code: "GUIDANCE_CHANGED", id: "changed" }
    ]);

    let reads = 0;

    for (let i = 0; i < MAX_GUIDANCE_READS + 2; i++) {
        f.bundle(`unavailable-${i}`, { priority: 100 });
    }

    const failing = createReminderEngine({
        service: {
            list: f.service.list,
            async get() { reads++; throw new Error("PRIVATE_GUIDANCE_ERROR"); }
        }
    });

    const exhausted = await failing.evaluate([record()]);

    assert.equal(reads, MAX_GUIDANCE_READS);
    assert.deepEqual(exhausted.entries, []);
    assert.equal(exhausted.limited, true);
    assert.doesNotMatch(JSON.stringify(exhausted), /PRIVATE_GUIDANCE_ERROR/);
});

test("Detector failures and malformed observations do not prevent later valid candidates from matching", async t => {
    const f = fixture(t);
    f.bundle("example");

    let calls = 0;

    const engine = createReminderEngine({
        config: f.config,
        async detect(module, context) {
            calls++;

            if (calls === 1) throw new Error("PRIVATE_NATIVE_FAILURE");
            if (calls === 2) return { detector: "native-file-tool", tool: "invalid" };

            return detectNativeFileTool(module, context);
        }
    });

    const result = await engine.evaluate([
        record(1), record(2), record(3)
    ]);

    assert.equal(calls, 3);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].trigger.ordinal, 3);
    assert.deepEqual(result.diagnostics, [{ code: "DETECTOR_FAILED", id: null }]);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_NATIVE_FAILURE/);
});

test("Cancellation and cooperative deadlines discard partial reminder results", async t => {
    const cancelled = new AbortController();
    cancelled.abort(new Error("PRIVATE_CANCELLATION"));

    const engine = createReminderEngine({ service: unusedService() });
    const early = await engine.evaluate([record()], { signal: cancelled.signal });

    assert.deepEqual(early.entries, []);
    assert.deepEqual(early.diagnostics, [{ code: "EVALUATION_CANCELLED", id: null }]);
    assert.doesNotMatch(JSON.stringify(early), /PRIVATE_CANCELLATION/);

    const deadlineEngine = createReminderEngine({
        timeoutMs: 20,
        service: {
            async list(context) {
                // Keep the event loop alive and respect the same
                // cancellation contract as production discovery.
                await new Promise(resolve => setTimeout(resolve, 50));
                context.checkpoint();
                throw new Error("Unreachable.");
            },
            async get() { throw new Error("Unexpected retrieval."); }
        }
    });

    const expired = await deadlineEngine.evaluate([record()]);

    assert.deepEqual(expired.entries, []);
    assert.deepEqual(expired.diagnostics, [{ code: "EVALUATION_DEADLINE", id: null }]);
    assert.equal(expired.limited, true);

    const f = fixture(t);
    f.bundle("first", { priority: 90 });
    f.bundle("second", { priority: 80 });

    const during = new AbortController();
    let reads = 0;

    const partialEngine = createReminderEngine({
        service: {
            list: f.service.list,
            async get(id, context) {
                reads++;

                if (reads === 2) during.abort(new Error("PRIVATE_PARTIAL_CANCELLATION"));

                return f.service.get(id, context);
            }
        }
    });

    const partial = await partialEngine.evaluate([record()], { signal: during.signal });

    assert.equal(reads, 2);
    assert.deepEqual(partial.entries, []);
    assert.deepEqual(partial.diagnostics, [{ code: "EVALUATION_CANCELLED", id: null }]);
    assert.doesNotMatch(JSON.stringify(partial), /PRIVATE_PARTIAL_CANCELLATION/);
});