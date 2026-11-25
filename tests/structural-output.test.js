const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const processor = require("../agent/modules/text/processor");
const { success, failure, validateToolResult } = require("../agent/tools/tool-result");

const read = require("../agent/tools/read");
const write = require("../agent/tools/write");
const remove = require("../agent/tools/delete");
const replace = require("../agent/tools/replace");
const overwriteLines = require("../agent/tools/overwrite-lines");
const tree = require("../agent/tools/tree");
const search = require("../agent/tools/search");
const echo = require("../agent/tools/echo");
const git = require("../agent/tools/git");
const pwsh = require("../agent/tools/pwsh");

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-structural-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function execute(input, tools, cwd) {
    const frames = [];

    return new Promise(resolve => {
        const started = processor.run({
            input, tools, cwd,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            },
            onExit(exit) {
                resolve({ exit, frames });
            }
        });

        assert.equal(started.ok, true, started.error);
    });
}

function sectionFrames(frames) {
    const start = frames.findIndex(frame => frame.event === "section-start");
    const end = frames.findIndex(frame => frame.event === "section-end");

    assert.ok(start >= 0 && end > start);

    const relevant = frames.slice(start + 1, end)
        .filter(frame => !frame.event && frame.stream !== "diagnostic");

    return {
        raw: relevant.map(frame => frame.text).join(""),
        processed: relevant.map(frame => frame.processedText ?? "").join(""),
        stats: frames[end].outputStats
    };
}

function assertLayout(result, entirelyStructural = false) {
    validateToolResult(result);

    const prefix = result.structuralPrefixChars ?? 0;

    assert.ok(prefix > 0);

    if (entirelyStructural) {
        assert.equal(prefix, result.output.length);
    }

    return result;
}

test("tool result layouts preserve output ordering and identify structural spans", () => {
    const result = success("body\n", 0, {
        prefix: "header\n",
        suffix: "footer\n"
    });

    assert.equal(result.output, "header\nbody\nfooter\n");
    assert.equal(result.structuralPrefixChars, 7);
    assert.equal(result.structuralSuffixChars, 7);
    assert.equal(validateToolResult(result), result);

    const failed = failure("expected error", undefined, 1, {
        prefix: "failure metadata\n"
    });

    assertLayout(failed, true);
    assert.equal(failed.ok, false);
    assert.equal(failed.exitCode, 1);

    assert.deepEqual(success("ordinary content"), {
        ok: true, output: "ordinary content"
    });
});

test("invalid structural output lengths are rejected", () => {
    for (const value of [-1, 1.5, "1", Infinity, NaN]) {
        assert.throws(() => validateToolResult({
            ok: true, output: "abc", structuralPrefixChars: value
        }), /structuralPrefixChars/);

        assert.throws(() => validateToolResult({
            ok: true, output: "abc", structuralSuffixChars: value
        }), /structuralSuffixChars/);
    }

    assert.throws(() => validateToolResult({
        ok: true, output: "abc", structuralPrefixChars: 2, structuralSuffixChars: 2
    }), /exceeds output length/);

    assert.throws(() => validateToolResult({
        ok: true, structuralPrefixChars: 1
    }), /exceeds output length/);
});

test("actual file tools explicitly classify metadata and preserve source content", t => {
    const cwd = fixture(t);
    const context = { cwd, validCodeBlock: true };
    const filename = "example.txt";

    const written = assertLayout(write.run({
        path: filename, content: "original content"
    }, context), true);

    assert.match(written.output, /SHA-256: [a-f0-9]{64}/);

    const reading = assertLayout(read.run({ path: filename }, context));

    assert.match(reading.output.slice(0, reading.structuralPrefixChars), /SHA-256: [a-f0-9]{64}/);
    assert.equal(reading.output.slice(reading.structuralPrefixChars), "original content\r\n");

    const preview = assertLayout(replace.run({
        path: filename, oldContent: "original", newContent: "updated", dryRun: true
    }, context));

    assert.equal(preview.ok, true, preview.error);
    assert.ok(preview.structuralSuffixChars > 0);

    assert.match(preview.output.slice(-preview.structuralSuffixChars),
        /Current SHA-256: [a-f0-9]{64}/);

    assertLayout(replace.run({
        path: filename, oldContent: "original", newContent: "updated"
    }, context), true);

    assertLayout(overwriteLines.run({
        path: filename, start: 0, endExclude: 1, content: "other content"
    }, context), true);

    assertLayout(tree.run({ path: ".", all: true }, context));
    assertLayout(search.run({ path: ".", query: "other" }, context));
    assertLayout(echo.run("ordinary echo"));

    assertLayout(remove.run({ path: filename }, context), true);
    assertLayout(read.run({ path: filename }, context), true);
});

