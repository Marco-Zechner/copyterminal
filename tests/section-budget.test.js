const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createSectionBudget,
    SUMMARY_RESERVE
} = require("../agent/modules/text/section-budget");

function record(text, ending = "", kind = "content") {
    return { kind, text, ending, continued: false, final: true };
}

function fixture(maxOutputChars = null) {
    const groups = [];

    const budget = createSectionBudget({
        maxOutputChars,
        onGroup: group => groups.push(group)
    });

    function write(text, ending = "", kind = "content") {
        budget.writeGroup([record(text, ending, kind)]);
    }

    function text() {
        return groups.flat().map(value => value.text + value.ending).join("");
    }

    return { budget, groups, write, text };
}

test("unlimited section budgets forward all output without unnecessary summaries", () => {
    const f = fixture();

    f.write("first", "\r\n");
    f.write("[Generated marker]", "\n", "structural");
    f.write("last");

    const expected = "first\r\n[Generated marker]\nlast";

    assert.equal(f.text(), expected);

    const stats = f.budget.finish();

    assert.equal(f.text(), expected);
    assert.equal(stats.emittedChars, expected.length);
    assert.equal(stats.omittedChars, 0);
    assert.equal(stats.summaryChars, 0);
    assert.equal(stats.summaryMode, "none");
    assert.equal(f.budget.getBufferedChars(), 0);
});

test("sections that exactly fit their budget are not unnecessarily truncated", () => {
    for (const limit of [0, 1, 5, 50, SUMMARY_RESERVE, SUMMARY_RESERVE + 500]) {
        const f = fixture(limit);
        const source = "x".repeat(limit);

        f.write(source);

        const stats = f.budget.finish();

        assert.equal(f.text(), source);
        assert.equal(stats.emittedChars, limit);
        assert.equal(stats.omittedChars, 0);
        assert.equal(stats.summaryChars, 0);
        assert.equal(f.budget.getBufferedChars(), 0);
    }
});

test("pending output near the summary reservation is released if no limit is reached", () => {
    const limit = SUMMARY_RESERVE + 100;
    const f = fixture(limit);

    f.write("a".repeat(100));

    assert.equal(f.text().length, 100);

    f.write("b".repeat(50));

    assert.equal(f.text().length, 100);
    assert.equal(f.budget.getBufferedChars(), 50);

    f.write("c".repeat(20));

    const stats = f.budget.finish();

    assert.equal(f.text(), "a".repeat(100) + "b".repeat(50) + "c".repeat(20));
    assert.equal(stats.emittedChars, 170);
    assert.equal(stats.omittedChars, 0);
    assert.equal(stats.summaryMode, "none");
});

test("section budgets count output cumulatively including line endings and structural records", () => {
    const f = fixture(SUMMARY_RESERVE + 20);

    f.write("12345678", "\r\n");
    f.write("[HEADER]", "\r\n", "structural");

    const initial = f.text();

    assert.equal(initial.length, 20);

    f.write("x".repeat(1000), "\n");
    f.write("after", "\r\n");

    const stats = f.budget.finish();

    assert.equal(stats.omittedChars, 1001 + 7);
    assert.equal(stats.summaryMode, "full");
    assert.ok(f.text().startsWith(initial));
    assert.match(f.text(), /Additional output omitted: 1008 characters/);
    assert.equal(stats.emittedChars, f.text().length);
    assert.ok(stats.emittedChars <= SUMMARY_RESERVE + 20);
    assert.doesNotMatch(f.text(), /after/);
});

test("compression groups are emitted in full or omitted in full", () => {
    const limit = SUMMARY_RESERVE + 100;
    const f = fixture(limit);

    const group = [
        record('[COMMON_PREFIX count=2 prefix="shared/"]', "\n", "structural"),
        record("|" + "a".repeat(200), "\n"),
        record("|" + "b".repeat(200), "\n")
    ];

    const groupChars = group.map(value => value.text + value.ending).join("").length;

    f.write("first\n");
    f.budget.writeGroup(group);
    f.write("last\n");

    const stats = f.budget.finish();

    assert.equal(stats.omittedChars, groupChars + 5);
    assert.doesNotMatch(f.text(), /COMMON_PREFIX/);
    assert.doesNotMatch(f.text(), /\|a/);
    assert.doesNotMatch(f.text(), /\|b/);
    assert.doesNotMatch(f.text(), /last/);
    assert.ok(stats.emittedChars <= limit);
});

test("accepted atomic groups remain intact when held near the budget boundary", () => {
    const f = fixture(SUMMARY_RESERVE);

    const group = [
        record('[COMMON_PREFIX count=2 prefix="shared/"]', "\n", "structural"),
        record("|first", "\n"),
        record("|second", "\r\n")
    ];

    f.budget.writeGroup(group);

    assert.equal(f.groups.length, 0);

    const stats = f.budget.finish();

    assert.equal(f.groups.length, 1);
    assert.equal(f.groups[0], group);
    assert.equal(stats.omittedChars, 0);
});

test("tail groups are removed as necessary to fit one final summary", () => {
    const limit = SUMMARY_RESERVE + 40;
    const f = fixture(limit);

    f.write("a".repeat(40));

    for (let i = 0; i < 20; i++) {
        f.write(String(i).padStart(2, "0").repeat(5));
    }

    f.write("x".repeat(2000));

    const stats = f.budget.finish();

    const originalChars = 40 + 200 + 2000;
    const forwardedContent = stats.emittedChars - stats.summaryChars;

    assert.ok(stats.omittedChars > 2000);
    assert.equal(forwardedContent + stats.omittedChars, originalChars);
    assert.ok(stats.emittedChars <= limit);
    assert.equal(stats.summaryMode, "full");
    assert.equal((f.text().match(/\[SECTION OUTPUT SUMMARY\]/g) || []).length, 1);
    assert.equal(f.budget.getBufferedChars(), 0);
});

