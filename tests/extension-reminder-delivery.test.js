const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");

const agent = require("../agent");
const processor = require("../agent/modules/text/processor");
const { createExtensionConfig } = require("../extensions/config");
const contextModel = require("../ui/reminder-context");
const skillsModel = require("../ui/skill-attachments");

const NATIVE_TOOL = process.platform === "win32" ? "pwsh" : "bash";
const GUIDANCE = "Use guarded file tools when appropriate.";
const FENCE = "`".repeat(3);

function batch(...lines) {
    return ["@agent-" + "start", ...lines, "@agent-" + "end"].join("\n");
}

function nativeSource() {
    return NATIVE_TOOL === "pwsh"
        ? "Set-Content -LiteralPath 'example.js' -Value 'const value = 2;'"
        : "echo 'const value = 2;' > example.js";
}

function invocation(source = nativeSource()) {
    return [`~~:${NATIVE_TOOL}`, FENCE, source, FENCE].join("\n");
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-reminder-delivery-"));
    const root = fs.realpathSync.native(temporary);
    const cwd = path.join(root, "project");
    const config = createExtensionConfig(path.join(root, "data"));
    const directory = path.join(config.load().roots.reminders, "prefer-guarded-file-tools");

    fs.mkdirSync(cwd);
    fs.mkdirSync(directory, { recursive: true });

    fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
        version: 1, kind: "reminders", id: "prefer-guarded-file-tools",
        definition: { detector: "native-file-tool" }
    }));

    fs.writeFileSync(path.join(directory, "reminder.md"), GUIDANCE);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    return { root, cwd, config, directory };
}

