const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { LIMITS, findMatches, planReplacement } = require("../ui/workspace-find");

function ranges(result) {
    assert.equal(result.ok, true, result.error);
    return result.matches.map(({ start, end }) => [start, end]);
}

test("Find returns every nonoverlapping literal occurrence", () => {
    const result = findMatches("one two one three one", "one");

    assert.deepEqual(ranges(result), [[0, 3], [8, 11], [18, 21]]);
    assert.equal(result.complete, true);
});

test("Empty searches do not create zero-length matches", () => {
    assert.deepEqual(ranges(findMatches("abc", "")), []);
    assert.deepEqual(ranges(findMatches("", "")), []);
    assert.deepEqual(ranges(findMatches("", "abc")), []);
});

test("Spaces, quotes, backslashes and regex punctuation are literal", () => {
    const query = '  "C:\\Dev\\a+b[0](x)" .*? $^{}|  ';
    const source = `before${query}middle${query}after`;

    assert.deepEqual(ranges(findMatches(source, query)), [
        [6, 6 + query.length],
        [12 + query.length, 12 + query.length * 2]
    ]);

    assert.deepEqual(ranges(findMatches("abc xyz", ".*")), []);
    assert.deepEqual(ranges(findMatches("[", "[")), [[0, 1]]);
});

test("Case sensitivity is explicit", () => {
    const source = "alpha ALPHA Alpha";

    assert.deepEqual(ranges(findMatches(source, "alpha")), [[0, 5], [6, 11], [12, 17]]);

    assert.deepEqual(ranges(findMatches(source, "alpha", {
        caseSensitive: true
    })), [[0, 5]]);
});

test("Unicode matching preserves UTF-16 offsets", () => {
    const source = "x😀x😀";

    assert.deepEqual(ranges(findMatches(source, "😀")), [[1, 3], [4, 6]]);

    assert.deepEqual(ranges(findMatches(source, "\ud83d")), []);

    assert.deepEqual(ranges(findMatches("İa", "a")), [[1, 2]]);

    assert.deepEqual(ranges(findMatches("Σ σ ς", "σ")), [[0, 1], [2, 3], [4, 5]]);
});

test("Supplementary Unicode letters support case-insensitive matching", () => {
    const upper = "\u{10400}";
    const lower = "\u{10428}";

    assert.deepEqual(ranges(findMatches(`${upper} ${lower}`, lower)), [[0, 2], [3, 5]]);

    assert.deepEqual(ranges(findMatches(`${upper} ${lower}`, lower, {
        caseSensitive: true
    })), [[3, 5]]);
});

test("Matching does not normalize or otherwise change the supplied source", () => {
    const source = "a\r\nb\na\rb";

    assert.deepEqual(ranges(findMatches(source, "\r\n")), [[1, 3]]);
    assert.deepEqual(ranges(findMatches(source, "a\nb")), []);

    assert.equal(findMatches(source, "b").source, source);
});

test("Overlapping occurrences are not selected twice", () => {
    assert.deepEqual(ranges(findMatches("aaaaa", "aa")), [[0, 2], [2, 4]]);

    const plan = planReplacement(findMatches("aaaaa", "aa"), "b");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "bba");
    assert.equal(plan.changedCount, 2);
});

test("Replace current modifies only the selected occurrence", () => {
    const source = "old old old";
    const snapshot = findMatches(source, "old");
    const plan = planReplacement(snapshot, "new", 1);

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.originalSource, source);
    assert.equal(plan.proposedSource, "old new old");
    assert.equal(plan.changedCount, 1);

    assert.deepEqual(plan.edits, [{ start: 4, end: 7, replacement: "new" }]);

    assert.equal(snapshot.source, source);
    assert.equal(snapshot.matches.length, 3);
});

test("Replace all uses the original occurrence set exactly once", () => {
    const plan = planReplacement(findMatches("a a a", "a"), "aa");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "aa aa aa");
    assert.equal(plan.matchedCount, 3);
    assert.equal(plan.changedCount, 3);
});

test("Replacement text does not interpret dollar or backslash expressions", () => {
    const replacement = "$& $1 $$ $` $' \\n";

    const plan = planReplacement(findMatches("x x", "x"), replacement);

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, `${replacement} ${replacement}`);
});

