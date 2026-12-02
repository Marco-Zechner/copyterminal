const test = require("node:test");
const assert = require("node:assert/strict");

const { createSectionDeadline, MAX_SECTION_PAUSE_MS } = require("../agent/section-deadline");

function fixture(timeout = 1000, allowance = 500) {
    let time = 0;

    const clock = createSectionDeadline(timeout, {
        now: () => time,
        maxPauseMs: allowance
    });

    return {
        clock,
        advance: ms => { time += ms; }
    };
}

test("Ordinary deadlines count elapsed monotonic time", () => {
    const f = fixture();

    assert.equal(f.clock.deadline, 1000);

    f.advance(300);

    assert.equal(f.clock.remainingTime(), 700);
    assert.equal(f.clock.nextCheckDelay(), 700);

    f.advance(700);

    assert.equal(f.clock.remainingTime(), 0);
    assert.equal(f.clock.pause(), false);
});

test("Unlimited sections cannot acquire a timeout suspension", () => {
    const f = fixture(null);

    assert.deepEqual(f.clock.snapshot(), {
        finite: false,
        paused: false,
        remainingMs: Infinity,
        pauseRemainingMs: 0
    });

    assert.equal(f.clock.pause(), false);
    assert.equal(f.clock.resume(), false);
    assert.equal(f.clock.nextCheckDelay(), Infinity);

    f.advance(100000);

    assert.equal(f.clock.deadline, Infinity);
    assert.equal(f.clock.remainingTime(), Infinity);
});

test("Suspension preserves remaining execution time", () => {
    const f = fixture();

    f.advance(200);

    assert.equal(f.clock.pause(), true);
    assert.equal(f.clock.nextCheckDelay(), 500);

    f.advance(300);

    assert.deepEqual(f.clock.snapshot(), {
        finite: true,
        paused: true,
        remainingMs: 800,
        pauseRemainingMs: 200
    });

    assert.equal(f.clock.deadline, 1300);
    assert.equal(f.clock.nextCheckDelay(), 200);
});

test("Explicit resumption preserves both remaining execution time and pause allowance", () => {
    const f = fixture();

    f.advance(200);
    f.clock.pause();
    f.advance(300);

    assert.equal(f.clock.resume(), true);

    assert.deepEqual(f.clock.snapshot(), {
        finite: true,
        paused: false,
        remainingMs: 800,
        pauseRemainingMs: 200
    });

    f.advance(100);

    assert.equal(f.clock.remainingTime(), 700);
    assert.equal(f.clock.nextCheckDelay(), 700);
});

test("Repeated pause requests cannot reset the original suspension", () => {
    const f = fixture();

    assert.equal(f.clock.pause(), true);

    f.advance(100);

    assert.equal(f.clock.pause(), false);
    assert.equal(f.clock.snapshot().pauseRemainingMs, 400);

    f.advance(100);

    assert.equal(f.clock.resume(), true);
    assert.equal(f.clock.resume(), false);
    assert.equal(f.clock.snapshot().pauseRemainingMs, 300);
});

test("Pause allowance is cumulative across repeated suspensions", () => {
    const f = fixture();

    f.clock.pause();
    f.advance(300);
    f.clock.resume();

    f.advance(100);

    assert.equal(f.clock.pause(), true);

    f.advance(200);

    assert.deepEqual(f.clock.snapshot(), {
        finite: true,
        paused: false,
        remainingMs: 900,
        pauseRemainingMs: 0
    });

    assert.equal(f.clock.pause(), false);
    assert.equal(f.clock.resume(), false);
});

test("An exhausted pause allowance automatically resumes the deadline", () => {
    const f = fixture();

    f.advance(200);
    f.clock.pause();

    f.advance(500);

    assert.equal(f.clock.snapshot().paused, false);
    assert.equal(f.clock.remainingTime(), 800);
    assert.equal(f.clock.deadline, 1500);
    assert.equal(f.clock.nextCheckDelay(), 800);

    f.advance(800);

    assert.equal(f.clock.remainingTime(), 0);
    assert.equal(f.clock.pause(), false);
});

test("Delayed callbacks cannot extend a suspension beyond its allowance", () => {
    const f = fixture();

    f.advance(200);
    f.clock.pause();

    // Simulate an event-loop stall that exceeds the entire allowance.
    f.advance(900);

    assert.deepEqual(f.clock.snapshot(), {
        finite: true,
        paused: false,
        remainingMs: 400,
        pauseRemainingMs: 0
    });

    f.advance(500);

    assert.equal(f.clock.remainingTime(), 0);
    assert.equal(f.clock.resume(), false);
});

test("A paused deadline can expire during a long event-loop stall", () => {
    const f = fixture();

    f.clock.pause();
    f.advance(1600);

    assert.equal(f.clock.remainingTime(), 0);
    assert.equal(f.clock.snapshot().paused, false);
    assert.equal(f.clock.nextCheckDelay(), 0);
});

test("Independent sections have independent suspension allowances", () => {
    const first = fixture();
    const second = fixture();

    first.clock.pause();
    first.advance(500);

    assert.equal(first.clock.snapshot().pauseRemainingMs, 0);
    assert.equal(second.clock.snapshot().pauseRemainingMs, 500);
    assert.equal(second.clock.pause(), true);
});

test("Zero suspension allowance retains ordinary deadline behavior", () => {
    const f = fixture(1000, 0);

    assert.equal(f.clock.pause(), false);

    f.advance(1000);

    assert.equal(f.clock.remainingTime(), 0);
});

test("Default pause allowance is fifteen minutes", () => {
    const clock = createSectionDeadline(1000, { now: () => 0 });

    assert.equal(MAX_SECTION_PAUSE_MS, 900000);
    assert.equal(clock.snapshot().pauseRemainingMs, MAX_SECTION_PAUSE_MS);
});

test("Invalid deadline configuration is rejected", () => {
    for (const timeout of [0, -1, Infinity, NaN, 1.5, "1000"]) {
        assert.throws(() => createSectionDeadline(timeout), TypeError);
    }

    for (const maxPauseMs of [-1, Infinity, NaN, 1.5, "500"]) {
        assert.throws(() => createSectionDeadline(1000, { maxPauseMs }), TypeError);
    }
});