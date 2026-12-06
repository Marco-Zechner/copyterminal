const test = require("node:test");
const assert = require("node:assert/strict");

const { create, normalizeResult, DEBOUNCE_MS } = require("../ui/live-diagnostics");

const VALID = { ok: true, diagnostics: [], omitted: 0 };

function invalid(start = 0, end = 1) {
    return {
        ok: true,
        diagnostics: [{
            severity: "error", code: "TEST_ERROR",
            message: "Invalid source.", start, end
        }],
        omitted: 0
    };
}

function fixture() {
    let snapshot = { mode: "shell", source: "" };
    let nextTimer = 1;

    const timers = new Map();
    const calls = [];
    const renders = [];

    const controller = create({
        getSnapshot: () => snapshot,
        validate: (mode, source) => new Promise((resolve, reject) => {
            calls.push({ mode, source, resolve, reject });
        }),
        render: state => renders.push(state),
        schedule: (callback, delay) => {
            assert.equal(delay, DEBOUNCE_MS);

            const id = nextTimer++;

            timers.set(id, callback);

            return id;
        },
        cancel: id => timers.delete(id)
    });

    function edit(source, mode = snapshot.mode, refresh = true) {
        snapshot = { mode, source };

        if (refresh) controller.refresh();
    }

    function failSnapshot(error) {
        snapshot = { mode: snapshot.mode, source: null, error };
        controller.refresh();
    }

    function tick() {
        const callbacks = [...timers.values()];

        timers.clear();

        for (const callback of callbacks) callback();
    }

    async function resolve(index, result) {
        calls[index].resolve(result);
        await Promise.resolve();
        await Promise.resolve();
    }

    async function reject(index, error) {
        calls[index].reject(error);
        await Promise.resolve();
        await Promise.resolve();
    }

    return {
        controller, timers, calls, renders,
        edit, tick, resolve, reject, failSnapshot,
        last: () => renders.at(-1)
    };
}

test("Rapid edits debounce validation to a single final source snapshot", async () => {
    const f = fixture();

    f.edit("a");
    f.edit("ab");
    f.edit("abc");

    assert.equal(f.calls.length, 0);
    assert.equal(f.timers.size, 1);
    assert.equal(f.last().phase, "pending");

    f.tick();

    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].source, "abc");
    assert.equal(f.calls[0].mode, "shell");

    await f.resolve(0, VALID);

    assert.equal(f.last().phase, "complete");
    assert.deepEqual(f.last().result, VALID);
});

test("Refreshing unchanged input does not restart the debounce interval or parse again", async () => {
    const f = fixture();

    f.edit("unchanged");

    const timerId = [...f.timers.keys()][0];

    f.controller.refresh();
    f.controller.refresh();

    assert.deepEqual([...f.timers.keys()], [timerId]);

    f.tick();

    f.controller.refresh();

    assert.equal(f.calls.length, 1);
    assert.equal(f.timers.size, 0);

    await f.resolve(0, VALID);

    f.controller.refresh();
    f.tick();

    assert.equal(f.calls.length, 1);
    assert.equal(f.last().phase, "complete");
});

test("A source edit immediately removes the previous diagnostic result", async () => {
    const f = fixture();

    f.edit("invalid");
    f.tick();

    await f.resolve(0, invalid());

    assert.equal(f.last().result.diagnostics.length, 1);

    f.edit("corrected");

    assert.equal(f.last().phase, "pending");
    assert.equal(f.last().result, null);
    assert.equal(f.last().snapshot.source, "corrected");
});

test("An outdated response never replaces the pending diagnostic state", async () => {
    const f = fixture();

    f.edit("old");
    f.tick();

    f.edit("new");

    await f.resolve(0, invalid());

    assert.equal(f.last().phase, "pending");
    assert.equal(f.last().snapshot.source, "new");
    assert.equal(f.calls.length, 1);

    f.tick();

    assert.equal(f.calls.length, 2);

    await f.resolve(1, VALID);

    assert.equal(f.last().phase, "complete");
    assert.deepEqual(f.last().result, VALID);
});

test("Edits during an active request coalesce into the newest settled input", async () => {
    const f = fixture();

    f.edit("first");
    f.tick();

    f.edit("second");
    f.tick();

    f.edit("third");
    f.tick();

    f.edit("fourth");
    f.tick();

    assert.equal(f.calls.length, 1);

    await f.resolve(0, invalid());

    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].source, "fourth");
    assert.equal(f.last().phase, "pending");

    await f.resolve(1, VALID);

    assert.equal(f.last().phase, "complete");
    assert.equal(f.last().snapshot.source, "fourth");
});

test("Returning to an earlier source still invalidates its outstanding request", async () => {
    const f = fixture();

    f.edit("original");
    f.tick();

    f.edit("changed");
    f.edit("original");
    f.tick();

    await f.resolve(0, invalid());

    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].source, "original");
    assert.equal(f.last().phase, "pending");

    await f.resolve(1, VALID);

    assert.deepEqual(f.last().result, VALID);
});

test("Changing execution mode invalidates diagnostics even when source is identical", async () => {
    const f = fixture();

    f.edit("identical", "shell");
    f.tick();

    f.edit("identical", "agent");
    f.tick();

    await f.resolve(0, invalid());

    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].mode, "agent");
    assert.equal(f.last().phase, "pending");

    await f.resolve(1, VALID);

    assert.equal(f.last().snapshot.mode, "agent");
    assert.deepEqual(f.last().result, VALID);
});

