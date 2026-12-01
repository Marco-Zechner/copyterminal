const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createProcessInput, MAX_INPUT_BYTES } = require("../shell/process-input");

function fixture(options = {}) {
    const child = new EventEmitter();
    const stdin = new EventEmitter();

    child.stdin = stdin;
    child.exitCode = null;
    child.signalCode = null;

    stdin.writable = true;
    stdin.destroyed = false;
    stdin.writableEnded = false;

    const writes = [];
    let callback = null;
    let endCount = 0;

    stdin.write = (value, encoding, complete) => {
        writes.push({ value, encoding });
        callback = complete;

        return false;
    };

    stdin.end = complete => {
        endCount++;
        stdin.writableEnded = true;
        callback = complete;
    };

    function complete(error) {
        assert.equal(typeof callback, "function");

        const current = callback;
        callback = null;

        current(error);
    }

    const controller = createProcessInput(child, options);

    return {
        child, stdin, controller, complete, writes,
        input: controller.capability,
        get endCount() { return endCount; }
    };
}

test("Input capability exposes immutable process-scoped operations", () => {
    const f = fixture();

    assert.equal(Object.isFrozen(f.input), true);
    assert.deepEqual(Object.keys(f.input).sort(), ["end", "send"]);
});

test("Input writes preserve exact UTF-8 text and line endings", async () => {
    const f = fixture();
    const value = "Grüße 🙂\r\n";

    const result = f.input.send(value);

    assert.deepEqual(f.writes, [{ value, encoding: "utf8" }]);

    f.complete();

    assert.deepEqual(await result, { ok: true });
});

test("Accepted lines notify output before asynchronous write acknowledgement", async () => {
    const notifications = [];

    const f = fixture({
        onLineSubmitted: (...args) => notifications.push(args)
    });

    const pending = f.input.send("private answer\r\n");

    // The write is pending, but its submission boundary is already known.
    assert.deepEqual(notifications, [[]]);
    assert.deepEqual(f.writes, [{ value: "private answer\r\n", encoding: "utf8" }]);

    f.complete();

    assert.equal((await pending).ok, true);
    assert.deepEqual(notifications, [[]]);
});

test("Input content is reported only when recording is explicitly enabled", async () => {
    const notifications = [];
    const f = fixture({ onLineSubmitted: (...args) => notifications.push(args) });

    const recorded = f.input.send("19\r\n", true);

    assert.deepEqual(notifications, [["19\r\n"]]);

    f.complete();

    assert.equal((await recorded).ok, true);

    const privateInput = f.input.send("private-answer\r\n", false);

    assert.deepEqual(notifications, [["19\r\n"], []]);

    f.complete();

    assert.equal((await privateInput).ok, true);
    assert.deepEqual(f.writes.map(write => write.value), ["19\r\n", "private-answer\r\n"]);
    assert.doesNotMatch(JSON.stringify(notifications), /private-answer/);
});

test("Rejected submissions, incomplete input and EOF do not notify line boundaries", async () => {
    let count = 0;
    const f = fixture({ onLineSubmitted: () => count++ });

    assert.equal((await f.input.send("")).ok, false);

    const pending = f.input.send("partial");

    assert.equal((await f.input.send("duplicate\r\n")).ok, false);

    f.complete();
    assert.equal((await pending).ok, true);

    const ending = f.input.end();
    f.complete();

    assert.equal((await ending).ok, true);
    assert.equal((await f.input.send("closed\r\n")).ok, false);
    assert.equal(count, 0);
});

test("Synchronous write rejection does not notify line boundaries", async () => {
    let count = 0;
    const f = fixture({ onLineSubmitted: () => count++ });

    f.stdin.write = () => { throw new Error("Write failed"); };

    assert.equal((await f.input.send("answer\r\n")).ok, false);
    assert.equal(count, 0);
});

test("Asynchronous write failure does not imply that the program consumed input", async () => {
    let count = 0;
    const f = fixture({ onLineSubmitted: () => count++ });

    const pending = f.input.send("answer\r\n");

    assert.equal(count, 1);

    f.complete(new Error("Broken pipe"));

    assert.equal((await pending).ok, false);
    assert.equal(count, 1);
    assert.equal((await f.input.send("again\r\n")).ok, false);
});

