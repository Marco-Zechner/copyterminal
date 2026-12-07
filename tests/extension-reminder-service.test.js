const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const { createExtensionConfig } = require("../extensions/config");
const {
    validateReminderDefinition, DEFAULT_PRIORITY, DEFAULT_COOLDOWN_RUNS
} = require("../extensions/reminder-definition");

const {
    createReminderService, MAX_REMINDER_BYTES
} = require("../extensions/reminder-service");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-reminders-"));
    const root = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(path.join(root, "data"));
    const reminders = config.load().roots.reminders;
    const service = createReminderService({ config });
    const marker = path.join(root, "implementation-executed.txt");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function bundle(id, {
        definition = { detector: "native-file-tool" },
        content = `Guidance for ${id}.`,
        relativePath = id
    } = {}) {
        const directory = path.join(reminders, relativePath);
        fs.mkdirSync(directory, { recursive: true });

        fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
            version: 1, kind: "reminders", id, definition
        }));

        fs.writeFileSync(path.join(directory, "reminder.md"), content);

        // Files beside the manifest must never become executable
        // reminder detectors merely because they exist in the bundle.
        fs.writeFileSync(path.join(directory, "index.cjs"), [
            'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "executed");',
            'throw new Error("REMINDER_IMPLEMENTATION_MUST_NOT_EXECUTE");'
        ].join("\n"));

        return directory;
    }

    return { root, config, reminders, service, marker, bundle };
}

test("Reminder definitions normalize only supported declarative fields and bounded integer values", () => {
    const defaults = validateReminderDefinition({ detector: "native-file-tool" });

    assert.deepEqual(defaults, {
        detector: "native-file-tool",
        priority: DEFAULT_PRIORITY,
        cooldownRuns: DEFAULT_COOLDOWN_RUNS
    });

    assert.ok(Object.isFrozen(defaults));

    assert.deepEqual(validateReminderDefinition({
        detector: "native-file-tool", priority: 0, cooldownRuns: 100
    }), {
        detector: "native-file-tool", priority: 0, cooldownRuns: 100
    });

    for (const definition of [
        null,
        [],
        {},
        { detector: "unknown-detector" },
        { detector: ["native-file-tool"] },
        { detector: "native-file-tool", entrypoint: "index.cjs" },
        { detector: "native-file-tool", command: "echo unexpected" },
        { detector: "native-file-tool", pattern: ".*" },
        { detector: "native-file-tool", priority: -1 },
        { detector: "native-file-tool", priority: 101 },
        { detector: "native-file-tool", priority: 1.5 },
        { detector: "native-file-tool", priority: "50" },
        { detector: "native-file-tool", cooldownRuns: null },
        { detector: "native-file-tool", cooldownRuns: -1 },
        { detector: "native-file-tool", cooldownRuns: 101 }
    ]) {
        assert.throws(() => validateReminderDefinition(definition), {
            code: "INVALID_REMINDER_DEFINITION"
        });
    }
});

test("Missing reminder storage is a complete empty observation and is not created by discovery", async t => {
    const f = fixture(t);

    const result = await f.service.list();

    assert.equal(result.status, "missing");
    assert.equal(result.complete, true);
    assert.deepEqual(result.entries, []);
    assert.equal(fs.existsSync(f.reminders), false);

    await assert.rejects(f.service.get("missing"), /no unique metadata-ready reminder/i);

    assert.equal(fs.existsSync(f.reminders), false);
});

test("Reminder discovery validates definitions without loading guidance or executable implementations", async t => {
    const f = fixture(t);

    f.bundle("valid", {
        relativePath: "group/valid",
        content: "PRIVATE_REMINDER_GUIDANCE"
    });

    f.bundle("invalid-definition", {
        definition: { detector: "native-file-tool", entrypoint: "index.cjs" }
    });

    f.bundle("invalid-content", {
        content: Buffer.from([255, 254])
    });

    const result = await f.service.list();

    assert.equal(result.complete, true);
    assert.equal(result.entries.length, 3);

    const valid = result.entries.find(entry => entry.id === "valid");

    assert.equal(valid.status, "definition-ready");
    assert.equal(valid.relativePath, "group/valid");
    assert.equal(valid.definition.detector, "native-file-tool");
    assert.ok(Object.isFrozen(valid));
    assert.ok(Object.isFrozen(valid.definition));

    const invalid = result.entries.find(entry => entry.id === "invalid-definition");

    assert.equal(invalid.status, "invalid-definition");
    assert.equal(invalid.definition, null);
    assert.equal(invalid.diagnostics[0].code, "INVALID_REMINDER_DEFINITION");

    // Definition validation must not be confused with verified
    // retrieval of the Markdown guidance document.
    assert.equal(result.entries.find(entry => entry.id === "invalid-content").status, "definition-ready");

    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_REMINDER_GUIDANCE/);
    assert.equal(fs.existsSync(f.marker), false);

    await assert.rejects(f.service.get("invalid-definition"), /unknown reminder definition field/i);
    await assert.rejects(f.service.get("invalid-content"), /valid UTF-8/i);

    assert.equal(fs.existsSync(f.marker), false);
});

