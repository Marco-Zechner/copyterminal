const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeEditorText, sourceOffsetAt } = require("../ui/editor-source");

const {
    createOffsetMap, searchInput, mapRange, mapMatch, planInputReplacement
} = require("../ui/workspace-find-source");

function parts(raw, prefix = "", suffix = "") {
    return { prefix, raw, suffix };
}

function successful(result) {
    assert.equal(result.ok, true, result.error);
    return result;
}

test("Offset mapping agrees with the existing canonical editor implementation", () => {
    for (const source of ["", "abc", "\r\n", "\r\n\r\n", "a\r\nb\nc\rd",
        "😀\r\n😀\n\r😀", "\r\r\n\n\r\n"]) {
        const map = createOffsetMap(source);
        const view = normalizeEditorText(source);

        assert.equal(map.sourceLength, source.length);
        assert.equal(map.viewLength, view.length);

        for (let offset = 0; offset <= view.length; offset++) {
            const physical = map.sourceOffsetAt(offset);

            assert.equal(physical, sourceOffsetAt(source, offset));
            assert.equal(map.viewOffsetAt(physical), offset);
        }
    }
});

test("Every normalized offset remains exact across many mixed line endings", () => {
    const source = "a\r\n😀\nb\rc\r\n".repeat(200);
    const map = createOffsetMap(source);

    for (let offset = 0; offset <= map.viewLength; offset++) {
        assert.equal(map.sourceOffsetAt(offset), sourceOffsetAt(source, offset));
    }
});

test("Offset mapping rejects invalid ranges", () => {
    const map = createOffsetMap("a\r\nb");

    for (const offset of [-1, 0.5, NaN, Infinity, "1"]) {
        assert.throws(() => map.sourceOffsetAt(offset), RangeError);
        assert.throws(() => map.viewOffsetAt(offset), RangeError);
    }

    assert.throws(() => map.sourceOffsetAt(4), RangeError);
    assert.throws(() => map.viewOffsetAt(5), RangeError);
});

test("Physical CRLF interior has an explicit display offset", () => {
    const map = createOffsetMap("a\r\nb");

    assert.equal(map.viewOffsetAt(2), 2);
    assert.equal(map.viewOffsetAt(3), 2);
    assert.equal(map.sourceOffsetAt(2), 3);
});

test("Search includes prefix, raw and suffix in canonical order", () => {
    const result = successful(searchInput(
        parts("raw match", "prefix match", "suffix match"), "match"
    ));

    assert.equal(result.source, "prefix match\nraw match\nsuffix match");
    assert.equal(result.search.matches.length, 3);

    assert.deepEqual(
        result.search.matches.map((_, index) =>
            successful(mapMatch(result, index)).regions[0].region),
        ["prefix", "raw", "suffix"]
    );
});

test("Normalized multiline queries match all physical line-ending forms", () => {
    const result = successful(searchInput(
        parts("a\r\nb a\nb a\rb"), "a\r\nb"
    ));

    assert.equal(result.search.query, "a\nb");
    assert.equal(result.search.matches.length, 3);

    const physical = result.search.matches.map((_, index) => {
        const mapped = successful(mapMatch(result, index));
        return result.source.slice(mapped.sourceStart, mapped.sourceEnd);
    });

    assert.deepEqual(physical, ["a\r\nb", "a\nb", "a\rb"]);
});

test("Canonical and native selection ranges preserve Unicode coordinates", () => {
    const result = successful(searchInput(
        parts("x\r\n😀 y", "header\r\n"), "😀"
    ));

    const mapped = successful(mapMatch(result, 0));

    assert.deepEqual(mapped.regions, [{
        region: "raw",
        sourceStart: 3,
        sourceEnd: 5,
        start: 2,
        end: 4
    }]);

    assert.equal(result.source.slice(mapped.sourceStart, mapped.sourceEnd), "😀");
});

test("Matches spanning virtual separators map to both visible regions", () => {
    const result = successful(searchInput(parts("body", "head"), "head\nbody"));
    const mapped = successful(mapMatch(result, 0));

    assert.equal(mapped.singleRegion, false);
    assert.equal(mapped.includesVirtualSeparator, true);
    assert.equal(mapped.regions.length, 2);

    assert.deepEqual(mapped.regions.map(region =>
        [region.region, region.start, region.end]),
        [["prefix", 0, 4], ["raw", 0, 4]]
    );
});

test("A virtual separator alone has no native editor characters", () => {
    const result = successful(searchInput(parts("body", "head"), "\n"));
    const mapped = successful(mapMatch(result, 0));

    assert.equal(mapped.includesVirtualSeparator, true);
    assert.deepEqual(mapped.regions, []);
});

test("Physical CRLF spanning two editors is mapped without losing either region", () => {
    const result = successful(searchInput(parts("\nbody", "head\r"), "\n"));

    assert.equal(result.source, "head\r\nbody");
    assert.equal(result.search.matches.length, 1);

    const mapped = successful(mapMatch(result, 0));

    assert.equal(mapped.includesVirtualSeparator, false);
    assert.equal(mapped.singleRegion, false);

    assert.deepEqual(mapped.regions, [
        { region: "prefix", sourceStart: 4, sourceEnd: 5, start: 4, end: 5 },
        { region: "raw", sourceStart: 0, sourceEnd: 1, start: 0, end: 1 }
    ]);
});

test("Empty intermediate regions do not introduce extra separators", () => {
    const result = successful(searchInput(parts("", "head", "tail"), "tail"));

    assert.equal(result.source, "head\ntail");

    assert.equal(successful(mapMatch(result, 0)).regions[0].region, "suffix");
});

