const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

const { snapshot, select, composeCopy, BEGIN, END } = require("../ui/reminder-context");

function entry(id, content, priority = 50) {
    return {
        id, detector: "native-file-tool", priority, cooldownRuns: 3,
        content, bytes: Buffer.byteLength(content),
        sha256: createHash("sha256").update(content).digest("hex"),
        trigger: {
            ordinal: 4, tool: "pwsh", operation: "write-text",
            suggestedTools: ["write", "replace"], reason: "A simple literal text write."
        }
    };
}

function fixture() {
    return snapshot({
        entries: [
            entry("first-reminder", "First reminder.\r\nGrüße 世界", 90),
            entry("second-reminder", "EXCLUDED_GUIDANCE", 50),
            entry("third-reminder", "Third reminder.", 10)
        ],
        diagnostics: [
            { code: "GUIDANCE_CHANGED", id: "second-reminder" },
            { code: "DETECTOR_FAILED", id: null }
        ],
        limited: true
    });
}

test("Selecting reminder context preserves order and exact retained guidance without mutating History", () => {
    const original = fixture();
    const before = JSON.stringify(original);

    const selected = select(original, ["second-reminder"]);

    assert.deepEqual(selected.entries.map(row => row.id), ["first-reminder", "third-reminder"]);
    assert.equal(selected.entries[0].content, "First reminder.\r\nGrüße 世界");
    assert.equal(selected.entries[0].sha256, original.entries[0].sha256);
    assert.deepEqual(selected.diagnostics, [{ code: "DETECTOR_FAILED", id: null }]);
    assert.equal(selected.limited, true);
    assert.ok(Object.isFrozen(selected));
    assert.ok(Object.isFrozen(selected.entries));
    assert.equal(JSON.stringify(original), before);

    for (const transcript of ["Raw\r\ntranscript\r", "Processed\ntranscript"]) {
        const copied = composeCopy(transcript, selected);

        assert.ok(copied.startsWith(transcript + BEGIN));
        assert.ok(copied.endsWith(END));
        assert.doesNotMatch(copied, /EXCLUDED_GUIDANCE|second-reminder/);

        const decoded = JSON.parse(copied.slice(transcript.length + BEGIN.length, -END.length));
        assert.deepEqual(decoded.entries, selected.entries);
    }

    assert.deepEqual(select(original), original);
    assert.equal(original.entries.length, 3);
});

test("Suppressing all reminders produces an unchanged transcript and reinclusion restores exact context", () => {
    const original = fixture();
    const excluded = original.entries.map(row => row.id);
    const selected = select(original, excluded);

    assert.deepEqual(selected.entries, []);
    assert.equal(composeCopy("original\r\noutput", selected), "original\r\noutput");
    assert.equal(composeCopy("", selected), "");

    const restored = select(original, []);

    assert.equal(composeCopy("output", restored), composeCopy("output", original));
    assert.equal(select(null), null);
    assert.equal(composeCopy("output", select(null)), "output");
});

test("Invalid suppression selections are rejected without changing retained observations", () => {
    const original = fixture();

    for (const excluded of [
        null, "first-reminder",
        ["missing-reminder"], ["../outside"],
        ["first-reminder", "first-reminder"],
        ["first-reminder", "second-reminder", "third-reminder", "extra-reminder"],
        [42]
    ]) {
        assert.throws(() => select(original, excluded), /invalid contextual reminder selection/i);
    }

    assert.throws(() => select(null, ["first-reminder"]), /invalid contextual reminder selection/i);
    assert.equal(original.entries.length, 3);
});