test("Programmatic source changes without an input event reject stale results", async () => {
    const f = fixture();

    f.edit("original");
    f.tick();

    f.edit("programmatically changed", "shell", false);

    await f.resolve(0, invalid());

    assert.equal(f.last().phase, "pending");
    assert.equal(f.last().snapshot.source, "programmatically changed");

    f.tick();

    assert.equal(f.calls.length, 2);

    await f.resolve(1, VALID);

    assert.deepEqual(f.last().result, VALID);
});

test("Clearing the input cancels queued validation and ignores active results", async () => {
    const f = fixture();

    f.edit("first");
    f.tick();

    f.edit("queued");
    f.edit(" \r\n\t");

    assert.equal(f.last().phase, "idle");
    assert.equal(f.timers.size, 0);

    await f.resolve(0, invalid());

    assert.equal(f.calls.length, 1);
    assert.equal(f.last().phase, "idle");
    assert.deepEqual(f.last().result, VALID);
});

test("Unserializable rendered edits produce an unavailable result without parsing old source", async () => {
    const f = fixture();

    f.edit("old");
    f.tick();

    f.failSnapshot("Cannot serialize rendered edit.");

    assert.equal(f.last().phase, "unavailable");
    assert.match(f.last().result.error, /Cannot serialize/);

    await f.resolve(0, invalid());

    assert.equal(f.last().phase, "unavailable");
    assert.equal(f.calls.length, 1);
});

test("Validator failures are separate from syntax errors and do not prevent later validation", async () => {
    const f = fixture();

    f.edit("first");
    f.tick();

    await f.reject(0, new Error("Process failed."));

    assert.equal(f.last().phase, "unavailable");
    assert.match(f.last().result.error, /Process failed/);

    f.edit("second");
    f.tick();

    await f.resolve(1, VALID);

    assert.equal(f.last().phase, "complete");
    assert.deepEqual(f.last().result, VALID);
});

test("A stale rejected request cannot publish an unavailable state over newer input", async () => {
    const f = fixture();

    f.edit("first");
    f.tick();

    f.edit("second");
    f.tick();

    await f.reject(0, new Error("Old failure."));

    assert.equal(f.last().phase, "pending");
    assert.equal(f.calls.length, 2);

    await f.resolve(1, VALID);

    assert.equal(f.last().phase, "complete");
});

test("Disposal removes pending timers and prevents late result publication", async () => {
    const f = fixture();

    f.edit("first");
    f.tick();

    f.edit("queued");

    const renderCount = f.renders.length;

    f.controller.dispose();
    f.controller.dispose();

    assert.equal(f.timers.size, 0);
    assert.equal(f.controller.getState(), null);

    await f.resolve(0, invalid());

    f.edit("after disposal");
    f.tick();

    assert.equal(f.renders.length, renderCount);
    assert.equal(f.calls.length, 1);
});

test("Diagnostic normalization accepts warnings and zero-length UTF-16 ranges", () => {
    const result = normalizeResult({
        ok: true,
        diagnostics: [{
            severity: "warning", code: "UNKNOWN",
            message: "Unknown content.", start: 5, end: 5
        }],
        omitted: 2
    }, 5);

    assert.equal(result.ok, true);
    assert.equal(result.omitted, 2);
    assert.deepEqual(result.diagnostics[0], {
        severity: "warning", code: "UNKNOWN",
        message: "Unknown content.", start: 5, end: 5,
        incomplete: false
    });
});

test("Malformed diagnostic responses cannot create invalid editor ranges", () => {
    for (const response of [
        null,
        {},
        invalid(-1, 1),
        invalid(2, 1),
        invalid(0, 11),
        invalid(0.5, 1),
        { ok: true, diagnostics: [], omitted: -1 }
    ]) {
        assert.equal(normalizeResult(response, 10).ok, false);
    }

    assert.deepEqual(normalizeResult({
        ok: false, error: "Parser unavailable."
    }, 10), {
        ok: false, error: "Parser unavailable."
    });
});

test("Registry invalidation revalidates unchanged Agent source and removes obsolete diagnostics", async () => {
    const f = fixture();

    f.edit("unchanged Agent source", "agent");
    f.tick();

    await f.resolve(0, invalid());

    assert.equal(f.last().phase, "complete");
    assert.equal(f.last().result.diagnostics.length, 1);

    f.controller.refresh(true);

    assert.equal(f.last().phase, "pending");
    assert.equal(f.last().result, null);
    assert.equal(f.last().snapshot.source, "unchanged Agent source");

    f.tick();

    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].source, f.calls[0].source);

    await f.resolve(1, VALID);

    assert.equal(f.last().phase, "complete");
    assert.deepEqual(f.last().result, VALID);

    f.controller.refresh();
    f.tick();

    assert.equal(f.calls.length, 2);
});

test("A diagnostic response from an earlier registry cannot overwrite the refreshed state", async () => {
    const f = fixture();

    f.edit("identical Agent source", "agent");
    f.tick();

    f.controller.refresh(true);
    f.tick();

    assert.equal(f.calls.length, 1);
    assert.equal(f.last().phase, "pending");

    await f.resolve(0, invalid());

    assert.equal(f.calls.length, 2);
    assert.equal(f.last().phase, "pending");
    assert.equal(f.last().result, null);
    assert.equal(f.calls[1].source, f.calls[0].source);

    await f.resolve(1, VALID);

    assert.deepEqual(f.last().result, VALID);

    f.controller.refresh(true);
    f.controller.dispose();
    f.tick();

    assert.equal(f.calls.length, 2);
    assert.equal(f.controller.getState(), null);
});