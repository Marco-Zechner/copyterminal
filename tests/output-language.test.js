const test = require("node:test");
const assert = require("node:assert/strict");

const { getOutputLanguage } = require("../agent/output-language");
const { createOutputProcessor } = require("../agent/modules/text/output-processor");
const { run } = require("../agent/modules/text/processor");
const { success } = require("../agent/tools/tool-result");

function fixture() {
    const frames = [];
    const processor = createOutputProcessor({
        onOutput: (text, metadata) => frames.push({ text, ...metadata })
    });

    return { processor, frames };
}

function codeRanges(frames) {
    return frames.flatMap(frame => (frame.processedSpans ?? [])
        .filter(span => span.kind === "code")
        .map(span => ({
            language: span.language,
            text: frame.processedText.slice(span.start, span.end)
        })));
}

function assertText(frames, expected) {
    assert.equal(frames.map(frame => frame.text).join(""), expected);
    assert.equal(frames.map(frame => frame.processedText ?? "").join(""), expected);
}

test("Read output hints use the requested file extension", () => {
    for (const [path, expected] of [
        ["src/main.js", "file:js"],
        ["C:\\Project\\Example.CS", "file:cs"],
        ["example.test.py", "file:py"],
        ["data.json", "file:json"],
        ["README", null]
    ]) {
        assert.equal(getOutputLanguage({ type: "read", args: { path } }), expected);
    }
});

test("Only supported simple Git command forms receive language hints", () => {
    for (const value of ["status", "status --short", "status -sb", "status --porcelain=v1"]) {
        assert.equal(getOutputLanguage({ type: "git", value }), "git-status");
    }

    for (const value of ["diff", "diff --cached", "diff -- ui/ui.js"]) {
        assert.equal(getOutputLanguage({ type: "git", value }), "git-diff");
    }
});

test("Compound and unfamiliar Git commands remain unclassified", () => {
    for (const value of [
        "status; Write-Output example",
        "status | Select-Object -First 1",
        "diff --name-only",
        "diff --stat",
        "status --porcelain=v2",
        "status -z",
        "log --oneline",
        "diff $(Get-Content file)"
    ]) {
        assert.equal(getOutputLanguage({ type: "git", value }), null);
    }

    assert.equal(getOutputLanguage({ type: "exec", value: "git diff" }), null);
    assert.equal(getOutputLanguage({ type: "echo", value: "const x = 1;" }), null);
});

test("Language metadata follows raw and processed output independently", () => {
    const { processor, frames } = fixture();

    processor.setContentLanguage("file:js");
    processor.write("const answer = 42;\r");
    processor.write("\n");
    processor.setContentLanguage(null);
    processor.write("Ordinary text\n");
    processor.endSection();

    assertText(frames, "const answer = 42;\r\nOrdinary text\n");

    assert.deepEqual(frames.filter(frame => frame.outputLanguage)
        .map(frame => frame.text), ["const answer = 42;\r", "\n"]);

    assert.deepEqual(codeRanges(frames), [{
        language: "file:js", text: "const answer = 42;\r\n"
    }]);
});

test("Buffered section output retains its original language after switching tools", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxOutputChars: 200 });

    processor.setContentLanguage("file:js");
    processor.write("const first = 1;\n");

    processor.setContentLanguage("file:cs");
    processor.write("int second = 2;\n");

    processor.setContentLanguage(null);
    processor.write("Ordinary output\n");

    processor.endSection();

    assertText(frames, "const first = 1;\nint second = 2;\nOrdinary output\n");

    assert.deepEqual(codeRanges(frames), [
        { language: "file:js", text: "const first = 1;\n" },
        { language: "file:cs", text: "int second = 2;\n" }
    ]);
});

test("Structural tool headers do not inherit source language metadata", () => {
    const { processor, frames } = fixture();

    processor.setContentLanguage("file:js");
    processor.write("Header\n", { kind: "structural" });
    processor.write("const x = 1;\n");
    processor.write("Footer\n", { kind: "structural" });
    processor.endSection();

    assertText(frames, "Header\nconst x = 1;\nFooter\n");

    assert.deepEqual(codeRanges(frames), [{
        language: "file:js", text: "const x = 1;\n"
    }]);

    assert.ok(frames.filter(frame => frame.kind === "structural")
        .every(frame => frame.outputLanguage === undefined));
});

test("Unchanged lines retain their language under a configured line limit", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxLineLength: 100 });
    processor.setContentLanguage("file:cs");
    processor.write("int x = 42;\r\n");
    processor.endSection();

    assertText(frames, "int x = 42;\r\n");

    assert.deepEqual(codeRanges(frames), [{
        language: "file:cs", text: "int x = 42;\r\n"
    }]);
});

test("Truncated code retains marker metadata without misleading source tokens", () => {
    const { processor, frames } = fixture();

    processor.beginSection({ maxLineLength: 8 });
    processor.setContentLanguage("file:js");
    processor.write("const something = 42;\n");
    processor.endSection();

    assert.deepEqual(codeRanges(frames), []);

    assert.ok(frames.some(frame =>
        frame.processedSpans?.some(span => span.kind === "truncation")));
});

test("Compressed code suffixes retain compression metadata rather than code hints", () => {
    const { processor, frames } = fixture();
    const prefix = "const veryLongSharedIdentifierForCompression";

    processor.beginSection({ combineLines: true });
    processor.setContentLanguage("file:js");
    processor.write(Array.from({ length: 10 }, (_, index) =>
        `${prefix}${index} = ${index};\n`).join(""));
    processor.endSection();

    assert.deepEqual(codeRanges(frames), []);

    assert.ok(frames.some(frame =>
        frame.processedSpans?.some(span => span.kind === "compression")));
});

test("Actual Agent execution associates returned and streamed output with the originating tool", async () => {
    const frames = [];

    const exit = await new Promise((resolve, reject) => {
        const started = run({
            input: [
                { type: "read", args: { path: "example.js" } },
                { type: "git", value: "status --short" },
                { type: "echo", value: "Ordinary" }
            ],
            cwd: process.cwd(),
            tools: {
                read: {
                    run: () => success("const x = 42;\r\n", undefined, {
                        prefix: "Read header\r\n"
                    })
                },
                git: {
                    run: (_args, context) => {
                        context.onOutput(" M example.js\r\n");
                        return success(undefined, 0);
                    }
                },
                echo: {
                    run: () => success("Ordinary\r\n")
                }
            },
            onOutput: (text, metadata) => frames.push({ text, ...metadata }),
            onExit: resolve
        });

        if (!started.ok) reject(new Error(started.error));
    });

    assert.equal(exit.code, 0);

    const ranges = codeRanges(frames);

    assert.deepEqual(ranges, [
        { language: "file:js", text: "const x = 42;\r\n" },
        { language: "git-status", text: " M example.js\r\n" }
    ]);

    assert.ok(frames.some(frame =>
        frame.outputLanguage === "file:js" && frame.text === "const x = 42;\r\n"));

    assert.ok(frames.some(frame =>
        frame.outputLanguage === "git-status" && frame.text === " M example.js\r\n"));

    assert.ok(frames.some(frame =>
        frame.text === "Ordinary\r\n" && frame.outputLanguage === undefined));
});