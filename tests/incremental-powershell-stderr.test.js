const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { attachPowerShellStreams } = require("../shell/powershell");

const TAG = "[CopyTerminal diagnostic] ";

function fixture() {
    const child = {
        stdout: new EventEmitter(),
        stderr: new EventEmitter()
    };

    const events = [];
    const originals = [];

    const streams = attachPowerShellStreams(
        child,
        (text, metadata) => events.push({ text, stream: metadata.stream }),
        (text, source) => originals.push({ text, source })
    );

    function write(value, source = "stderr") {
        child[source].emit("data", Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8"));
    }

    function processed() {
        return events.filter(event => event.stream === "processed").map(event => event.text).join("");
    }

    function diagnostics() {
        return events.filter(event => event.stream === "diagnostic").map(event => event.text).join("");
    }

    return {
        events, originals, write, processed, diagnostics,
        finish: () => streams.finish()
    };
}

function record(message = "PowerShell error", id = "WriteErrorException") {
    return JSON.stringify({
        type: "System.Management.Automation.ErrorRecord",
        value: {
            FullyQualifiedErrorId: id,
            TargetObject: "",
            Exception: { Message: message }
        }
    });
}

test("Partial stderr prompts are forwarded before newline or process exit", () => {
    const f = fixture();

    f.write("Enter first number: ");

    assert.equal(f.processed(), "Enter first number: ");
    assert.deepEqual(f.originals, [
        { text: "Enter first number: ", source: "stderr" }
    ]);

    f.write("Enter second number: ");

    assert.equal(f.processed(), "Enter first number: Enter second number: ");
    assert.equal(f.diagnostics(), "");
    assert.equal(f.finish(), null);
});

test("Ordinary stderr preserves exact whitespace and physical line endings", () => {
    const f = fixture();
    const parts = ["alpha\r", "\n", "\n", "  beta", "\r\n", "gamma", "\r", "delta"];

    for (const part of parts) {
        f.write(part);
    }

    assert.equal(f.processed(), parts.join(""));
    assert.equal(f.finish(), null);
    assert.equal(f.processed(), parts.join(""));
});

test("Ordinary stderr does not accumulate long unterminated lines", () => {
    const f = fixture();

    for (let i = 0; i < 128; i++) {
        const part = "x".repeat(8192);

        f.write(part);

        assert.equal(f.events.at(-1).text, part);
        assert.equal(f.events.length, i + 1);
    }

    assert.equal(f.processed().length, 1024 * 1024);
    assert.equal(f.finish(), null);
});

test("A diagnostic prefix can be split across arbitrary chunks", () => {
    const f = fixture();
    const json = record("Expected error");

    for (const character of TAG) {
        f.write(character);

        assert.equal(f.processed(), "");
        assert.equal(f.diagnostics(), "");
    }

    f.write(json.slice(0, 20));
    assert.equal(f.events.length, 0);

    f.write(json.slice(20));
    assert.equal(f.events.length, 0);

    f.write("\r");
    assert.equal(f.events.length, 0);

    f.write("\n");

    assert.equal(f.processed(), "");
    assert.equal(f.diagnostics(), json + "\r\n");
    assert.equal(f.originals.length, 0);
    assert.equal(f.finish(), "Expected error");
});

test("A disproven diagnostic prefix is released immediately and exactly", () => {
    const f = fixture();

    f.write("[CopyTerminal");
    assert.equal(f.processed(), "");

    f.write(" status] Waiting");

    assert.equal(f.processed(), "[CopyTerminal status] Waiting");
    assert.equal(f.diagnostics(), "");

    f.write(" for input");

    assert.equal(f.processed(), "[CopyTerminal status] Waiting for input");
    assert.equal(f.finish(), null);
});

test("A diagnostic prefix inside ordinary stderr remains ordinary text", () => {
    const f = fixture();
    const text = "Ordinary message " + TAG + record("Not a diagnostic") + "\n";

    f.write("Ordinary message ");
    f.write(TAG);
    f.write(record("Not a diagnostic") + "\n");

    assert.equal(f.processed(), text);
    assert.equal(f.diagnostics(), "");
    assert.equal(f.finish(), null);
});

test("Several diagnostic and ordinary lines can share one chunk", () => {
    const f = fixture();
    const native = record("Native warning", "NativeCommandError");
    const error = record("Actual failure");

    f.write(
        "before\r\n" +
        TAG + native + "\n" +
        "between\n" +
        TAG + error + "\r\n" +
        "partial prompt> "
    );

    assert.equal(f.processed(), "before\r\nbetween\npartial prompt> ");
    assert.equal(f.diagnostics(), native + "\n" + error + "\r\n");

    assert.deepEqual(f.originals, [
        { text: "before\r\n", source: "stderr" },
        { text: "between\n", source: "stderr" },
        { text: "partial prompt> ", source: "stderr" }
    ]);

    assert.equal(f.finish(), "Actual failure");
});

test("NativeCommandError records remain nonfatal", () => {
    const f = fixture();
    const json = record("Native stderr warning", "NativeCommandError");

    f.write(TAG + json + "\r\n");

    assert.equal(f.diagnostics(), json + "\r\n");
    assert.equal(f.finish(), null);
});

test("The first genuine diagnostic error is retained", () => {
    const f = fixture();

    f.write(TAG + record("First failure") + "\n");
    f.write(TAG + record("Second failure") + "\n");

    assert.equal(f.finish(), "First failure");
});

test("Malformed tagged lines remain visible without inventing diagnostic errors", () => {
    const f = fixture();
    const text = TAG + "not valid JSON\r\n";

    f.write(text);

    assert.equal(f.processed(), text);
    assert.equal(f.diagnostics(), "");
    assert.equal(f.finish(), null);
});

test("Incomplete diagnostic prefixes are flushed at process exit", () => {
    const f = fixture();

    f.write("[CopyTerminal diag");

    assert.equal(f.processed(), "");

    assert.equal(f.finish(), null);
    assert.equal(f.processed(), "[CopyTerminal diag");
});

test("Complete diagnostic JSON without a final newline is parsed at process exit", () => {
    const f = fixture();
    const json = record("Final error");

    f.write(TAG + json);

    assert.equal(f.diagnostics(), "");

    assert.equal(f.finish(), "Final error");
    assert.equal(f.diagnostics(), json);
    assert.equal(f.processed(), "");
});

test("Incomplete diagnostic JSON is preserved when the process exits", () => {
    const f = fixture();
    const text = TAG + '{"type":';

    f.write(text);

    assert.equal(f.processed(), "");

    assert.equal(f.finish(), null);
    assert.equal(f.processed(), text);
});

test("Split UTF-8 sequences are decoded correctly on both streams", () => {
    const f = fixture();
    const text = "Grüße 🙂 日本語";

    for (const byte of Buffer.from(text, "utf8")) {
        f.write(Buffer.from([byte]));
    }

    assert.equal(f.processed(), text);

    for (const byte of Buffer.from(text, "utf8")) {
        f.write(Buffer.from([byte]), "stdout");
    }

    assert.equal(f.processed(), text + text);
    assert.equal(f.finish(), null);
});

test("Partial stderr no longer appears after later stdout solely due to line buffering", () => {
    const f = fixture();

    f.write("stderr prompt> ");
    f.write("stdout result\n", "stdout");

    assert.equal(f.processed(), "stderr prompt> stdout result\n");
    assert.equal(f.finish(), null);
});

test("Diagnostic JSON is never passed to original test result capture", () => {
    const f = fixture();

    f.write("stdout\n", "stdout");
    f.write(TAG + record("Error") + "\n");
    f.write("stderr prompt> ");

    assert.deepEqual(f.originals, [
        { text: "stdout\n", source: "stdout" },
        { text: "stderr prompt> ", source: "stderr" }
    ]);

    assert.equal(f.finish(), "Error");
});