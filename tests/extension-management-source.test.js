const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const agent = require("../agent");
const { applyChanges } = require("../ui/agent-source");

function fixture(invocation) {
    const source = ["@agent-" + "start", invocation, "@agent-" + "end"].join("\n");
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    const original = parsed.modules.find(module => module.type === "extensions");

    assert.ok(original);

    const parts = { prefix: "", raw: source, suffix: "" };

    function edit(args) {
        const updated = applyChanges(parts, [{
            original,
            updated: { ...original, args }
        }]);

        assert.equal(updated.prefix, "");
        assert.equal(updated.suffix, "");

        return updated.raw;
    }

    return { source, original, edit };
}

function reparse(source) {
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    return parsed.modules.find(module => module.type === "extensions");
}

test("Unchanged management arguments preserve exact original source", () => {
    for (const invocation of [
        "~~:extensions",
        '  ~~:extensions   action="list"',
        '~~:extensions action="validate-tool" id="example-tool"'
    ]) {
        const f = fixture(invocation);

        assert.equal(f.edit({ ...f.original.args }), f.source);
    }
});

test("An omitted management action can be edited into explicit validation", () => {
    const f = fixture("~~:extensions");
    const args = { action: "validate-tool", id: "example-tool" };

    const updated = f.edit(args);

    assert.deepEqual(reparse(updated).args, args);
    assert.ok(updated.includes("~~:extensions action=validate-tool id=example-tool"));
});

test("Tool creation preserves absolute paths with spaces and native backslashes", () => {
    const f = fixture("~~:extensions");
    const args = {
        action: "create-tool",
        id: "example-tool",
        expectedRoot: path.resolve("Example Tools", "Custom Directory")
    };

    const updated = f.edit(args);

    assert.deepEqual(reparse(updated).args, args);
});

test("Changing creation into validation removes the obsolete root argument", () => {
    const root = path.resolve("Example Tools");
    const f = fixture(`~~:extensions action=create-tool id=example-tool expectedRoot=${JSON.stringify(root)}`);

    const updated = f.edit({ action: "validate-tool", id: "example-tool" });

    assert.equal(updated.includes("expectedRoot"), false);
    assert.deepEqual(reparse(updated).args, {
        action: "validate-tool", id: "example-tool"
    });
});

test("Changing management into default listing removes action-specific arguments", () => {
    const f = fixture("~~:extensions action=validate-tool id=example-tool");
    const updated = f.edit({});

    assert.equal(updated, ["@agent-" + "start", "~~:extensions", "@agent-" + "end"].join("\n"));
    assert.deepEqual(reparse(updated).args, {});
});

test("Management serialization rejects multiline invocation arguments", () => {
    const f = fixture("~~:extensions action=validate-tool id=example-tool");

    assert.throws(() => f.edit({
        action: "validate-tool",
        id: "first\nsecond"
    }), /arguments must stay on one line/);
});