test("Empty replacement deletes the selected matches", () => {
    const plan = planReplacement(findMatches("abXXcdXXef", "XX"), "");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "abcdef");
    assert.equal(plan.changedCount, 2);
});

test("Case-insensitive replacement preserves unmatched source", () => {
    const plan = planReplacement(findMatches("x\r\nAbC\nabc\rABC", "abc"), "new");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "x\r\nnew\nnew\rnew");
});

test("Identical replacement is a no-op", () => {
    const plan = planReplacement(findMatches("abc abc", "abc"), "abc");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.changed, false);
    assert.equal(plan.matchedCount, 2);
    assert.equal(plan.changedCount, 0);
    assert.equal(plan.proposedSource, "abc abc");
    assert.deepEqual(plan.edits, []);
});

test("Case normalization is not incorrectly classified as a no-op", () => {
    const plan = planReplacement(findMatches("ABC abc Abc", "abc"), "abc");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "abc abc abc");
    assert.equal(plan.matchedCount, 3);
    assert.equal(plan.changedCount, 2);
});

test("Search snapshot and match ranges cannot be modified", () => {
    const snapshot = findMatches("abc", "b");

    assert.equal(Object.isFrozen(snapshot), true);
    assert.equal(Object.isFrozen(snapshot.matches), true);
    assert.equal(Object.isFrozen(snapshot.matches[0]), true);

    assert.equal(planReplacement({ ...snapshot }, "x").ok, false);
});

test("Replacement rejects invalid indices and empty result sets", () => {
    const snapshot = findMatches("abc abc", "abc");

    for (const index of [-1, 2, 0.5, "1", NaN]) {
        assert.equal(planReplacement(snapshot, "x", index).ok, false);
    }

    assert.equal(planReplacement(findMatches("abc", "missing"), "x").ok, false);
    assert.equal(planReplacement(findMatches("abc", ""), "x").ok, false);
    assert.equal(planReplacement(snapshot, null).ok, false);
});

test("Document and query length limits are explicit", () => {
    assert.equal(findMatches(null, "a").ok, false);
    assert.equal(findMatches("abc", 42).ok, false);

    const oversizedQuery = "a".repeat(LIMITS.maxQueryLength + 1);
    const oversizedSource = "a".repeat(LIMITS.maxSourceLength + 1);

    assert.equal(findMatches("abc", oversizedQuery).ok, false);
    assert.equal(findMatches(oversizedSource, "a").ok, false);

    assert.deepEqual(ranges(findMatches(oversizedSource, "")), []);
});

test("Exactly reaching the match limit still permits Replace all", () => {
    const snapshot = findMatches("a".repeat(LIMITS.maxMatches), "a");

    assert.equal(snapshot.ok, true, snapshot.error);
    assert.equal(snapshot.matches.length, LIMITS.maxMatches);
    assert.equal(snapshot.complete, true);

    const plan = planReplacement(snapshot, "");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "");
});

test("Incomplete matching disables Replace all but permits a known occurrence", () => {
    const source = "a".repeat(LIMITS.maxMatches + 1);
    const snapshot = findMatches(source, "a");

    assert.equal(snapshot.ok, true, snapshot.error);
    assert.equal(snapshot.complete, false);
    assert.equal(snapshot.matches.length, LIMITS.maxMatches);

    assert.equal(planReplacement(snapshot, "b").ok, false);

    const plan = planReplacement(snapshot, "b", 0);

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "b" + source.slice(1));
});

test("Replacement size is checked before constructing the resulting source", () => {
    const snapshot = findMatches("aa", "a");
    const replacement = "x".repeat(Math.floor(LIMITS.maxSourceLength / 2) + 1);

    const plan = planReplacement(snapshot, replacement);

    assert.equal(plan.ok, false);
    assert.match(plan.error, /size limit/);
    assert.equal(snapshot.source, "aa");
});

test("Browser and Node expose the same matching engine", () => {
    const source = fs.readFileSync(path.join(__dirname, "../ui/workspace-find.js"), "utf8");
    const context = vm.createContext({ window: {} });

    vm.runInContext(source, context);

    const browser = context.window.WorkspaceFind;

    assert.equal(JSON.stringify(browser.LIMITS), JSON.stringify(LIMITS));

    const snapshot = browser.findMatches("foo FOO", "foo");
    const plan = browser.planReplacement(snapshot, "bar");

    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.proposedSource, "bar bar");
});