test("Reminder retrieval preserves exact text and hashes while refreshing installed guidance", async t => {
    const f = fixture(t);
    const content = "\uFEFF# Guidance\r\nGrüße 世界\r";

    const directory = f.bundle("example", {
        content,
        definition: { detector: "native-file-tool", priority: 80, cooldownRuns: 0 }
    });

    const original = await f.service.get("example");

    assert.equal(original.id, "example");
    assert.equal(original.filename, "reminder.md");
    assert.equal(original.directory, directory);
    assert.equal(original.content, content);
    assert.equal(original.bytes, Buffer.byteLength(content));
    assert.equal(original.sha256, createHash("sha256").update(content).digest("hex"));
    assert.deepEqual(original.definition, {
        detector: "native-file-tool", priority: 80, cooldownRuns: 0
    });

    assert.ok(Object.isFrozen(original));
    assert.ok(Object.isFrozen(original.definition));

    fs.writeFileSync(path.join(directory, "reminder.md"), "Updated guidance.");

    const updated = await f.service.get("example");

    assert.equal(updated.content, "Updated guidance.");
    assert.notEqual(updated.sha256, original.sha256);
    assert.equal(original.content, content);
    assert.equal(fs.existsSync(f.marker), false);
});

test("Reminder documents enforce their byte, encoding and nonempty-content requirements", async t => {
    const f = fixture(t);
    const directory = f.bundle("example");
    const filename = path.join(directory, "reminder.md");

    fs.writeFileSync(filename, Buffer.alloc(MAX_REMINDER_BYTES, 97));

    const exact = await f.service.get("example");
    assert.equal(exact.bytes, MAX_REMINDER_BYTES);

    for (const content of [
        Buffer.alloc(MAX_REMINDER_BYTES + 1, 97),
        Buffer.from([255, 254]),
        " \r\n ",
        "Invalid\0content",
        ""
    ]) {
        fs.writeFileSync(filename, content);

        await assert.rejects(f.service.get("example"));
    }

    for (const id of ["../example", "/example", "UPPERCASE", "", null]) {
        await assert.rejects(f.service.get(id), /portable lowercase reminder ID/i);
    }

    assert.equal(fs.existsSync(f.marker), false);
});

test("Conflicting, malformed and incomplete reminder catalogs cannot publish retrievable guidance", async t => {
    const f = fixture(t);

    f.bundle("duplicate", { relativePath: "first" });
    f.bundle("duplicate", { relativePath: "second" });

    const broken = f.bundle("broken");
    fs.writeFileSync(path.join(broken, "extension.json"), "{ malformed");

    const listed = await f.service.list();

    assert.equal(listed.entries.length, 3);
    assert.equal(listed.entries.filter(entry => entry.status === "conflict").length, 2);
    assert.equal(listed.entries.filter(entry => entry.status === "invalid").length, 1);

    await assert.rejects(f.service.get("duplicate"), /no unique metadata-ready reminder/i);
    await assert.rejects(f.service.get("broken"), /no unique metadata-ready reminder/i);

    f.bundle("valid");

    fs.writeFileSync(path.join(f.reminders, "extension.json"), "{}");

    const incomplete = await f.service.list();

    assert.equal(incomplete.complete, false);
    assert.deepEqual(incomplete.entries, []);
    assert.ok(incomplete.diagnostics.some(item => item.code === "ROOT_IS_EXTENSION"));

    await assert.rejects(f.service.get("valid"), /incomplete catalog/i);
    assert.equal(fs.existsSync(f.marker), false);
});

test("Cancellation and configured location changes prevent reminder publication", async t => {
    const f = fixture(t);
    f.bundle("example");

    const controller = new AbortController();
    controller.abort(new Error("Reminder fixture cancelled."));

    await assert.rejects(f.service.list({ signal: controller.signal }), /fixture cancelled/i);
    await assert.rejects(f.service.get("example", { signal: controller.signal }), /fixture cancelled/i);

    const alternative = path.join(f.root, "alternative-reminders");
    fs.mkdirSync(alternative);

    let checkpoints = 0;

    await assert.rejects(f.service.get("example", {
        checkpoint() {
            if (++checkpoints === 2) {
                f.config.save({ reminders: alternative });
            }
        }
    }), /reminders location changed/i);

    const current = await f.service.list();

    assert.equal(current.root, alternative);
    assert.equal(current.complete, true);
    assert.deepEqual(current.entries, []);
    assert.equal(fs.existsSync(f.marker), false);
});