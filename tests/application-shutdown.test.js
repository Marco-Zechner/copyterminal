const test = require("node:test");
const assert = require("node:assert/strict");

const {
    createApplicationShutdown, SHUTDOWN_TIMEOUT_MS
} = require("../application-shutdown");

function fixture({ active = true, stopAction = null } = {}) {
    let running = active;
    let stops = 0;
    let quits = 0;
    let nextTimer = 0;

    const warnings = [];
    const timers = new Map();

    const controller = createApplicationShutdown({
        isActive: () => running,
        stop() {
            stops++;
            return stopAction ? stopAction() : { ok: true };
        },
        quit() {
            quits++;
        },
        onWarning(message) {
            warnings.push(message);
        },
        schedule(callback, delay) {
            assert.equal(delay, SHUTDOWN_TIMEOUT_MS);

            const id = ++nextTimer;

            timers.set(id, callback);

            return id;
        },
        cancel(id) {
            timers.delete(id);
        }
    });

    function request() {
        let prevented = false;

        const allowed = controller.request({
            preventDefault() {
                prevented = true;
            }
        });

        return { allowed, prevented };
    }

    function expire() {
        for (const [id, callback] of Array.from(timers)) {
            timers.delete(id);
            callback();
        }
    }

    return {
        controller, request, expire, warnings, timers,
        setActive: value => { running = value; },
        stops: () => stops,
        quits: () => quits
    };
}

test("An idle application can quit immediately", () => {
    const f = fixture({ active: false });

    assert.deepEqual(f.request(), {
        allowed: true, prevented: false
    });

    assert.equal(f.stops(), 0);
    assert.equal(f.quits(), 0);
    assert.equal(f.timers.size, 0);
});

test("An active execution delays shutdown and requests cancellation", () => {
    const f = fixture();

    assert.deepEqual(f.request(), {
        allowed: false, prevented: true
    });

    assert.equal(f.stops(), 1);
    assert.equal(f.quits(), 0);
    assert.equal(f.controller.isClosing(), true);
    assert.equal(f.controller.isPending(), true);
    assert.equal(f.timers.size, 1);
});

test("Repeated close and quit requests do not start duplicate cancellation", () => {
    const f = fixture();

    f.request();
    f.request();
    f.request();

    assert.equal(f.stops(), 1);
    assert.equal(f.quits(), 0);
    assert.equal(f.timers.size, 1);
});

test("Execution settlement permits exactly one subsequent quit", () => {
    const f = fixture();

    f.request();

    assert.equal(f.controller.settled(), false);
    assert.equal(f.quits(), 0);

    f.setActive(false);

    assert.equal(f.controller.settled(), true);
    assert.equal(f.quits(), 1);
    assert.equal(f.timers.size, 0);

    assert.deepEqual(f.request(), {
        allowed: true, prevented: false
    });

    assert.equal(f.controller.settled(), false);
    assert.equal(f.quits(), 1);
    assert.deepEqual(f.warnings, []);
});

test("Shutdown timeout keeps an unsettled execution alive", () => {
    const f = fixture();

    f.request();
    f.expire();

    assert.equal(f.quits(), 0);
    assert.equal(f.stops(), 1);
    assert.equal(f.controller.isPending(), false);
    assert.equal(f.controller.isClosing(), false);

    assert.equal(f.warnings.length, 1);
    assert.match(f.warnings[0], /remains open/);

    f.setActive(false);

    // Timing out cancels the close request. A later execution
    // completion must not unexpectedly close the application.
    assert.equal(f.controller.settled(), false);
    assert.equal(f.quits(), 0);

    assert.deepEqual(f.request(), {
        allowed: true, prevented: false
    });
});

test("A user can retry closing after the grace period expires", () => {
    const f = fixture();

    f.request();
    f.expire();

    assert.equal(f.controller.isPending(), false);

    f.request();

    assert.equal(f.stops(), 2);
    assert.equal(f.controller.isPending(), true);

    f.setActive(false);
    f.controller.settled();

    assert.equal(f.quits(), 1);
});

test("An explicit cancellation failure does not close the application", () => {
    const f = fixture({
        stopAction: () => ({ ok: false, error: "Cancellation rejected" })
    });

    f.request();

    assert.equal(f.quits(), 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.controller.isClosing(), false);
    assert.match(f.warnings[0], /Cancellation rejected/);
});

test("A thrown cancellation error leaves the application accessible", () => {
    const f = fixture({
        stopAction() {
            throw new Error("Cancellation unavailable");
        }
    });

    f.request();

    assert.equal(f.quits(), 0);
    assert.equal(f.timers.size, 0);
    assert.equal(f.controller.isClosing(), false);
    assert.match(f.warnings[0], /Cancellation unavailable/);
});

test("Synchronous execution settlement during cancellation is supported", () => {
    let f;

    f = fixture({
        stopAction() {
            f.setActive(false);
            f.controller.settled();

            return { ok: true };
        }
    });

    f.request();

    assert.equal(f.quits(), 1);
    assert.equal(f.stops(), 1);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.warnings, []);
});

test("Execution settlement detected at the timeout boundary permits shutdown", () => {
    const f = fixture();

    f.request();
    f.setActive(false);
    f.expire();

    assert.equal(f.quits(), 1);
    assert.deepEqual(f.warnings, []);
});

test("Independent application shutdown controllers cannot affect each other", () => {
    const first = fixture();
    const second = fixture();

    first.request();

    assert.equal(first.stops(), 1);
    assert.equal(second.stops(), 0);
    assert.equal(second.controller.isClosing(), false);

    first.setActive(false);
    first.controller.settled();

    assert.equal(first.quits(), 1);
    assert.equal(second.quits(), 0);
    assert.equal(second.warnings.length, 0);
});

test("A stale timeout callback cannot interrupt approved shutdown", () => {
    const f = fixture();

    f.request();

    const stale = Array.from(f.timers.values())[0];

    f.setActive(false);
    f.controller.settled();

    stale();

    assert.equal(f.quits(), 1);
    assert.deepEqual(f.warnings, []);
});