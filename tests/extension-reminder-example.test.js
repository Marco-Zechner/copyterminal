const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const agent = require("../agent");
const { createExtensionConfig } = require("../extensions/config");
const { createReminderService } = require("../extensions/reminder-service");
const contextModel = require("../ui/reminder-context");

const ID = "prefer-guarded-file-tools";
const EXAMPLE = path.join(__dirname, "..", "examples", "reminders", ID);
const NATIVE_TOOL = process.platform === "win32" ? "pwsh" : "bash";
const FENCE = "`".repeat(3);

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-reminder-example-"));
    const root = fs.realpathSync.native(temporary);
    const cwd = path.join(root, "project");
    const config = createExtensionConfig(path.join(root, "data"));
    const storage = config.load().roots.reminders;
    const directory = path.join(storage, ID);

    fs.mkdirSync(cwd);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function install() {
        assert.equal(fs.existsSync(directory), false);
        fs.mkdirSync(storage, { recursive: true });
        fs.cpSync(EXAMPLE, directory, { recursive: true, force: false, errorOnExist: true });
    }

    return { root, cwd, config, storage, directory, install, policy: config.reminderPolicy };
}

function batch(...lines) {
    return ["@agent-" + "start", ...lines, "@agent-" + "end"].join("\n");
}

function invocation() {
    const source = NATIVE_TOOL === "pwsh"
        ? "Set-Content -LiteralPath 'reminder-probe.md' -Value 'Reminder acceptance example.'"
        : "echo 'Reminder acceptance example.' > reminder-probe.md";

    return [`~~:${NATIVE_TOOL}`, FENCE, source, FENCE].join("\n");
}

function execute(f, ...lines) {
    return new Promise((resolve, reject) => {
        let output = "";

        const started = agent.run({
            input: batch(...lines), cwd: f.cwd, extensionConfig: f.config,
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

test("The distributed reminder contains only portable declarative metadata and bounded advisory guidance", async t => {
    const f = fixture(t);

    assert.deepEqual(fs.readdirSync(EXAMPLE).sort(), ["extension.json", "reminder.md"]);

    const manifest = JSON.parse(fs.readFileSync(path.join(EXAMPLE, "extension.json"), "utf8"));

    assert.deepEqual(manifest, {
        version: 1, kind: "reminders", id: ID,
        definition: { detector: "native-file-tool", priority: 50, cooldownRuns: 3 }
    });

    f.install();

    const service = createReminderService({ config: f.config });
    const catalog = await service.list();

    assert.equal(catalog.complete, true);
    assert.equal(catalog.entries.length, 1);
    assert.equal(catalog.entries[0].id, ID);
    assert.equal(catalog.entries[0].status, "definition-ready");

    const original = fs.readFileSync(path.join(EXAMPLE, "reminder.md"));
    const document = await service.get(ID);

    assert.equal(document.content, original.toString("utf8"));
    assert.equal(document.bytes, original.length);
    assert.equal(document.sha256, createHash("sha256").update(original).digest("hex"));
    assert.ok(document.bytes <= 8192);

    for (const phrase of [
        "write", "replace", "overwrite-lines", "patch",
        "complex transformations", "heuristic", "advisory context"
    ]) {
        assert.ok(document.content.includes(phrase), `Missing guidance: ${phrase}`);
    }

    assert.equal(fs.existsSync(path.join(f.root, "data", "reminder-policy.json")), false);
});

test("Actual native runs discover the shipped reminder live, enforce cooldown and refresh future guidance", {
    timeout: 60000
}, async t => {
    const f = fixture(t);
    const target = path.join(f.cwd, "reminder-probe.md");
    const original = fs.readFileSync(path.join(EXAMPLE, "reminder.md"), "utf8");

    assert.equal(fs.existsSync(target), false);

    const before = await execute(f, invocation());

    assert.equal(before.exit.code, 0, before.output);
    assert.equal(Object.hasOwn(before.exit, "reminderReport"), false);
    assert.equal(fs.readFileSync(target, "utf8").trim(), "Reminder acceptance example.");

    // Install after an actual accepted run. No application or registry
    // restart is necessary to observe the new reminder.
    f.install();

    const first = await execute(f, invocation());

    assert.equal(first.exit.code, 0, first.output);
    assert.equal(first.exit.reminderReport?.entries.length, 1);
    assert.equal(first.exit.reminderReport.entries[0].id, ID);
    assert.equal(first.exit.reminderReport.entries[0].content, original);
    assert.equal(first.exit.reminderReport.entries[0].trigger.tool, NATIVE_TOOL);
    assert.equal(first.exit.reminderReport.entries[0].trigger.ordinal, 1);
    assert.equal(first.exit.reminderReport.entries[0].trigger.operation, "write-text");
    assert.doesNotMatch(first.output, /CONTEXTUAL REMINDERS/);

    const retained = contextModel.snapshot(first.exit.reminderReport);
    const firstCopy = contextModel.composeCopy(first.output, retained);

    assert.ok(firstCopy.startsWith(first.output + contextModel.BEGIN));
    assert.equal(contextModel.composeCopy(first.output, contextModel.select(retained, [ID])), first.output);

    const repeated = await execute(f, invocation());

    assert.equal(repeated.exit.code, 0, repeated.output);
    assert.equal(Object.hasOwn(repeated.exit, "reminderReport"), false);

    for (let i = 0; i < 2; i++) {
        const ordinary = await execute(f, "~~:echo cooldown-progress");

        assert.equal(ordinary.exit.code, 0, ordinary.output);
        assert.equal(Object.hasOwn(ordinary.exit, "reminderReport"), false);
    }

    const updated = "# Updated test guidance\nPrefer guarded literal replacements.";
    fs.writeFileSync(path.join(f.directory, "reminder.md"), updated);

    const refreshed = await execute(f, invocation());

    assert.equal(refreshed.exit.code, 0, refreshed.output);
    assert.equal(refreshed.exit.reminderReport?.entries.length, 1);
    assert.equal(refreshed.exit.reminderReport.entries[0].content, updated);
    assert.notEqual(refreshed.exit.reminderReport.entries[0].sha256, retained.entries[0].sha256);
    assert.equal(retained.entries[0].content, original);
    assert.equal(contextModel.composeCopy(first.output, retained), firstCopy);

    f.policy.setReminderEnabled(ID, false);

    const disabled = await execute(f, invocation());

    assert.equal(disabled.exit.code, 0, disabled.output);
    assert.equal(Object.hasOwn(disabled.exit, "reminderReport"), false);
    assert.deepEqual(f.policy.load().disabledIds, [ID]);

    f.policy.setReminderEnabled(ID, true);

    // Remove only the test-owned installation. The shipped example
    // remains intact and no user configuration is involved.
    fs.rmSync(f.directory, { recursive: true });

    const service = createReminderService({ config: f.config });
    const missing = await service.list();

    assert.equal(missing.complete, true);
    assert.deepEqual(missing.entries, []);
    assert.equal(fs.readFileSync(path.join(EXAMPLE, "reminder.md"), "utf8"), original);
});