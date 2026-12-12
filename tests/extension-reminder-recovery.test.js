const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { detectPartialBatchFailure } = require("../extensions/reminder-recovery");
const { createExtensionConfig } = require("../extensions/config");
const { createReminderEngine, MAX_RECORDS } = require("../extensions/reminder-engine");
const { createReminderService } = require("../extensions/reminder-service");
const contextModel = require("../ui/reminder-context");

const ID = "recover-before-retrying";
const NATIVE_ID = "prefer-guarded-file-tools";

function record(ordinal, type, status = "done", args = {}, extra = {}) {
    return { ordinal, status, module: { type, args, ...extra } };
}

function recoveryRecords() {
    return [
        record(1, "verify-root"),
        record(2, "write", "done", { path: "PRIVATE_PROJECT_PATH" }),
        record(3, "exec", "failed", {}, { value: "PRIVATE_COMMAND" }),
        record(4, "replace", "skipped")
    ];
}

function fixture(t, { native = false } = {}) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-recovery-reminder-"));
    const base = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(base, "data"));
    const root = config.load().roots.reminders;
    const source = path.resolve(__dirname, "../bundled-extensions/reminders", ID);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(root, { recursive: true });
    fs.cpSync(source, path.join(root, ID), { recursive: true });

    if (native) {
        const nativeSource = path.resolve(__dirname, "../examples/reminders", NATIVE_ID);
        fs.cpSync(nativeSource, path.join(root, NATIVE_ID), { recursive: true });
    }

    return { config, root, source };
}

test("Recovery observes a completed dedicated edit preceding a later actual failure", () => {
    for (const type of ["write", "replace", "overwrite-lines", "patch", "delete"]) {
        const trigger = detectPartialBatchFailure([
            record(1, type), record(2, "exec", "failed")
        ]);

        assert.equal(trigger.ordinal, 1);
        assert.equal(trigger.tool, type);
        assert.equal(trigger.operation, "recover-partial-batch");
        assert.match(trigger.reason, /failed invocation 2/);
        assert.match(trigger.reason, /may remain/);
        assert.deepEqual(trigger.suggestedTools, ["verify-root", "read", "git"]);
        assert.ok(Object.isFrozen(trigger));
        assert.ok(Object.isFrozen(trigger.suggestedTools));
    }

    const trigger = detectPartialBatchFailure(recoveryRecords());

    assert.equal(trigger.ordinal, 2);
    assert.doesNotMatch(JSON.stringify(trigger), /PRIVATE_PROJECT_PATH|PRIVATE_COMMAND/);
});

test("Recovery excludes dry runs, unsuccessful edits, dynamic tools and read-only prefixes", () => {
    for (const edit of [
        record(1, "replace", "done", { dryRun: true }),
        record(1, "replace", "done", { dryRun: "true" }),
        record(1, "patch", "done", { dryRun: "unexpected" }),
        record(1, "write", "failed"),
        record(1, "write", "skipped"),
        record(1, "write", "running"),
        record(1, "write", "done", {}, { dynamicTool: true }),
        record(1, "read"),
        record(1, "git"),
        record(1, "pwsh")
    ]) {
        assert.equal(detectPartialBatchFailure([edit, record(2, "exec", "failed")]), null);
    }

    for (const dryRun of [false, "false"]) {
        assert.ok(detectPartialBatchFailure([
            record(1, "replace", "done", { dryRun }),
            record(2, "exec", "failed")
        ]));
    }
});

test("Recovery requires a subsequent failure and does not infer failures from skips", () => {
    for (const records of [
        [],
        [record(1, "exec", "failed")],
        [record(1, "exec", "failed"), record(2, "write")],
        [record(1, "write"), record(2, "exec")],
        [record(1, "write"), record(2, "exec", "skipped")],
        [record(2, "write"), record(1, "exec", "failed")],
        [record(0, "write"), record(2, "exec", "failed")]
    ]) {
        assert.equal(detectPartialBatchFailure(records), null);
    }
});

test("Shipped recovery reminder is definition-ready and preserves exact guidance", async t => {
    const f = fixture(t);
    const service = createReminderService({ config: f.config });
    const catalog = await service.list();

    assert.equal(catalog.complete, true);
    assert.equal(catalog.entries.length, 1);
    assert.equal(catalog.entries[0].id, ID);
    assert.equal(catalog.entries[0].status, "definition-ready");
    assert.equal(catalog.entries[0].definition.detector, "partial-batch-failure");

    const expected = fs.readFileSync(path.join(f.source, "reminder.md"), "utf8");
    const result = await service.get(ID);

    assert.equal(result.content, expected);
    assert.match(result.content, /Do not blindly resend/);
});