test("returned structural prefixes and suffixes bypass line limits", async t => {
    const cwd = fixture(t);

    const header = "[GENERATED HEADER]\r\n";
    const content = "abcdefghij\r\n";
    const footer = "[GENERATED FOOTER]\r\n";

    const result = await execute([
        { type: "section", args: { maxLineLength: "3" } },
        { type: "example" }
    ], {
        example: {
            run() {
                return success(content, undefined, { prefix: header, suffix: footer });
            }
        }
    }, cwd);

    assert.equal(result.exit.code, 0);

    const section = sectionFrames(result.frames);

    assert.equal(section.raw, header + content + footer);
    assert.ok(section.processed.startsWith(header + "ab\u2026\r\n" + footer));
    assert.equal(section.stats.truncatedLines, 1);
    assert.equal(section.stats.truncatedChars, 8);
});

test("real read metadata remains useful under a tiny line-length limit", async t => {
    const cwd = fixture(t);

    fs.writeFileSync(path.join(cwd, "example.txt"), "0123456789");

    const result = await execute([
        { type: "section", args: { maxLineLength: "3" } },
        { type: "read", args: { path: "example.txt" } }
    ], { read }, cwd);

    assert.equal(result.exit.code, 0);

    const section = sectionFrames(result.frames);

    assert.match(section.processed, /SHA-256: [a-f0-9]{64}/);
    assert.match(section.processed, /Content \(start=0, lines=1\):\r\n01\u2026\r\n/);
    assert.equal(section.stats.truncatedLines, 1);
    assert.equal(section.stats.truncatedChars, 8);
});

test("zero-budget sections report exact omitted counts outside the section in the run footer", async t => {
    const cwd = fixture(t);

    const result = await execute([
        { type: "section", args: { maxOutputChars: "0", maxLineLength: "3" } },
        { type: "example" }
    ], {
        example: {
            run: () => success("abcdef\r\n")
        }
    }, cwd);

    assert.equal(result.exit.code, 0);

    const section = sectionFrames(result.frames);

    assert.equal(section.processed, "");
    assert.equal(section.stats.emittedChars, 0);
    assert.equal(section.stats.omittedChars, 5);
    assert.equal(section.stats.truncatedChars, 4);

    const footer = result.frames.find(frame => frame.text.includes("RUN SUFFIX"));

    assert.ok(footer);
    assert.equal(footer.text, footer.processedText);
    assert.match(footer.text, /Limited output \([^)]+\): O=5 L=1 C=4 M=1/);
});

test("ordinary successful sections do not add unnecessary omission footer entries", async t => {
    const cwd = fixture(t);

    const result = await execute([
        { type: "section", args: { maxOutputChars: "100" } },
        { type: "example" }
    ], {
        example: { run: () => success("short") }
    }, cwd);

    assert.equal(result.exit.code, 0);
    assert.equal(sectionFrames(result.frames).processed, "short");

    const footer = result.frames.find(frame => frame.text.includes("RUN SUFFIX"));

    assert.doesNotMatch(footer.text, /Limited output \(/);
});

test("actual write executes even after a zero-character output budget", async t => {
    const cwd = fixture(t);
    const target = "written.txt";

    const result = await execute([
        { type: "section", args: { maxOutputChars: "0" } },
        { type: "echo", value: "x".repeat(2000) },
        { type: "write", args: { path: target }, value: "written successfully", validCodeBlock: true }
    ], { echo, write }, cwd);

    const failures = result.frames.filter(frame => frame.event === "tool-end" && frame.status === "failed");

    assert.equal(result.exit.code, 0, failures.map(frame => frame.error).join("\n"));
    assert.equal(fs.readFileSync(path.join(cwd, target), "utf8"), "written successfully");

    const section = sectionFrames(result.frames);

    assert.equal(section.processed, "");
    assert.equal(section.stats.omittedChars, section.raw.length);

    assert.ok(result.frames.filter(frame =>
        frame.event === "tool-end").every(frame => frame.status === "done"));
});

test("real process headers and exit markers carry structural metadata", {
    skip: process.platform !== "win32",
    timeout: 30000
}, async t => {
    const cwd = fixture(t);
    const frames = [];

    const context = {
        cwd,
        onOutput(text, metadata) {
            frames.push({ text, ...metadata });
        }
    };

    assert.equal((await pwsh.run({
        script: "[Console]::Out.WriteLine('ordinary content')"
    }, context)).ok, true);

    assert.equal((await git.run("--version", context)).ok, true);

    const structural = frames.filter(frame => frame.kind === "structural")
        .map(frame => frame.text).join("");

    assert.match(structural, /~~:pwsh/);
    assert.match(structural, /\[pwsh exit 0\]/);
    assert.match(structural, /~~:git --version/);
    assert.match(structural, /\[git exit 0\]/);
    assert.doesNotMatch(structural, /ordinary content/);
});