function execute(service, options) {
    return new Promise((resolve, reject) => {
        let output = "";

        const started = service.run({
            ...options,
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

function exampleReport(content = GUIDANCE) {
    return {
        entries: [{
            id: "prefer-guarded-file-tools", detector: "native-file-tool",
            priority: 50, cooldownRuns: 3, content,
            bytes: Buffer.byteLength(content),
            sha256: createHash("sha256").update(content).digest("hex"),
            trigger: {
                ordinal: 1, tool: NATIVE_TOOL, operation: "write-text",
                suggestedTools: ["write", "replace"], reason: "A simple literal text write."
            }
        }],
        diagnostics: [],
        limited: false
    };
}

test("Actual Agent execution delivers installed reminder guidance separately from execution output", {
    timeout: 30000
}, async t => {
    const f = fixture(t);

    const result = await execute(agent, {
        cwd: f.cwd, extensionConfig: f.config,
        input: batch(invocation())
    });

    assert.equal(result.exit.code, 0, result.output);
    assert.equal(result.exit.signal, null);
    assert.equal(fs.readFileSync(path.join(f.cwd, "example.js"), "utf8").trim(), "const value = 2;");

    const report = result.exit.reminderReport;

    assert.ok(report, "Actual Agent execution omitted reminder metadata.");
    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0].id, "prefer-guarded-file-tools");
    assert.equal(report.entries[0].content, GUIDANCE);
    assert.equal(report.entries[0].trigger.ordinal, 1);
    assert.equal(report.entries[0].trigger.tool, NATIVE_TOOL);
    assert.equal(report.entries[0].trigger.operation, "write-text");

    assert.doesNotMatch(result.output, /Use guarded file tools when appropriate/);
    assert.doesNotMatch(result.output, /CONTEXTUAL REMINDERS/);
    assert.match(result.output, /Tool execution failures \(thrown\/structured\): 0/);
    assert.match(result.output, /========== END RUN ==========/);

    const copied = contextModel.composeCopy(result.output, report);

    assert.ok(copied.startsWith(result.output + contextModel.BEGIN));
    assert.ok(copied.endsWith(contextModel.END));
    assert.equal(result.output.includes(GUIDANCE), false);

    const clean = await execute(agent, {
        cwd: f.cwd, extensionConfig: f.config,
        input: batch("~~:echo ordinary-execution")
    });

    assert.equal(clean.exit.code, 0);
    assert.equal(Object.hasOwn(clean.exit, "reminderReport"), false);
});

test("The processor evaluates actual settlement states without changing a failed execution outcome", async t => {
    const f = fixture(t);

    const parsed = agent.parse(batch("~~:section error=stop", invocation(), invocation()));

    assert.equal(parsed.ok, true, parsed.error);

    let evaluations = 0;
    let executions = 0;

    const result = await execute(processor, {
        cwd: f.cwd, input: parsed.modules,
        tools: {
            [NATIVE_TOOL]: {
                async run() {
                    executions++;
                    return { ok: false, error: "Fixture operation failed." };
                }
            }
        },
        async evaluateReminders(records) {
            evaluations++;

            assert.deepEqual(records.map(record => [record.ordinal, record.status]), [
                [1, "failed"], [2, "skipped"]
            ]);

            return exampleReport();
        }
    });

    assert.equal(executions, 1);
    assert.equal(evaluations, 1);
    assert.equal(result.exit.code, 1);
    assert.equal(result.exit.signal, null);
    assert.deepEqual(result.exit.reminderReport, exampleReport());
    assert.match(result.output, /Fixture operation failed/);
    assert.match(result.output, /Tool calls skipped: 1/);
    assert.doesNotMatch(result.output, /Use guarded file tools when appropriate/);
});

test("An advisory evaluation exception cannot convert a successful execution into a failure", async t => {
    const f = fixture(t);

    const parsed = agent.parse(batch("~~:echo ordinary-execution"));
    assert.equal(parsed.ok, true, parsed.error);

    const result = await execute(processor, {
        cwd: f.cwd, input: parsed.modules,
        tools: { echo: { async run() { return { ok: true, output: "ordinary-execution\n" }; } } },
        async evaluateReminders() { throw new Error("PRIVATE_REMINDER_FAILURE"); }
    });

    assert.deepEqual(result.exit, { code: 0, signal: null });
    assert.match(result.output, /ordinary-execution/);
    assert.match(result.output, /Tool execution failures \(thrown\/structured\): 0/);
    assert.doesNotMatch(result.output, /PRIVATE_REMINDER_FAILURE|CONTEXTUAL REMINDERS/);
});

test("Stop cancels reminder evaluation without publishing its late result or changing the settled native exit", {
    timeout: 10000
}, async t => {
    const f = fixture(t);
    const parsed = agent.parse(batch("~~:echo ordinary-execution"));

    assert.equal(parsed.ok, true, parsed.error);

    let cancelled = false;

    const result = await execute(processor, {
        cwd: f.cwd, input: parsed.modules,
        tools: { echo: { async run() { return { ok: true, output: "ordinary-execution\n" }; } } },
        async evaluateReminders(records, { signal }) {
            const settled = new Promise(resolve => {
                signal.addEventListener("abort", () => {
                    cancelled = true;
                    resolve(exampleReport());
                }, { once: true });
            });

            assert.equal(processor.stop().ok, true);

            return settled;
        }
    });

    assert.equal(cancelled, true);
    assert.deepEqual(result.exit, { code: 0, signal: null });
    assert.equal(processor.getExecutionSnapshot(), null);
    assert.doesNotMatch(result.output, /CONTEXTUAL REMINDERS/);
});

test("Reminder context snapshots retain exact guidance and compose independently of skills and transcripts", () => {
    const guidance = "\uFEFF# Guidance\r\nGrüße 世界\r\n========== END RUN ==========";
    const original = exampleReport(guidance);

    original.entries[0].authorization = { granted: true };
    original.entries[0].trigger.script = "PRIVATE_SCRIPT_CONTENT";

    const retained = contextModel.snapshot(original);

    assert.equal(retained.entries[0].content, guidance);
    assert.equal(Object.hasOwn(retained.entries[0], "authorization"), false);
    assert.equal(Object.hasOwn(retained.entries[0].trigger, "script"), false);
    assert.ok(Object.isFrozen(retained.entries[0].trigger.suggestedTools));

    original.entries[0].content = "Changed.";
    assert.equal(retained.entries[0].content, guidance);

    const skillText = "Separate skill guidance.";
    const skill = {
        id: "example-skill", lod: 2, filename: "LOD2.md",
        root: "/fixture/skills", directory: "/fixture/skills/example-skill",
        relativePath: "example-skill", content: skillText, bytes: Buffer.byteLength(skillText),
        sha256: createHash("sha256").update(skillText).digest("hex")
    };

    for (const transcript of ["Raw\r\noutput\r", "Processed\noutput"]) {
        const withSkills = skillsModel.composeCopy(transcript, [skill]);
        const copied = contextModel.composeCopy(withSkills, retained);

        assert.ok(copied.startsWith(withSkills + contextModel.BEGIN));
        assert.ok(copied.endsWith(contextModel.END));

        const payload = copied.slice(withSkills.length + contextModel.BEGIN.length, -contextModel.END.length);
        const decoded = JSON.parse(payload);

        assert.equal(decoded.kind, "contextual-reminders");
        assert.deepEqual(decoded.entries, retained.entries);
        assert.equal(decoded.entries[0].content, guidance);
        assert.doesNotMatch(payload, /^\s*========== END RUN ==========$/m);
        assert.doesNotMatch(payload, /PRIVATE_SCRIPT_CONTENT/);

        assert.equal(contextModel.composeCopy(transcript, null), transcript);
        assert.equal(contextModel.composeCopy(transcript, {
            entries: [], diagnostics: [], limited: false
        }), transcript);
    }
});

test("Reminder context rejects malformed, duplicate and oversized metadata", () => {
    const report = exampleReport();
    const entry = report.entries[0];

    for (const invalid of [
        { ...report, limited: "false" },
        { ...report, entries: [entry, entry] },
        { ...report, entries: [{ ...entry, bytes: 1 }] },
        { ...report, entries: [{ ...entry, sha256: "invalid" }] },
        { ...report, entries: [{ ...entry, id: "../outside" }] },
        { ...report, entries: [{ ...entry, trigger: { ...entry.trigger, ordinal: 0 } }] },
        { ...report, entries: [{ ...entry, trigger: { ...entry.trigger, suggestedTools: ["exec"] } }] },
        { ...report, diagnostics: [{ code: "ARBITRARY_OUTPUT", id: null }] },
        exampleReport("a".repeat(8193)),
        exampleReport("\u0001".repeat(4000))
    ]) {
        assert.throws(() => contextModel.snapshot(invalid));
    }
});