test("Input search snapshots preserve exact immutable source parts", () => {
    const original = parts("a\r\nb");
    const result = successful(searchInput(original, "b"));

    original.raw = "modified";

    assert.equal(result.parts.raw, "a\r\nb");
    assert.equal(Object.isFrozen(result.parts), true);

    assert.equal(mapMatch({ ...result }, 0).ok, false);
    assert.equal(planInputReplacement({ ...result }, "x").ok, false);
});

test("Invalid search arguments and match ranges fail explicitly", () => {
    assert.equal(searchInput({ raw: "abc" }, "a").ok, false);
    assert.equal(searchInput(parts("abc"), null).ok, false);
    assert.equal(searchInput(parts("abc"), "a", null).ok, false);

    const result = successful(searchInput(parts("abc"), "a"));

    assert.equal(mapMatch(result, -1).ok, false);
    assert.equal(mapMatch(result, 1).ok, false);
    assert.equal(mapRange(result, 1, 1).ok, false);
    assert.equal(mapRange(result, 1, 4).ok, false);
});

test("Replace current edits the intended physical occurrence only", () => {
    const result = successful(searchInput(
        parts("same\r\nsame\nsame", "before", "after"), "same"
    ));

    const plan = successful(planInputReplacement(result, "new", 1));

    assert.equal(plan.region, "raw");
    assert.equal(plan.originalRegionSource, "same\r\nsame\nsame");
    assert.equal(plan.proposedRegionSource, "same\r\nnew\nsame");
    assert.equal(plan.proposedSource, "before\nsame\r\nnew\nsame\nafter");
    assert.equal(plan.changedCount, 1);
});

test("Replace all retains unmatched mixed physical line endings", () => {
    const result = successful(searchInput(
        parts("A\r\nx\nA\rA", "prefix", "suffix"), "a"
    ));

    const plan = successful(planInputReplacement(result, "B"));

    assert.equal(plan.proposedRegionSource, "B\r\nx\nB\rB");
    assert.equal(plan.parts.prefix, "prefix");
    assert.equal(plan.parts.suffix, "suffix");
    assert.equal(plan.changedCount, 3);
});

test("Newly inserted multiline replacement follows the target region convention", () => {
    const result = successful(searchInput(parts("x\r\ny\nx"), "x"));
    const plan = successful(planInputReplacement(result, "a\nb"));

    assert.equal(plan.proposedRegionSource, "a\r\nb\r\ny\na\r\nb");
});

test("Identical normalized replacement preserves physical line endings", () => {
    const result = successful(searchInput(parts("a\r\nb"), "a\nb"));
    const plan = successful(planInputReplacement(result, "a\nb"));

    assert.equal(plan.changed, false);
    assert.equal(plan.proposedSource, "a\r\nb");
});

test("Prefix and suffix edits identify their actual target regions", () => {
    const result = successful(searchInput(
        parts("body", "prefix token", "suffix token"), "token"
    ));

    const prefix = successful(planInputReplacement(result, "new", 0));
    const suffix = successful(planInputReplacement(result, "new", 1));

    assert.equal(prefix.region, "prefix");
    assert.equal(prefix.parts.prefix, "prefix new");
    assert.equal(prefix.parts.suffix, "suffix token");

    assert.equal(suffix.region, "suffix");
    assert.equal(suffix.parts.prefix, "prefix token");
    assert.equal(suffix.parts.suffix, "suffix new");
});

test("Replace all spanning independent regions is rejected atomically", () => {
    const result = successful(searchInput(
        parts("old body", "old prefix", "old suffix"), "old"
    ));

    const plan = planInputReplacement(result, "new");

    assert.equal(plan.ok, false);
    assert.match(plan.error, /multiple independent input regions/);

    assert.deepEqual(result.parts, parts("old body", "old prefix", "old suffix"));
});

test("Replace current cannot modify a virtual separator", () => {
    const result = successful(searchInput(parts("body", "head"), "head\nbody"));

    const plan = planInputReplacement(result, "new", 0);

    assert.equal(plan.ok, false);
    assert.match(plan.error, /crosses input regions/);
});

test("Split physical CRLF cannot be partially replaced", () => {
    const result = successful(searchInput(parts("\nbody", "head\r"), "\n"));

    assert.equal(planInputReplacement(result, " ", 0).ok, false);
});

test("Replacement cannot silently remove an implicit region separator", () => {
    const result = successful(searchInput(parts("body", "head"), "head"));

    const plan = planInputReplacement(result, "", 0);

    assert.equal(plan.ok, false);
    assert.match(plan.error, /input boundary/);
});

test("Replacement cannot silently merge previously distinct physical endings", () => {
    const result = successful(searchInput(parts("a\rX\nb"), "X"));

    const plan = planInputReplacement(result, "", 0);

    assert.equal(plan.ok, false);
    assert.match(plan.error, /merge physical line endings/);
});

test("Ordinary deletion preserves unrelated characters and source regions", () => {
    const result = successful(searchInput(
        parts("aXXb\r\ncXXd", "prefix", "suffix"), "XX"
    ));

    const plan = successful(planInputReplacement(result, ""));

    assert.equal(plan.proposedRegionSource, "ab\r\ncd");
    assert.equal(plan.proposedSource, "prefix\nab\r\ncd\nsuffix");
});

test("No-op matches outside the edited region do not prevent case correction", () => {
    const result = successful(searchInput(
        parts("OLD body", "old prefix"), "old"
    ));

    const plan = successful(planInputReplacement(result, "old"));

    assert.equal(plan.region, "raw");
    assert.equal(plan.matchedCount, 2);
    assert.equal(plan.changedCount, 1);
    assert.equal(plan.parts.raw, "old body");
    assert.equal(plan.parts.prefix, "old prefix");
});