test("Recovery delivery needs no native parser and obeys persistent cooldown policy", async t => {
    const f = fixture(t);
    let nativeCalls = 0;

    const engine = createReminderEngine({
        config: f.config,
        async detect() {
            nativeCalls++;
            throw new Error("Native parsing should not be required.");
        }
    });

    const first = await engine.evaluate(recoveryRecords());

    assert.equal(first.entries.length, 1);
    assert.equal(first.entries[0].id, ID);
    assert.equal(first.entries[0].detector, "partial-batch-failure");
    assert.equal(first.entries[0].trigger.ordinal, 2);
    assert.equal(first.diagnostics.length, 0);
    assert.equal(nativeCalls, 0);

    const second = await engine.evaluate(recoveryRecords());
    assert.deepEqual(second.entries, []);

    const third = await engine.evaluate([record(1, "echo")]);
    assert.deepEqual(third.entries, []);

    const fourth = await engine.evaluate(recoveryRecords());
    assert.equal(fourth.entries.length, 1);

    f.config.reminderPolicy.setReminderEnabled(ID, false);

    for (let i = 0; i < 4; i++) {
        const disabled = await engine.evaluate(recoveryRecords());
        assert.deepEqual(disabled.entries, []);
    }

    assert.equal(nativeCalls, 0);
});

test("Native and recovery reminders have independent observations and shared priority ordering", async t => {
    const f = fixture(t, { native: true });
    let nativeCalls = 0;

    const engine = createReminderEngine({
        config: f.config,
        async detect(module) {
            nativeCalls++;
            return {
                detector: "native-file-tool",
                tool: module.type,
                operation: "write-text",
                suggestedTools: ["write", "replace"],
                reason: "A simple literal native file write."
            };
        }
    });

    const report = await engine.evaluate([
        record(1, "write"),
        record(2, "bash", "done", {}, { value: "echo 'private' > source.md" }),
        record(3, "exec", "failed")
    ]);

    assert.equal(nativeCalls, 1);
    assert.deepEqual(report.entries.map(entry => entry.id), [ID, NATIVE_ID]);

    assert.equal(report.entries[0].trigger.tool, "write");
    assert.equal(report.entries[0].trigger.ordinal, 1);
    assert.equal(report.entries[0].trigger.operation, "recover-partial-batch");

    assert.equal(report.entries[1].trigger.tool, "bash");
    assert.equal(report.entries[1].trigger.ordinal, 2);
    assert.equal(report.entries[1].trigger.operation, "write-text");

    const retained = contextModel.snapshot(report);
    assert.deepEqual(retained, report);

    const copy = contextModel.composeCopy("Original transcript.", retained);
    assert.ok(copy.startsWith("Original transcript."));
    assert.ok(copy.includes(ID));
    assert.ok(copy.includes(NATIVE_ID));

    const selected = contextModel.select(retained, [ID]);
    assert.deepEqual(selected.entries.map(entry => entry.id), [NATIVE_ID]);
    assert.equal(retained.entries.length, 2);

    for (const entry of [
        { ...report.entries[0], detector: "native-file-tool" },
        { ...report.entries[1], detector: "partial-batch-failure" },
        { ...report.entries[0], trigger: { ...report.entries[0].trigger, suggestedTools: ["exec"] } },
        { ...report.entries[1], trigger: { ...report.entries[1].trigger, suggestedTools: ["git"] } }
    ]) {
        assert.throws(() => contextModel.snapshot({
            entries: [entry], diagnostics: [], limited: false
        }));
    }
});

test("Recovery evaluation respects the existing invocation-record budget", async t => {
    const f = fixture(t);
    const engine = createReminderEngine({ config: f.config });

    const records = [record(1, "write")];

    for (let ordinal = 2; ordinal <= MAX_RECORDS; ordinal++) {
        records.push(record(ordinal, "echo"));
    }

    records.push(record(MAX_RECORDS + 1, "exec", "failed"));

    const result = await engine.evaluate(records);

    assert.deepEqual(result.entries, []);
    assert.equal(result.limited, true);
});