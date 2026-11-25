const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const { START_MARKER, END_MARKER, INVALID_MARKER, findInvalidation } = require("../agent/protocol");
const { projectSources } = require("../ui/highlight-projection");
const { applyChanges } = require("../ui/agent-source");

const fence = "`".repeat(3);

function wrap(lines, eol = "\n") {
    return [START_MARKER, ...lines, END_MARKER].join(eol);
}

function reject(source) {
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, "AGENT_INVALIDATED");
    assert.match(parsed.error, /explicitly invalidated/i);
    assert.equal(parsed.cleanedInput, source);
    assert.equal(parsed.modules, undefined);

    return parsed;
}

test("a standalone invalidation marker works anywhere in the source", () => {
    const valid = wrap(["~~:echo safe"]);

    for (const source of [
        INVALID_MARKER,
        INVALID_MARKER + "\n" + valid,
        valid + "\n" + INVALID_MARKER,
        wrap(["~~:echo safe", INVALID_MARKER]),
        [START_MARKER, "~~:echo safe", INVALID_MARKER].join("\n"),
        wrap(["~~:write path=file.txt", fence, INVALID_MARKER, fence]),
        wrap([fence, INVALID_MARKER, fence]),
        [START_MARKER, "~~:pwsh", fence, INVALID_MARKER].join("\n")
    ]) {
        reject(source);
    }
});

test("invalidation takes precedence over all ordinary parsing errors", () => {
    for (const source of [
        wrap(["~~:unknown-tool", INVALID_MARKER]),
        wrap(["~~:section unsupported=true", INVALID_MARKER]),
        wrap(["~~:read path=", INVALID_MARKER]),
        [END_MARKER, START_MARKER, INVALID_MARKER].join("\n"),
        [START_MARKER, fence, INVALID_MARKER].join("\n"),
        [START_MARKER + "\\", INVALID_MARKER, END_MARKER + "\\"].join("\n")
    ]) {
        reject(source);
    }
});

test("invalidation supports physical line endings and horizontal whitespace", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const source = [
            START_MARKER,
            "~~:echo safe",
            " \t " + INVALID_MARKER + " \t",
            END_MARKER
        ].join(eol);

        const parsed = reject(source);

        assert.equal(parsed.line, 3);
        assert.equal(parsed.column, 4);
        assert.equal(findInvalidation(source), source.indexOf(INVALID_MARKER));
    }
});

test("escaped invalidation markers are recognized without requiring valid boundaries", () => {
    for (const marker of [
        "\\" + INVALID_MARKER,
        INVALID_MARKER + "\\",
        "\\" + INVALID_MARKER + "\\",
        " \t" + INVALID_MARKER + " \t\\"
    ]) {
        reject(marker);
    }

    const escaped = wrap(["~~:echo safe", INVALID_MARKER])
        .split("\n").map(line => line + "\\").join("\n");

    reject(escaped);
});

test("inline references and similar strings do not invalidate Agent input", () => {
    const source = wrap([
        "~~:echo " + INVALID_MARKER,
        "~~:write path=file.txt",
        fence,
        "// " + INVALID_MARKER,
        '"' + INVALID_MARKER + '"',
        INVALID_MARKER + " extra",
        "prefix " + INVALID_MARKER,
        INVALID_MARKER + "-other",
        INVALID_MARKER.toUpperCase(),
        fence
    ]);

    assert.equal(findInvalidation(source), null);
    assert.equal(agent.parse(source).ok, true);
});

test("invalidation is checked across prefix raw and suffix regions", () => {
    for (const parts of [
        { prefix: INVALID_MARKER, raw: wrap(["~~:echo safe"]), suffix: "" },
        { prefix: START_MARKER, raw: INVALID_MARKER, suffix: END_MARKER },
        { prefix: START_MARKER, raw: "~~:echo safe", suffix: END_MARKER + "\n" + INVALID_MARKER },
        { prefix: START_MARKER + "\r", raw: "\n" + INVALID_MARKER, suffix: END_MARKER }
    ]) {
        reject(projectSources(parts).source);
    }
});