test("line truncation summaries are emitted even without a section budget", () => {
    const f = fixture();

    f.write("shortened output", "\n");

    const stats = f.budget.finish({
        truncatedLines: 3,
        omittedChars: 450,
        compactLines: 1
    });

    assert.equal(stats.omittedChars, 0);
    assert.equal(stats.truncatedLines, 3);
    assert.equal(stats.truncatedChars, 450);
    assert.equal(stats.compactLines, 1);
    assert.match(f.text(), /Additional output omitted: 0 characters/);
    assert.match(f.text(), /Lines truncated: 3/);
    assert.match(f.text(), /Characters omitted by line truncation: 450/);
    assert.match(f.text(), /Compact truncations: 1/);
});

test("line omission and section omission counters remain independent", () => {
    const limit = SUMMARY_RESERVE + 50;
    const f = fixture(limit);

    const transformed = "x".repeat(500);

    f.write(transformed);

    const stats = f.budget.finish({
        truncatedLines: 10,
        omittedChars: 2000,
        compactLines: 4
    });

    assert.equal(stats.omittedChars, transformed.length);
    assert.equal(stats.truncatedChars, 2000);
    assert.equal(stats.truncatedLines, 10);
    assert.equal(stats.compactLines, 4);
    assert.match(f.text(), /Additional output omitted: 500 characters/);
    assert.match(f.text(), /Characters omitted by line truncation: 2000/);
    assert.ok(stats.emittedChars <= limit);
});

test("compact summaries preserve exact counters when a full summary cannot fit", () => {
    const f = fixture(40);

    f.write("x".repeat(1000));

    const stats = f.budget.finish({
        truncatedLines: 3,
        omittedChars: 450,
        compactLines: 1
    });

    assert.equal(stats.summaryMode, "compact");
    assert.equal(f.text(), "\r\n[O=1000 L=3 C=450 M=1]\r\n");
    assert.equal(stats.omittedChars, 1000);
    assert.equal(stats.truncatedChars, 450);
    assert.ok(stats.emittedChars <= 40);
});

test("tiny and zero budgets never overflow and retain exact statistics", () => {
    for (let limit = 0; limit <= 16; limit++) {
        const f = fixture(limit);

        f.write("a".repeat(limit));
        f.write("b".repeat(1000));

        const stats = f.budget.finish({
            truncatedLines: 2,
            omittedChars: 90,
            compactLines: 2
        });

        assert.ok(f.text().length <= limit);
        assert.equal(stats.emittedChars, f.text().length);
        assert.equal(stats.truncatedLines, 2);
        assert.equal(stats.truncatedChars, 90);

        if (limit === 0) {
            assert.equal(f.text(), "");
            assert.equal(stats.summaryMode, "none");
            assert.equal(stats.omittedChars, 1000);
        } else {
            assert.equal(f.text(), "\u2026");
            assert.equal(stats.summaryMode, "indicator");
            assert.equal(stats.omittedChars, 1000 + limit);
        }
    }
});

test("every budget size respects the hard limit with exact transformed omission accounting", () => {
    const records = [
        record("first", "\r\n"),
        record("a".repeat(120), "\n"),
        record("[STRUCTURAL]", "\r\n", "structural"),
        record("b".repeat(300), "\n"),
        record("last")
    ];

    const originalChars = records.reduce(
        (total, value) => total + value.text.length + value.ending.length, 0
    );

    for (let limit = 0; limit <= originalChars + 200; limit++) {
        const f = fixture(limit);

        for (const value of records) {
            f.budget.writeGroup([value]);
        }

        const stats = f.budget.finish({
            truncatedLines: 2,
            omittedChars: 1234,
            compactLines: 1
        });

        assert.ok(f.text().length <= limit, `Budget ${limit}`);
        assert.equal(stats.emittedChars, f.text().length);

        assert.equal(
            stats.emittedChars - stats.summaryChars + stats.omittedChars,
            originalChars,
            `Accounting for budget ${limit}`
        );

        assert.equal(stats.truncatedChars, 1234);
        assert.equal(f.budget.getBufferedChars(), 0);
    }
});

test("large omitted streams do not accumulate additional buffered output", () => {
    const limit = SUMMARY_RESERVE + 500;
    const f = fixture(limit);
    const source = "x".repeat(100);

    for (let i = 0; i < 100; i++) {
        f.write(source);
    }

    const held = f.budget.getBufferedChars();

    for (let i = 0; i < 20000; i++) {
        f.write(source);
        assert.equal(f.budget.getBufferedChars(), held);
    }

    const stats = f.budget.finish();

    assert.equal(
        stats.emittedChars - stats.summaryChars + stats.omittedChars,
        20100 * source.length
    );

    assert.ok(stats.emittedChars <= limit);
    assert.equal(f.budget.getBufferedChars(), 0);
});

test("invalid budget configurations, output records and lifecycle operations fail explicitly", () => {
    assert.throws(() => createSectionBudget(), /callback/);

    for (const value of [-1, 1.5, Infinity, NaN, "100"]) {
        assert.throws(() => createSectionBudget({
            maxOutputChars: value,
            onGroup() {}
        }), /maxOutputChars/);
    }

    const f = fixture(100);

    for (const group of [null, [], [{}], [record("x", "", "invalid")]]) {
        assert.throws(() => f.budget.writeGroup(group), /group/i);
    }

    assert.throws(() => f.budget.finish({
        truncatedLines: -1,
        omittedChars: 0,
        compactLines: 0
    }), /statistic/);

    f.budget.finish();

    assert.throws(() => f.budget.finish(), /already finished/);
    assert.throws(() => f.write("late"), /already finished/);
});