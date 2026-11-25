const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../ui/fragment-state");

const empty = { prefix: "", suffix: "" };
const shell = { prefix: "$value = 42\r\n", suffix: "Write-Output $value" };
const agent = { prefix: "@agent-start", suffix: "@agent-end" };
const changed = { prefix: "shared prefix\r", suffix: "shared suffix\n" };

test("fragment pairs are independent by default", () => {
    const state = create();

    assert.equal(state.isShared(), false);
    assert.deepEqual(state.get("shell"), empty);
    assert.deepEqual(state.get("agent"), empty);

    state.set("shell", shell);

    assert.deepEqual(state.get("shell"), shell);
    assert.deepEqual(state.get("agent"), empty);
    assert.equal(state.hasConflict(), true);

    state.set("agent", agent);

    assert.deepEqual(state.get("shell"), shell);
    assert.deepEqual(state.get("agent"), agent);
});

test("input and output state stores are independent", () => {
    const input = create();
    const output = create();

    input.set("agent", agent);
    input.setShared("agent", true);

    assert.equal(input.isShared(), true);
    assert.equal(output.isShared(), false);
    assert.deepEqual(output.get("agent"), empty);

    output.set("agent", changed);

    assert.deepEqual(input.get("agent"), agent);
    assert.deepEqual(output.get("agent"), changed);
});

test("shared mode uses the active mode pair and preserves conflicting inactive values", () => {
    const state = create();

    state.set("shell", shell);
    state.set("agent", agent);
    state.setShared("agent", true);

    assert.deepEqual(state.get("shell"), agent);
    assert.deepEqual(state.get("agent"), agent);

    state.set("agent", changed);

    assert.deepEqual(state.get("shell"), changed);
    assert.deepEqual(state.get("agent"), changed);

    state.setShared("agent", false);

    assert.deepEqual(state.get("shell"), shell);
    assert.deepEqual(state.get("agent"), changed);
});

test("splitting shared values without parked conflicts copies the current pair to both modes", () => {
    const state = create();

    state.setShared("shell", true);
    state.set("agent", changed);
    state.setShared("agent", false);

    assert.deepEqual(state.get("shell"), changed);
    assert.deepEqual(state.get("agent"), changed);

    state.set("shell", shell);

    assert.deepEqual(state.get("agent"), changed);
});

test("splitting from the opposite mode restores that mode's inactive counterpart", () => {
    const state = create();

    state.set("shell", shell);
    state.set("agent", agent);
    state.setShared("agent", true);
    state.set("agent", changed);
    state.setShared("shell", false);

    assert.deepEqual(state.get("shell"), changed);
    assert.deepEqual(state.get("agent"), agent);
});

test("clearing one independent pair does not erase the other", () => {
    const state = create();

    state.set("shell", shell);
    state.set("agent", agent);
    state.set("agent", empty);

    assert.deepEqual(state.get("shell"), shell);
    assert.deepEqual(state.get("agent"), empty);
});

test("returned and supplied pairs cannot mutate internal state", () => {
    const state = create();
    const supplied = { ...agent };

    state.set("agent", supplied);
    supplied.prefix = "modified";

    const returned = state.get("agent");

    returned.suffix = "modified";

    assert.deepEqual(state.get("agent"), agent);
});

test("invalid modes and non-text fragment values are rejected", () => {
    const state = create();

    assert.throws(() => state.get("other"), /Invalid fragment mode/);
    assert.throws(() => state.set("shell", { prefix: 1, suffix: "" }), TypeError);
    assert.throws(() => state.setShared("shell", "true"), TypeError);
});