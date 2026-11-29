const test = require("node:test");
const assert = require("node:assert/strict");

const { create, INTERVAL_MS } = require("../ui/output-render-controller");

function fixture() {
    let source = "";
    let view = "processed";
    let nextId = 0;
    let now = 0;

    const timers = new Map();
    const cancelled = [];
    const renders = [];

    const controller = create({
        render(preserveViewport) {
            renders.push({ source, view, preserveViewport, time: now });
        },
        schedule(callback, delay) {
            const id = ++nextId;

            timers.set(id, { callback, at: now + delay });

            return id;
        },
        cancel(id) {
            const timer = timers.get(id);

            if (timer) cancelled.push(timer.callback);

            timers.delete(id);
        }
    });

    function advance(ms) {
        const target = now + ms;

        while (true) {
            const next = [...timers.entries()]
                .filter(([, timer]) => timer.at <= target)
                .sort((a, b) => a[1].at - b[1].at)[0];

            if (!next) break;

            const [id, timer] = next;

            now = timer.at;
            timers.delete(id);
            timer.callback();
        }

        now = target;
    }

    return {
        controller, timers, cancelled, renders, advance,
        append(value) {
            source += value;
            controller.request();
        },
        replace(value) { source = value; },
        setView(value) { view = value; }
    };
}

test("A burst of output chunks produces only one scheduled render", () => {
    const f = fixture();

    for (let index = 0; index < 1000; index++) f.append("x");

    assert.equal(f.timers.size, 1);
    assert.equal(f.renders.length, 0);

    f.advance(INTERVAL_MS - 1);

    assert.equal(f.renders.length, 0);

    f.advance(1);

    assert.deepEqual(f.renders, [{
        source: "x".repeat(1000),
        view: "processed",
        preserveViewport: true,
        time: INTERVAL_MS
    }]);
});

test("Continuous streaming renders periodically instead of starving until idle", () => {
    const f = fixture();

    for (let index = 0; index < 30; index++) {
        f.append("x");
        f.advance(10);
    }

    assert.equal(f.renders.length, 2);
    assert.equal(f.renders[0].source.length, 15);
    assert.equal(f.renders[1].source.length, 30);

    assert.deepEqual(f.renders.map(item => item.time),
        [INTERVAL_MS, INTERVAL_MS * 2]);
});

test("Completing execution immediately flushes the latest partial stream", () => {
    const f = fixture();

    f.append("first");
    f.advance(20);
    f.append(" second");

    f.controller.flush();

    assert.equal(f.timers.size, 0);

    assert.deepEqual(f.renders, [{
        source: "first second",
        view: "processed",
        preserveViewport: true,
        time: 20
    }]);

    f.advance(INTERVAL_MS * 2);

    assert.equal(f.renders.length, 1);
});

test("Flushing without pending work does not repeat rendering", () => {
    const f = fixture();

    f.controller.flush();

    assert.equal(f.renders.length, 0);

    f.append("text");
    f.advance(INTERVAL_MS);

    f.controller.flush();
    f.controller.flush();

    assert.equal(f.renders.length, 1);
});

test("Changing output views immediately renders the selected representation", () => {
    const f = fixture();

    f.append("Processed text");
    f.setView("raw");
    f.replace("Raw text");

    f.controller.renderNow();

    assert.deepEqual(f.renders, [{
        source: "Raw text",
        view: "raw",
        preserveViewport: false,
        time: 0
    }]);

    f.advance(INTERVAL_MS * 2);

    assert.equal(f.renders.length, 1);
});

test("Loading history or clearing output cancels pending stream rendering", () => {
    const f = fixture();

    f.append("Old execution");
    f.replace("Historical output");

    f.controller.renderNow();

    f.replace("");
    f.controller.renderNow();

    f.advance(INTERVAL_MS * 2);

    assert.deepEqual(f.renders.map(item => item.source), [
        "Historical output", ""
    ]);
});

test("An already cancelled callback cannot render or cancel newer output", () => {
    const f = fixture();

    f.append("Old output");
    f.controller.renderNow();

    f.append(" New output");

    const [obsolete] = f.cancelled;

    obsolete();

    assert.equal(f.renders.length, 1);
    assert.equal(f.timers.size, 1);

    f.advance(INTERVAL_MS);

    assert.equal(f.renders.length, 2);
    assert.equal(f.renders.at(-1).source, "Old output New output");
});

test("Disposal prevents pending and future rendering", () => {
    const f = fixture();

    f.append("Pending output");
    f.controller.dispose();

    for (const callback of f.cancelled) callback();

    f.append(" More output");
    f.controller.flush();
    f.controller.renderNow();

    f.advance(INTERVAL_MS * 2);

    assert.equal(f.renders.length, 0);
    assert.equal(f.timers.size, 0);
});

test("Rendering reads the latest state instead of capturing the first chunk", () => {
    const f = fixture();

    f.append("Partial");
    f.replace("Latest complete snapshot");

    f.advance(INTERVAL_MS);

    assert.equal(f.renders[0].source, "Latest complete snapshot");
});

test("Streaming resumes normally after an immediate render", () => {
    const f = fixture();

    f.append("Initial");
    f.controller.renderNow();

    f.append(" continuation");
    f.advance(INTERVAL_MS);

    assert.deepEqual(f.renders.map(item => item.preserveViewport), [false, true]);
    assert.equal(f.renders.at(-1).source, "Initial continuation");
});