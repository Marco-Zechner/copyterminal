const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { ACTIONS, ACTION_ARGUMENTS, normalizeArguments } = require("../extensions/management-arguments");

test("Management argument definitions are immutable", () => {
    assert.deepEqual(ACTIONS, ["list", "create-tool", "validate-tool", "list-skills", "search-skills", "get-skill"]);
    assert.ok(Object.isFrozen(ACTIONS));
    assert.ok(Object.isFrozen(ACTION_ARGUMENTS));
    assert.ok(Object.values(ACTION_ARGUMENTS).every(Object.isFrozen));
});

test("Listing is the default without modifying raw arguments", () => {
    const raw = {};

    const normalized = normalizeArguments(raw);

    assert.deepEqual(normalized, { action: "list" });
    assert.deepEqual(raw, {});
    assert.ok(Object.isFrozen(normalized));

    assert.deepEqual(normalizeArguments({ action: "list" }), normalized);
    assert.deepEqual(normalizeArguments(Object.create(null)), normalized);
});

test("Creation preserves the exact configured root and declared tool ID", () => {
    const root = path.resolve("Example Tools");
    const raw = { action: "create-tool", id: "example-tool", expectedRoot: root };

    const normalized = normalizeArguments(raw);

    assert.deepEqual(normalized, raw);
    assert.notEqual(normalized, raw);
    assert.ok(Object.isFrozen(normalized));
});

test("Creation requires an absolute Tools root before filesystem access", () => {
    for (const root of [
        "", ".", "..", "relative/path", "../outside", "invalid\0path", null, 123
    ]) {
        assert.throws(() => normalizeArguments({
            action: "create-tool", id: "example-tool", expectedRoot: root
        }), /expected configured absolute Tools root/);
    }

    assert.throws(() => normalizeArguments({
        action: "create-tool", id: "example-tool"
    }), /expected configured absolute Tools root/);
});

test("Each management action rejects missing or unrelated arguments", () => {
    for (const args of [
        { action: "list", id: "example-tool" },
        { action: "validate-tool" },
        { action: "validate-tool", id: "example-tool", expectedRoot: path.resolve("tools") },
        { action: "create-tool", id: "example-tool", path: path.resolve("tools") },
        { action: "enable", id: "example-tool" },
        { action: "grant-root", path: path.resolve("tools") },
        JSON.parse('{"action":"list","__proto__":"invalid"}')
    ]) {
        assert.throws(() => normalizeArguments(args));
    }

    assert.deepEqual(normalizeArguments({
        action: "validate-tool", id: "example-tool"
    }), { action: "validate-tool", id: "example-tool" });
});

test("Management rejects invalid records and nonportable invocation IDs", () => {
    for (const args of [null, [], "", 1, new Date(), Object.create({ action: "list" })]) {
        assert.throws(() => normalizeArguments(args), /arguments must be an object/);
    }

    for (const id of ["", "UPPERCASE", "../outside", "nested/tool", "a--b", "x".repeat(65)]) {
        assert.throws(() => normalizeArguments({
            action: "validate-tool", id
        }), /portable lowercase tool ID/);
    }
});