test("Multiple sequential input writes are supported", async () => {
    const f = fixture();

    for (const value of ["19\r\n", "23\r\n", "\r\n"]) {
        const pending = f.input.send(value);

        f.complete();

        assert.deepEqual(await pending, { ok: true });
    }

    assert.deepEqual(f.writes.map(write => write.value), ["19\r\n", "23\r\n", "\r\n"]);
});

test("Input rejects additional operations while a write is pending", async () => {
    const f = fixture();
    const pending = f.input.send("first");

    assert.match((await f.input.send("second")).error, /already pending/);
    assert.match((await f.input.end()).error, /already pending/);
    assert.equal(f.writes.length, 1);
    assert.equal(f.endCount, 0);

    f.complete();

    assert.equal((await pending).ok, true);
});

test("Input size is bounded by UTF-8 bytes rather than character count", async () => {
    const f = fixture();

    for (const value of [null, 42, "", "a".repeat(MAX_INPUT_BYTES + 1), "ä".repeat(MAX_INPUT_BYTES)]) {
        assert.equal((await f.input.send(value)).ok, false);
    }

    assert.equal(f.writes.length, 0);

    const accepted = f.input.send("a".repeat(MAX_INPUT_BYTES));

    f.complete();

    assert.equal((await accepted).ok, true);
});

test("Explicit EOF permanently closes the input capability", async () => {
    const f = fixture();
    const ending = f.input.end();

    assert.equal(f.endCount, 1);
    assert.equal((await f.input.send("too late")).ok, false);

    f.complete();

    assert.equal((await ending).ok, true);
    assert.equal((await f.input.send("too late")).ok, false);
    assert.equal((await f.input.end()).ok, false);
    assert.equal(f.endCount, 1);
});

test("Process exit invalidates pending writes and ignores late callbacks", async () => {
    const f = fixture();
    const pending = f.input.send("waiting");

    f.child.exitCode = 0;
    f.child.emit("exit", 0, null);

    assert.equal((await pending).ok, false);
    assert.equal((await f.input.send("too late")).ok, false);

    f.complete();

    assert.equal((await f.input.send("still closed")).ok, false);
});

test("Cancellation invalidates input without automatically sending EOF", async () => {
    const f = fixture();
    const pending = f.input.send("waiting");

    f.controller.invalidate("Cancelled.");

    assert.deepEqual(await pending, { ok: false, error: "Cancelled." });
    assert.equal(f.endCount, 0);
    assert.equal((await f.input.send("new data")).ok, false);

    f.complete();
});

test("An old capability cannot write into another process", async () => {
    const previous = fixture();
    const current = fixture();

    previous.child.emit("close");

    assert.equal((await previous.input.send("stale")).ok, false);
    assert.equal(current.writes.length, 0);

    const pending = current.input.send("current");

    current.complete();

    assert.equal((await pending).ok, true);
    assert.equal(previous.writes.length, 0);
});

test("Input stream errors resolve pending operations as failures", async () => {
    const f = fixture();
    const pending = f.input.send("waiting");

    f.stdin.emit("error", new Error("Broken pipe"));

    assert.deepEqual(await pending, { ok: false, error: "Broken pipe" });
    assert.equal((await f.input.send("later")).ok, false);

    f.complete();
});

test("Synchronous write exceptions are returned as failures", async () => {
    const f = fixture();

    f.stdin.write = () => { throw new Error("Write failed"); };

    assert.deepEqual(await f.input.send("data"), { ok: false, error: "Write failed" });
    assert.equal((await f.input.end()).ok, false);
});

test("Input is rejected if the process has already exited", async () => {
    const f = fixture();

    f.child.exitCode = 0;

    assert.equal((await f.input.send("late")).ok, false);
    assert.equal((await f.input.end()).ok, false);
    assert.equal(f.writes.length, 0);
    assert.equal(f.endCount, 0);
});