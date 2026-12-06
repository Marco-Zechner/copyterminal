const test = require("node:test");
const assert = require("node:assert/strict");

const { buildGuidePrompt } = require("../guide-prompt");
const { toolNames, topicNames } = require("../agent/tools/registry");
const hotfixRegistry = require("../agent/hotfix/registry");
const { INVALID_MARKER } = require("../agent/protocol");
const { parseHotfix } = require("../agent/parser");
const agent = require("../agent");

function build(platform = "win32", overrides = {}) {
    return buildGuidePrompt({
        version: "9.8.7",
        runtime: {
            ok: true,
            platform,
            name: platform === "win32" ? "powershell" : "bash",
            version: platform === "win32" ? "7.6.10" : "5.3.9",
            ...overrides
        }
    });
}

test("Guide Prompt includes the supplied running version and Windows runtime", () => {
    const guide = build("win32");

    assert.match(guide, /^# CopyTerminal - Current application capabilities\n/);
    assert.ok(guide.includes("app-version: 9.8.7\n"));
    assert.ok(guide.includes("platform: win32\n"));
    assert.ok(guide.includes("runtime: powershell\n"));
    assert.ok(guide.includes("runtime-version: 7.6.10\n"));
    assert.ok(guide.includes("Native script tool: pwsh\n"));
    assert.ok(guide.includes("Platform-unavailable tools: bash\n"));
});

test("Guide Prompt reports Linux capabilities instead of Windows defaults", () => {
    const guide = build("linux");

    assert.ok(guide.includes("platform: linux\n"));
    assert.ok(guide.includes("runtime: bash\n"));
    assert.ok(guide.includes("runtime-version: 5.3.9\n"));
    assert.ok(guide.includes("Native script tool: bash\n"));
    assert.ok(guide.includes("Platform-unavailable tools: pwsh\n"));
});

test("Guide Prompt capability lists come from the authoritative registries", () => {
    const guide = build();

    assert.ok(guide.includes(`Registered Agent tools: ${toolNames.join(", ")}\n`));
    assert.ok(guide.includes(`Documentation topics: ${topicNames.join(", ")}\n`));
    assert.ok(guide.includes(`Hotfix tools: ${hotfixRegistry.toolNames.join(", ")}\n`));
    assert.ok(guide.includes(`Agent invalidation marker: ${INVALID_MARKER}\n`));
    assert.ok(guide.includes("Available directives: section\n"));
});

test("Guide Prompt distinguishes an unavailable runtime", () => {
    const guide = build("linux", { ok: false, version: undefined });

    assert.ok(guide.includes("runtime-version: unavailable\n"));
});

test("Guide Prompt supports onboarding and recovery without an output-size limit of 8000 characters", () => {
    const guide = build();

    assert.ok(guide.length > 8000);
    assert.match(guide, /beginning a new conversation/);
    assert.match(guide, /correcting your behavior during an ongoing task/);
    assert.match(guide, /Preserve the current task/);
    assert.match(guide, /Do not restart the task/);
    assert.match(guide, /resume from the latest verified state/);
    assert.match(guide, /Do not weaken assertions/);
    assert.match(guide, /Do not invent a file hash|Never invent a file hash/);
    assert.equal(guide.includes("\r"), false);
});

test("Guide Prompt does not incorporate supplied project paths or execution transcripts", () => {
    const guide = buildGuidePrompt({
        version: "9.8.7",
        runtime: { ok: true, platform: "linux", name: "bash", version: "5.3.9" },
        root: "/private/example-project",
        transcript: "PRIVATE_TRANSCRIPT_MARKER"
    });

    assert.equal(guide.includes("/private/example-project"), false);
    assert.equal(guide.includes("PRIVATE_TRANSCRIPT_MARKER"), false);
});

test("Guide Prompt rejects invalid application metadata", () => {
    assert.throws(() => buildGuidePrompt(), /application version/);

    assert.throws(() => buildGuidePrompt({
        version: "1.0\ninvalid", runtime: { platform: "linux" }
    }), /application version/);

    assert.throws(() => buildGuidePrompt({
        version: "1.0.0", runtime: { platform: "unsupported" }
    }), /runtime metadata/);
});

function extractExamples(guide, kind) {
    const start = "@" + kind + "-start";
    const end = "@" + kind + "-end";
    const examples = [];

    let current = null;

    for (const line of guide.split("\n")) {
        if (line === "    " + start) {
            assert.equal(current, null, "Nested example boundary.");
            current = [start];
        } else if (current) {
            assert.ok(line.startsWith("    "), "Example contains an unexpected non-indented line.");

            current.push(line.slice(4));

            if (line === "    " + end) {
                examples.push(current.join("\n"));
                current = null;
            }
        }
    }

    assert.equal(current, null, "Unterminated guide example.");

    return examples;
}

test("All indented Agent examples in the guide satisfy the current parser", () => {
    const examples = extractExamples(build(), "agent");

    assert.ok(examples.length >= 3);

    for (const source of examples) {
        const parsed = agent.parse(source);

        assert.equal(parsed.ok, true, `${parsed.error ?? ""}\n${source}`);
    }
});

test("All indented Hotfix examples in the guide satisfy the restricted parser", () => {
    const examples = extractExamples(build(), "hotfix");

    assert.ok(examples.length >= 1);

    for (const source of examples) {
        const parsed = parseHotfix(source);

        assert.equal(parsed.ok, true, `${parsed.error ?? ""}\n${source}`);
    }
});