test("rendered payload edits cannot bypass invalidation", () => {
    const source = wrap(["~~:write path=file.txt", fence, "original", fence]);
    const parsed = agent.parse(source);
    assert.equal(parsed.ok, true);

    const original = parsed.modules.find(module => module.type === "write");

    const parts = applyChanges(
        { prefix: "", raw: source, suffix: "" },
        [{ original, updated: { ...original, value: "content\n" + INVALID_MARKER } }]
    );

    const updated = projectSources(parts).source;

    assert.ok(updated.includes(INVALID_MARKER));
    reject(updated);
});

test("invalidated execution performs no writes and starts no tools under any error policy", t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-invalidation-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    const file = path.join(cwd, "must-not-exist.txt");

    for (const policy of ["stop", "skip-section", "continue-next-tool"]) {
        const valid = wrap([
            "~~:section error=" + policy,
            "~~:write path=must-not-exist.txt",
            fence,
            "must never be written",
            fence,
            "~~:echo must never execute"
        ]);

        assert.equal(agent.parse(valid).ok, true);

        const source = valid + "\n" + INVALID_MARKER;

        const started = agent.run({
            input: source, cwd,
            onOutput: () => assert.fail("Invalidated execution emitted output"),
            onExit: () => assert.fail("Invalidated execution started")
        });

        assert.equal(started.ok, false);
        assert.equal(started.code, "AGENT_INVALIDATED");
        assert.equal(fs.existsSync(file), false);
    }
});

test("invalidation highlighting overrides fences and embedded syntax without changing source", () => {
    const { tokenizeAgent } = require("../ui/agent-highlight");
    const { flattenTokens } = require("../ui/highlight-projection");
    const prism = require("prismjs");

    const source = [
        INVALID_MARKER,
        START_MARKER,
        "~~:write path=example.js",
        fence + "javascript",
        "const example = " + JSON.stringify(INVALID_MARKER) + ";",
        "  " + INVALID_MARKER,
        fence,
        END_MARKER,
        "Inline mention: " + INVALID_MARKER,
        "\\" + INVALID_MARKER + "\\"
    ].join("\r\n");

    function marked(value) {
        if (typeof value === "string") return "";
        if (Array.isArray(value)) return value.map(marked).join("");
        if (value.type === "agent-invalid") return flattenTokens(value.content);
        return marked(value.content);
    }

    const tokens = tokenizeAgent(source, prism);

    assert.equal(flattenTokens(tokens), source);
    assert.equal(marked(tokens), INVALID_MARKER.repeat(3));

    const unfinished = [START_MARKER, "~~:pwsh", fence, INVALID_MARKER].join("\n");
    const unfinishedTokens = tokenizeAgent(unfinished, prism);

    assert.equal(flattenTokens(unfinishedTokens), unfinished);
    assert.equal(marked(unfinishedTokens), INVALID_MARKER);
});

test("invalidation diagnostics are distinct from ordinary syntax errors", () => {
    const { formatParseError } = require("../ui/agent-diagnostics");
    const source = wrap(["~~:echo safe"]) + "\n" + INVALID_MARKER;
    const output = formatParseError(reject(source), source, "Run");

    assert.match(output, /AGENT BATCH INVALIDATED/);
    assert.match(output, /END INVALIDATION/);
    assert.match(output, /No tools executed/);
    assert.match(output, /Location: line 4, column 1/);
    assert.match(output, /remove the invalidation marker only when it is safe/);
    assert.doesNotMatch(output, /AGENT SYNTAX ERROR/);
});

test("execution no longer accepts detached parsed module arrays", t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-invalidation-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    const source = wrap(["~~:write path=forbidden.txt", fence, "content", fence]);
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true);

    const result = agent.run({
        input: parsed.modules, cwd,
        onOutput: () => assert.fail("Detached modules executed"),
        onExit: () => assert.fail("Detached modules started")
    });

    assert.equal(result.ok, false);
    assert.equal(fs.existsSync(path.join(cwd, "forbidden.txt")), false);
});