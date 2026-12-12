const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const agent = require("../agent");
const { createExtensionConfig } = require("../extensions/config");
const { createDefaultProvisioner } = require("../extensions/default-provisioning");
const contextModel = require("../ui/reminder-context");

const RECOVERY = "recover-before-retrying";
const FENCE = "`".repeat(3);

function batch(...lines) {
    return ["@agent-" + "start", ...lines, "@agent-" + "end"].join("\n");
}

function write(filename, content) {
    return [`~~:write path="${filename}" overwrite=false`, FENCE, content, FENCE].join("\n");
}

async function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-default-delivery-"));
    const root = fs.realpathSync.native(temporary);
    const cwd = path.join(root, "project");
    const sharedDataDirectory = path.join(root, "data");
    const config = createExtensionConfig(sharedDataDirectory);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(cwd);

    const report = await createDefaultProvisioner({ sharedDataDirectory, config }).provision();

    assert.equal(report.entries.length, 4);
    assert.ok(report.entries.every(entry => entry.status === "installed"));

    const guidance = fs.readFileSync(path.join(config.load().roots.reminders, RECOVERY, "reminder.md"), "utf8");

    return { cwd, config, guidance };
}

function execute(f, input) {
    return new Promise((resolve, reject) => {
        let output = "";

        const started = agent.run({
            cwd: f.cwd, extensionConfig: f.config, input,
            onOutput(value, metadata) {
                if (!metadata?.event && metadata?.stream !== "diagnostic") {
                    output += String(value ?? "");
                }
            },
            onExit(exit) { resolve({ exit, output }); }
        });

        if (!started.ok) reject(new Error(started.error));
    });
}

function failedBatch(filename) {
    return batch(
        "~~:section error=stop",
        write(filename, "Original retained content."),
        write(filename, "This must not overwrite the original."),
        write("must-be-skipped.md", "This operation must not execute.")
    );
}

test("An automatically provisioned recovery reminder observes a real partial Agent failure", {
    timeout: 30000
}, async t => {
    const f = await fixture(t);
    const result = await execute(f, failedBatch("retained.md"));

    assert.equal(result.exit.code, 1, result.output);
    assert.equal(result.exit.signal, null);
    assert.equal(fs.readFileSync(path.join(f.cwd, "retained.md"), "utf8"), "Original retained content.");
    assert.equal(fs.existsSync(path.join(f.cwd, "must-be-skipped.md")), false);

    assert.match(result.output, /Tool execution failures \(thrown\/structured\): 1/);
    assert.match(result.output, /Tool calls skipped: 1/);
    assert.match(result.output, /========== END RUN ==========/);

    const report = result.exit.reminderReport;
    assert.ok(report, "Actual Agent execution omitted recovery reminder metadata.");
    assert.deepEqual(report.entries.map(entry => entry.id), [RECOVERY]);

    const entry = report.entries[0];

    assert.equal(entry.detector, "partial-batch-failure");
    assert.equal(entry.trigger.ordinal, 1);
    assert.equal(entry.trigger.tool, "write");
    assert.equal(entry.trigger.operation, "recover-partial-batch");
    assert.match(entry.trigger.reason, /failed invocation 2/);
    assert.equal(entry.content, f.guidance);

    assert.ok(!result.output.includes(f.guidance));
    assert.doesNotMatch(result.output, /CONTEXTUAL REMINDERS/);

    const copied = contextModel.composeCopy(result.output, report);
    assert.ok(copied.startsWith(result.output + contextModel.BEGIN));
    assert.ok(copied.endsWith(contextModel.END));
    assert.ok(copied.includes(RECOVERY));

    const excluded = contextModel.select(report, [RECOVERY]);
    assert.equal(contextModel.composeCopy(result.output, excluded), result.output);

    const immediate = await execute(f, failedBatch("second-retained.md"));
    assert.equal(immediate.exit.code, 1, immediate.output);
    assert.equal(Object.hasOwn(immediate.exit, "reminderReport"), false);

    const ordinary = await execute(f, batch("~~:echo ordinary-execution"));
    assert.equal(ordinary.exit.code, 0, ordinary.output);
    assert.equal(Object.hasOwn(ordinary.exit, "reminderReport"), false);

    const eligible = await execute(f, failedBatch("third-retained.md"));
    assert.equal(eligible.exit.code, 1, eligible.output);
    assert.deepEqual(eligible.exit.reminderReport?.entries.map(entry => entry.id), [RECOVERY]);
});

test("Actual successful and dry-run edit invocations do not produce recovery guidance without a qualifying failure", {
    timeout: 30000
}, async t => {
    const f = await fixture(t);

    const filename = "preview.md";
    const original = "Before preview.";
    const location = path.join(f.cwd, filename);
    const hash = createHash("sha256").update(original).digest("hex");

    fs.writeFileSync(location, original, "utf8");

    const preview = [
        `~~:replace path="${filename}" count=0 expected=1 expectedHash="${hash}" dryRun=true`,
        FENCE, original, FENCE, FENCE, "After preview.", FENCE
    ].join("\n");

    const result = await execute(f, batch(
        "~~:section error=stop",
        preview,
        "~~:read path=\"missing.md\""
    ));

    assert.equal(result.exit.code, 1, result.output);
    assert.match(result.output, /Dry run: 1 proposed replacements/);
    assert.match(result.output, /Tool execution failures \(thrown\/structured\): 1/);
    assert.equal(fs.readFileSync(location, "utf8"), original);
    assert.equal(Object.hasOwn(result.exit, "reminderReport"), false);

    const successful = await execute(f, batch(write("successful.md", "Completed.")));

    assert.equal(successful.exit.code, 0, successful.output);
    assert.equal(Object.hasOwn(successful.exit, "reminderReport"), false);
    assert.equal(fs.readFileSync(path.join(f.cwd, "successful.md"), "utf8"), "Completed.");

    const readonlyFailure = await execute(f, batch(
        "~~:read path=\"successful.md\"",
        "~~:read path=\"another-missing.md\""
    ));

    assert.equal(readonlyFailure.exit.code, 1, readonlyFailure.output);
    assert.equal(Object.hasOwn(readonlyFailure.exit, "reminderReport"), false);
});