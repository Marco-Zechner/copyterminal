const test = require("node:test");
const assert = require("node:assert/strict");

const agent = require("../agent");
const processor = require("../agent/modules/text/processor");
const { DEFAULT_SECTION_CONFIG, normalizeSectionConfig } = require("../agent/section-config");
const { START_MARKER, END_MARKER } = require("../agent/protocol");

function wrap(...lines) {
    return [START_MARKER, ...lines, END_MARKER].join("\n");
}

test("section configuration provides independent immutable defaults", () => {
    const defaults = normalizeSectionConfig();

    assert.deepEqual(defaults, {
        title: "",
        maxOutputChars: null,
        maxLineLength: null,
        truncateDirection: "end",
        timeout: null,
        combineLines: false,
        error: "stop"
    });

    assert.equal(Object.isFrozen(defaults), true);
    assert.equal(Object.isFrozen(DEFAULT_SECTION_CONFIG), true);
    assert.notEqual(defaults, DEFAULT_SECTION_CONFIG);
    assert.notEqual(defaults, normalizeSectionConfig());

    normalizeSectionConfig({ timeout: "1000", error: "skip-section" });

    assert.deepEqual(normalizeSectionConfig(), defaults);
});

test("section settings normalize strings without modifying parser arguments", () => {
    const parsed = agent.parse(wrap(
        '~~:section title=" Inspection " maxOutputChars=1000 maxLineLength=80 timeout=2000 truncateDirection=start combineLines=true error=skip-section'
    ));

    assert.equal(parsed.ok, true, parsed.error);

    const section = parsed.modules.find(module => module.type === "section");

    assert.equal(section.args.timeout, "2000");
    assert.equal(section.args.combineLines, "true");

    assert.deepEqual(normalizeSectionConfig(section.args), {
        title: "Inspection",
        maxOutputChars: 1000,
        maxLineLength: 80,
        truncateDirection: "start",
        timeout: 2000,
        combineLines: true,
        error: "skip-section"
    });
});

test("section settings accept native numbers and booleans", () => {
    const config = normalizeSectionConfig({
        maxOutputChars: 0,
        maxLineLength: 1,
        timeout: 1,
        combineLines: false,
        error: "continue-next-tool"
    });

    assert.equal(config.maxOutputChars, 0);
    assert.equal(config.maxLineLength, 1);
    assert.equal(config.timeout, 1);
    assert.equal(config.combineLines, false);
    assert.equal(config.error, "continue-next-tool");
});

test("invalid section settings are rejected explicitly", () => {
    const invalid = [
        ["maxOutputChars", "-1"],
        ["maxOutputChars", "1.5"],
        ["maxOutputChars", "Infinity"],
        ["maxOutputChars", "9007199254740992"],
        ["maxLineLength", "0"],
        ["maxLineLength", "1e3"],
        ["timeout", "0"],
        ["timeout", "-1"],
        ["timeout", "abc"],
        ["truncateDirection", "middle"],
        ["combineLines", "yes"],
        ["combineLines", "1"],
        ["error", "continue"],
        ["unknownSetting", "true"]
    ];

    for (const [key, value] of invalid) {
        assert.throws(() => normalizeSectionConfig({ [key]: value }), new RegExp(key));

        const parsed = agent.parse(wrap(
            "~~:echo must-not-execute",
            `~~:section ${key}=${value}`
        ));

        assert.equal(parsed.ok, false, `${key}=${value}`);
        assert.equal(parsed.line, 3);
        assert.match(parsed.error, new RegExp(key));
    }

    for (const value of [null, false, "", NaN, Infinity, 2.5, []]) {
        assert.throws(() => normalizeSectionConfig({ timeout: value }), /timeout/);
    }

    assert.throws(() => normalizeSectionConfig({ title: 123 }), /title/);
    assert.throws(() => normalizeSectionConfig({ combineLines: 1 }), /combineLines/);
});

test("processor independently validates sections before starting any operation", () => {
    let executed = false;
    let emitted = false;
    let exited = false;

    const result = processor.run({
        input: [
            { type: "example" },
            { type: "section", args: { error: "invalid" } }
        ],
        tools: {
            example: { run() { executed = true; } }
        },
        onOutput() { emitted = true; },
        onExit() { exited = true; }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /error must be one of/);
    assert.equal(executed, false);
    assert.equal(emitted, false);
    assert.equal(exited, false);
});

test("section lifecycle events expose normalized configuration", async () => {
    const parsed = agent.parse(wrap(
        '~~:section title="First" maxOutputChars=1000 combineLines=true',
        "~~:echo first",
        '~~:section title="Second"',
        "~~:echo second"
    ));

    assert.equal(parsed.ok, true, parsed.error);

    const events = [];

    const exit = await new Promise(resolve => {
        const started = agent.run({
            input: parsed.cleanedInput,
            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(exit.code, 0);

    const sections = events.filter(event => event.event === "section-start");

    assert.equal(sections.length, 2);
    assert.equal(sections[0].settings.maxOutputChars, 1000);
    assert.equal(sections[0].settings.combineLines, true);
    assert.deepEqual(sections[1].settings, {
        ...DEFAULT_SECTION_CONFIG,
        title: "Second"
    });
});