const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const schema = require("../agent/hotfix/schema");
const registry = require("../agent/hotfix/registry");
const { parse } = require("../agent/hotfix/parser");

test("Renderer and backend expose the same restricted Hotfix tools", () => {
    assert.deepEqual([...schema.toolNames].sort(), [...registry.toolNames].sort());

    assert.deepEqual([...schema.renderOptions.toolNames].sort(), [...schema.toolNames].sort());

    assert.equal(schema.renderOptions.target, "agent-input");
    assert.equal(schema.renderOptions.mode, "hotfix");
    assert.deepEqual(schema.renderOptions.topicNames, []);
});

test("Shared Hotfix configuration is immutable", () => {
    assert.equal(Object.isFrozen(schema), true);
    assert.equal(Object.isFrozen(schema.ARGUMENTS), true);
    assert.equal(Object.isFrozen(schema.toolNames), true);
    assert.equal(Object.isFrozen(schema.renderOptions), true);

    for (const args of Object.values(schema.ARGUMENTS)) {
        assert.equal(Object.isFrozen(args), true);
    }
});

test("Browser and Node load the same Hotfix schema", () => {
    const source = fs.readFileSync(path.join(__dirname, "../agent/hotfix/schema.js"), "utf8");
    const context = vm.createContext({ window: {} });

    vm.runInContext(source, context);

    const browser = context.window.HotfixSchema;

    assert.equal(JSON.stringify(browser), JSON.stringify(schema));
});

test("Shared schema excludes filesystem-only search arguments", () => {
    for (const name of ["all", "maxFiles", "depth"]) {
        assert.equal(schema.ARGUMENTS.search.includes(name), false);

        const source = [
            "@hotfix-start",
            `~~:search path="agent-input" query="example" ${name}=1`,
            "@hotfix-end"
        ].join("\n");

        assert.equal(parse(source).ok, false);
    }
});

test("Restricted documentation choices contain no filesystem or execution tools", () => {
    for (const name of ["exec", "git", "write", "delete", "tree", "pwsh", "bash", "copy-file", "switch-root", "verify-root"]) {
        assert.equal(schema.renderOptions.toolNames.includes(name), false);
    }
});