const test = require("node:test");
const assert = require("node:assert/strict");

const { searchInput, mapMatch, planInputReplacement } = require("../ui/workspace-find-source");
const { create } = require("../ui/workspace-find-session");

function successful(result) {
    assert.equal(result.ok, true, result.error);
    return result;
}

const parts = Object.freeze({
    prefix: "old prefix",
    raw: "old\r\nOLD\nbody",
    suffix: "old suffix"
});

test("Entire input remains the default search scope", () => {
    const implicit = successful(searchInput(parts, "old"));
    const explicit = successful(searchInput(parts, "old", { scope: "document" }));

    assert.equal(implicit.scope, "document");
    assert.equal(implicit.search.matches.length, 4);
    assert.deepEqual(implicit.search.matches, explicit.search.matches);
});

test("Each region scope searches only its own canonical text", () => {
    for (const [scope, count] of [["prefix", 1], ["raw", 2], ["suffix", 1]]) {
        const snapshot = successful(searchInput(parts, "old", { scope }));

        assert.equal(snapshot.scope, scope);
        assert.equal(snapshot.search.matches.length, count);

        for (let index = 0; index < count; index++) {
            const mapped = successful(mapMatch(snapshot, index));

            assert.equal(mapped.singleRegion, true);
            assert.equal(mapped.regions[0].region, scope);
        }
    }
});

test("Raw Replace all preserves matching prefix and suffix text", () => {
    const snapshot = successful(searchInput(parts, "old", { scope: "raw" }));
    const plan = successful(planInputReplacement(snapshot, "new"));

    assert.equal(plan.changedCount, 2);
    assert.equal(plan.region, "raw");
    assert.deepEqual(plan.parts, {
        prefix: "old prefix",
        raw: "new\r\nnew\nbody",
        suffix: "old suffix"
    });
    assert.equal(plan.proposedSource, "old prefix\nnew\r\nnew\nbody\nold suffix");
});

test("Scoped replacement offsets map to the exact physical region", () => {
    const snapshot = successful(searchInput(parts, "old", { scope: "suffix" }));
    const plan = successful(planInputReplacement(snapshot, "new", 0));

    assert.equal(plan.parts.prefix, parts.prefix);
    assert.equal(plan.parts.raw, parts.raw);
    assert.equal(plan.parts.suffix, "new suffix");

    const mapped = successful(mapMatch(snapshot, 0));

    assert.equal(snapshot.source.slice(mapped.sourceStart, mapped.sourceEnd), "old");
    assert.equal(mapped.regions[0].start, 0);
});

test("A region scope excludes implicit separators and partial CRLF boundaries", () => {
    const split = { prefix: "head\r", raw: "\nbody", suffix: "tail" };

    const whole = successful(searchInput(split, "\n"));

    assert.equal(whole.search.matches.length, 2);

    for (const scope of ["prefix", "raw", "suffix"]) {
        const snapshot = successful(searchInput(split, "\n", { scope }));

        assert.equal(snapshot.search.matches.length, 0);
    }

    const raw = successful(searchInput(split, "body", { scope: "raw" }));

    assert.equal(raw.search.matches.length, 1);

    const mapped = successful(mapMatch(raw, 0));

    assert.equal(mapped.regions[0].start, 1);
    assert.equal(mapped.regions[0].end, 5);

    const plan = successful(planInputReplacement(raw, "next"));

    assert.deepEqual(plan.parts, {
        prefix: "head\r", raw: "\nnext", suffix: "tail"
    });
});

test("Scoped replacements still reject changes to implicit boundaries", () => {
    const snapshot = successful(searchInput(
        { prefix: "head", raw: "body", suffix: "" },
        "head", { scope: "prefix" }
    ));

    const plan = planInputReplacement(snapshot, "");

    assert.equal(plan.ok, false);
    assert.match(plan.error, /input boundary/);
});

test("Empty and invalid scopes cannot produce unintended matches", () => {
    const snapshot = successful(searchInput(
        { prefix: "", raw: "old", suffix: "" },
        "old", { scope: "prefix" }
    ));

    assert.equal(snapshot.search.matches.length, 0);
    assert.equal(planInputReplacement(snapshot, "new").ok, false);

    assert.equal(searchInput(parts, "old", { scope: "unknown" }).ok, false);
});

test("Changing only the input scope invalidates the search snapshot", () => {
    const session = create();
    const target = { id: "input:agent", kind: "input", parts };

    const whole = session.update(target, "old");

    session.move(1);

    const scoped = session.update({ ...target, scope: "raw" }, "old");

    assert.notEqual(scoped.result, whole.result);
    assert.equal(scoped.count, 2);
    assert.equal(scoped.index, 0);
    assert.equal(scoped.result.scope, "raw");

    const unchanged = session.update({ ...target, scope: "raw" }, "old");

    assert.equal(unchanged.result, scoped.result);
});