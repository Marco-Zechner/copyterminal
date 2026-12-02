const test = require("node:test");
const assert = require("node:assert/strict");

const { create } = require("../ui/fragment-state");

function pair(prefix = "", suffix = "") {
    return { prefix, suffix };
}

test("Fragment modifications advance the arrangement revision", () => {
    const fragments = create();
    const before = fragments.getRevision();

    fragments.set("agent", pair("prefix", "suffix"));

    assert.ok(fragments.getRevision() > before);
});

test("Restoring fragment text does not restore its previous revision", () => {
    const fragments = create();

    fragments.set("agent", pair("original", "suffix"));

    const original = fragments.get("agent");
    const revision = fragments.getRevision();

    fragments.set("agent", pair("modified", "suffix"));
    fragments.set("agent", original);

    assert.deepEqual(fragments.get("agent"), original);
    assert.ok(fragments.getRevision() > revision);
});

test("Identical fragment assignments do not invalidate captures", () => {
    const fragments = create();

    fragments.set("agent", pair("prefix", "suffix"));

    const revision = fragments.getRevision();

    fragments.set("agent", pair("prefix", "suffix"));

    assert.equal(fragments.getRevision(), revision);
});

test("Reading fragments does not change the arrangement revision", () => {
    const fragments = create();
    const revision = fragments.getRevision();

    fragments.get("agent");
    fragments.get("shell");
    fragments.isShared();
    fragments.hasConflict();

    assert.equal(fragments.getRevision(), revision);
});

test("Enabling sharing invalidates the previous arrangement even with identical text", () => {
    const fragments = create();

    fragments.set("shell", pair("same", "suffix"));
    fragments.set("agent", pair("same", "suffix"));

    const revision = fragments.getRevision();
    const original = fragments.get("agent");

    fragments.setShared("agent", true);

    assert.equal(fragments.isShared(), true);
    assert.deepEqual(fragments.get("agent"), original);
    assert.ok(fragments.getRevision() > revision);
});

test("Sharing and unsharing cannot restore an old revision", () => {
    const fragments = create();
    const revision = fragments.getRevision();

    fragments.setShared("agent", true);
    fragments.setShared("agent", false);

    assert.equal(fragments.isShared(), false);
    assert.ok(fragments.getRevision() > revision);
});

test("Unchanged sharing settings preserve the revision", () => {
    const fragments = create();

    const initial = fragments.getRevision();

    fragments.setShared("agent", false);

    assert.equal(fragments.getRevision(), initial);

    fragments.setShared("agent", true);

    const shared = fragments.getRevision();

    fragments.setShared("agent", true);

    assert.equal(fragments.getRevision(), shared);
});

test("Shared Shell fragment edits invalidate the Agent arrangement revision", () => {
    const fragments = create();

    fragments.set("agent", pair("original", "suffix"));
    fragments.setShared("agent", true);

    const revision = fragments.getRevision();

    fragments.set("shell", pair("changed", "suffix"));

    assert.deepEqual(fragments.get("agent"), pair("changed", "suffix"));
    assert.ok(fragments.getRevision() > revision);
});

test("Invalid fragment operations do not change the revision", () => {
    const fragments = create();
    const revision = fragments.getRevision();

    assert.throws(() => fragments.set("unknown", pair()));
    assert.throws(() => fragments.set("agent", {}));
    assert.throws(() => fragments.setShared("agent", "true"));

    assert.equal(fragments.getRevision(), revision);
});

test("Independent fragment stores have independent revisions", () => {
    const first = create();
    const second = create();

    const revision = second.getRevision();

    first.set("agent", pair("changed"));

    assert.equal(second.getRevision(), revision);
    assert.deepEqual(second.get("agent"), pair());
});