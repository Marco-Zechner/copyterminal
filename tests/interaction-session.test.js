const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");

const { createInteractionRun, MAX_TRANSCRIPT_CHARS, UPDATE_INTERVAL_MS } = require("../shell/interaction-session");
const { MAX_INPUT_BYTES } = require("../shell/process-input");

function fixture(t) {
    const owner = {};
    const events = [];
    const writes = [];

    let endCount = 0;
    let stopCount = 0;

    const run = createInteractionRun({
        owner,
        mode: "agent",
        cwd: "C:/initial",
        publish: event => events.push(event),
        stop: () => {
            stopCount++;
            return { ok: true };
        }
    });

    const capability = {
        send: async value => {
            writes.push(value);
            return { ok: true };
        },
        end: async () => {
            endCount++;
            return { ok: true };
        }
    };

    function attach(identity = {}, input = capability) {
        const observer = run.attach(input, identity);
        const id = events.at(-1).id;

        return {
            id,
            observer,
            operate: (action, value) => run.operate(owner, { id, action, value })
        };
    }

    t.after(() => run.finish());

    return {
        owner, events, writes, run, attach, capability,
        get endCount() { return endCount; },
        get stopCount() { return stopCount; }
    };
}

function deadlineFixture(t, timeout = 1000) {
    const f = fixture(t);
    const { createSectionDeadline } = require("../agent/section-deadline");

    let time = 0;

    const clock = createSectionDeadline(timeout, {
        now: () => time,
        maxPauseMs: 500
    });

    const capability = {
        ...f.capability,
        getDeadlineState: clock.snapshot,
        pauseDeadline() {
            return clock.pause()
                ? { ok: true, deadline: clock.snapshot() }
                : { ok: false, error: "Cannot pause" };
        },
        resumeDeadline() {
            return clock.resume()
                ? { ok: true, deadline: clock.snapshot() }
                : { ok: false, error: "Cannot resume" };
        },
        terminate: () => ({ ok: true })
    };

    return {
        ...f,
        clock,
        capability,
        advance: ms => { time += ms; }
    };
}

test("Deadline operations require the original session and sender", async t => {
    const f = deadlineFixture(t);
    const s = f.attach({}, f.capability);

    assert.equal(f.events.at(-1).deadline.finite, true);

    for (const action of ["deadline-state", "pause-deadline", "resume-deadline"]) {
        assert.equal((await f.run.operate({}, { id: s.id, action })).ok, false);
        assert.equal((await f.run.operate(f.owner, { id: "wrong", action })).ok, false);
    }

    assert.equal(f.clock.snapshot().paused, false);

    const paused = await s.operate("pause-deadline");

    assert.equal(paused.ok, true);
    assert.equal(paused.deadline.paused, true);
    assert.equal(f.events.at(-1).deadline.paused, true);

    f.advance(200);

    const read = await s.operate("deadline-state");

    assert.deepEqual(read.deadline, {
        finite: true,
        paused: true,
        remainingMs: 1000,
        pauseRemainingMs: 300
    });

    assert.equal((await s.operate("pause-deadline")).ok, false);
    assert.equal((await s.operate("resume-deadline")).ok, true);
    assert.equal(f.clock.snapshot().paused, false);
    assert.equal(f.clock.snapshot().pauseRemainingMs, 300);
});

test("Deadline reads report automatic resumption when the allowance expires", async t => {
    const f = deadlineFixture(t);
    const s = f.attach({}, f.capability);

    assert.equal((await s.operate("pause-deadline")).ok, true);

    f.advance(700);

    const result = await s.operate("deadline-state");

    assert.deepEqual(result.deadline, {
        finite: true,
        paused: false,
        remainingMs: 800,
        pauseRemainingMs: 0
    });

    assert.equal((await s.operate("pause-deadline")).ok, false);
});

test("Unlimited sessions do not expose timeout controls", async t => {
    const f = deadlineFixture(t, null);
    const s = f.attach({}, f.capability);

    assert.equal(f.events.at(-1).deadline, null);

    for (const action of ["deadline-state", "pause-deadline", "resume-deadline"]) {
        assert.equal((await s.operate(action)).ok, false);
    }

    assert.equal((await s.operate("send", "answer\r\n")).ok, true);
});

test("Sessions without deadline capabilities do not expose timeout controls", async t => {
    const f = fixture(t);
    const s = f.attach();

    assert.equal(f.events.at(-1).deadline, null);
    assert.equal((await s.operate("deadline-state")).ok, false);
    assert.equal((await s.operate("pause-deadline")).ok, false);
});

for (const closure of ["external", "end", "terminate", "close", "finish"]) {
    test(`Deadline suspension is released by ${closure} closure`, async t => {
        const f = deadlineFixture(t);
        const s = f.attach({}, f.capability);

        assert.equal((await s.operate("pause-deadline")).ok, true);

        f.advance(100);

        if (closure === "external") {
            s.observer.inputClosed("Input pipe closed.");
        } else if (closure === "close") {
            s.observer.close();
        } else if (closure === "finish") {
            f.run.finish();
        } else {
            assert.equal((await s.operate(closure)).ok, true);
        }

        assert.equal(f.clock.snapshot().paused, false);
        assert.equal(f.clock.snapshot().pauseRemainingMs, 400);
        assert.equal(f.events.at(-1).deadline, null);
        assert.equal((await s.operate("pause-deadline")).ok, false);

        if (closure === "close") {
            const next = f.attach({}, f.capability);

            assert.equal((await s.operate("pause-deadline")).ok, false);
            assert.equal((await s.operate("resume-deadline")).ok, false);
            assert.equal((await next.operate("pause-deadline")).ok, true);

            next.observer.close();
        }
    });
}

test("Interactive sessions publish original execution identity without exposing capabilities", t => {
    const f = fixture(t);

    const s = f.attach({
        sectionId: "section-1",
        toolId: "tool-2",
        toolName: "pwsh",
        cwd: "C:/switched"
    });

    const opened = f.events[0];

    assert.equal(opened.type, "open");
    assert.equal(opened.id, s.id);
    assert.equal(opened.mode, "agent");
    assert.equal(opened.cwd, "C:/initial");
    assert.deepEqual(opened.identity, {
        sectionId: "section-1",
        toolId: "tool-2",
        toolName: "pwsh",
        cwd: "C:/switched"
    });

    assert.equal(opened.active, true);
    assert.equal(opened.inputOpen, true);
    assert.equal(opened.transcript, "");
    assert.equal(Object.hasOwn(opened, "capability"), false);
});

test("Only the owning sender can send input, EOF or Stop", async t => {
    const f = fixture(t);
    const s = f.attach();

    for (const action of ["send", "end", "stop"]) {
        const denied = await f.run.operate({}, { id: s.id, action, value: "denied" });

        assert.equal(denied.ok, false);
        assert.match(denied.error, /own/);
    }

    assert.deepEqual(f.writes, []);
    assert.equal(f.endCount, 0);
    assert.equal(f.stopCount, 0);

    assert.deepEqual(await s.operate("send", "accepted\r\n"), { ok: true });
    assert.deepEqual(f.writes, ["accepted\r\n"]);
});

test("Session operations reject malformed requests and oversized input", async t => {
    const f = fixture(t);
    const s = f.attach();

    for (const request of [null, {}, { id: 1 }, { id: "wrong", action: "send" }]) {
        assert.equal((await f.run.operate(f.owner, request)).ok, false);
    }

    assert.equal((await s.operate("unknown")).ok, false);

    for (const value of [null, 1, "", "a".repeat(MAX_INPUT_BYTES + 1), "ä".repeat(MAX_INPUT_BYTES)]) {
        assert.equal((await s.operate("send", value)).ok, false);
    }

    assert.equal(f.writes.length, 0);
});

test("Output snapshots coalesce chunks and preserve partial prompts", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("First ");
    s.observer.output("question");
    s.observer.output("> ");

    assert.equal(f.events.length, 1);

    await sleep(UPDATE_INTERVAL_MS + 30);

    assert.equal(f.events.length, 2);
    assert.equal(f.events[1].type, "update");
    assert.equal(f.events[1].transcript, "First question> ");
    assert.equal(f.events[1].omittedChars, 0);
});

test("Transcripts retain a bounded suffix without splitting surrogate pairs", t => {
    const f = fixture(t);
    const s = f.attach();

    const tail = "a".repeat(MAX_TRANSCRIPT_CHARS - 1);
    const output = "🙂" + tail;

    s.observer.output(output);
    s.observer.close();

    const closed = f.events.at(-1);

    assert.equal(closed.type, "close");
    assert.equal(closed.transcript, tail);
    assert.equal(closed.omittedChars, 2);
    assert.equal(closed.active, false);
});

test("Submitted input is not automatically included in transcript events", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("Password: ");

    assert.deepEqual(await s.operate("send", "private-value\r\n"), { ok: true });

    s.observer.close();

    assert.deepEqual(f.writes, ["private-value\r\n"]);
    assert.equal(f.events.at(-1).transcript, "Password: ");
    assert.doesNotMatch(JSON.stringify(f.events), /private-value/);
});

test("Explicit local echo appears before the program's response", async t => {
    const f = fixture(t);

    let session;

    session = f.attach({}, {
        send: async value => {
            f.writes.push(value);
            session.observer.output("RESULT=42\r\n");
            return { ok: true };
        },
        end: async () => ({ ok: true })
    });

    session.observer.output("Enter number: ");

    const result = await f.run.operate(f.owner, {
        id: session.id, action: "send", value: "19\r\n", echo: true
    });

    assert.equal(result.ok, true);

    session.observer.close();

    assert.equal(f.events.at(-1).transcript, "Enter number: 19\r\nRESULT=42\r\n");
    assert.deepEqual(f.writes, ["19\r\n"]);
});

test("Disabled local echo does not expose submitted input", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("Password: ");

    const result = await f.run.operate(f.owner, {
        id: s.id, action: "send", value: "secret\r\n", echo: false
    });

    assert.equal(result.ok, true);

    s.observer.close();

    assert.equal(f.events.at(-1).transcript, "Password: ");
    assert.doesNotMatch(JSON.stringify(f.events), /secret/);
});

test("Failed locally echoed input is explicitly marked as unsuccessful", async t => {
    const f = fixture(t);

    const s = f.attach({}, {
        send: async () => ({ ok: false, error: "Write failed" }),
        end: async () => ({ ok: true })
    });

    s.observer.output("Question: ");

    const result = await f.run.operate(f.owner, {
        id: s.id, action: "send", value: "19\r\n", echo: true
    });

    assert.equal(result.ok, false);

    s.observer.close();

    assert.equal(f.events.at(-1).transcript,
        "Question: 19\r\n[Input delivery failed]\r\n");
});

test("Pending operations reject duplicate locally echoed submissions", async t => {
    const f = fixture(t);

    let resolveSend;

    const s = f.attach({}, {
        send: () => new Promise(resolve => { resolveSend = resolve; }),
        end: async () => ({ ok: true })
    });

    const first = f.run.operate(f.owner, {
        id: s.id, action: "send", value: "first\r\n", echo: true
    });

    const second = await f.run.operate(f.owner, {
        id: s.id, action: "send", value: "duplicate\r\n", echo: true
    });

    assert.equal(second.ok, false);
    assert.equal((await s.operate("end")).ok, false);

    resolveSend({ ok: true });

    assert.equal((await first).ok, true);

    s.observer.close();

    assert.equal(f.events.at(-1).transcript, "first\r\n");
});

test("Prompt detection publishes a session update without submitting input", async t => {
    const f = fixture(t);
    const s = f.attach();
    const { PROMPT_QUIET_MS } = require("../shell/prompt-detector");

    s.observer.output("Proceed (Y/");
    s.observer.output("n)? ");

    await sleep(PROMPT_QUIET_MS + 100);

    assert.equal(f.events.at(-1).promptReason, "confirmation");
    assert.equal(f.events.at(-1).active, true);
    assert.equal(f.events.at(-1).inputOpen, true);
    assert.deepEqual(f.writes, []);
    assert.equal(f.endCount, 0);
    assert.equal(f.stopCount, 0);
});

test("Locally echoed input cannot trigger prompt detection", async t => {
    const f = fixture(t);
    const s = f.attach();
    const { PROMPT_QUIET_MS } = require("../shell/prompt-detector");

    const result = await f.run.operate(f.owner, {
        id: s.id, action: "send", value: "Proceed (Y/n)?\r\n", echo: true
    });

    assert.equal(result.ok, true);

    await sleep(PROMPT_QUIET_MS + 100);

    assert.equal(f.events.at(-1).promptReason, null);
    assert.equal(f.events.at(-1).transcript, "Proceed (Y/n)?\r\n");
});

test("Closing a process cancels its pending prompt notification", async t => {
    const f = fixture(t);
    const s = f.attach();
    const { PROMPT_QUIET_MS } = require("../shell/prompt-detector");

    s.observer.output("First number: ");
    s.observer.close();

    const count = f.events.length;

    await sleep(PROMPT_QUIET_MS + 100);

    assert.equal(f.events.length, count);
    assert.equal(f.events.at(-1).type, "close");
    assert.equal(f.events.at(-1).promptReason, null);
});

test("Sessions forward the recording preference without changing submitted text", async t => {
    const f = fixture(t);
    const submissions = [];

    const s = f.attach({}, {
        send: async (value, echo) => {
            submissions.push({ value, echo });
            return { ok: true };
        },
        end: async () => ({ ok: true })
    });

    assert.equal((await f.run.operate(f.owner, {
        id: s.id, action: "send", value: "19\r\n", echo: true
    })).ok, true);

    assert.equal((await f.run.operate(f.owner, {
        id: s.id, action: "send", value: "private\r\n", echo: false
    })).ok, true);

    assert.equal((await s.operate("send", "default\r\n")).ok, true);

    assert.deepEqual(submissions, [
        { value: "19\r\n", echo: true },
        { value: "private\r\n", echo: false },
        { value: "default\r\n", echo: false }
    ]);

    s.observer.close();

    assert.equal(f.events.at(-1).transcript, "19\r\n");
});

test("EOF disables input without closing the active transcript", async t => {
    const f = fixture(t);
    const s = f.attach();

    assert.deepEqual(await s.operate("end"), { ok: true });

    assert.equal(f.endCount, 1);
    assert.equal(f.events.at(-1).active, true);
    assert.equal(f.events.at(-1).inputOpen, false);

    assert.equal((await s.operate("send", "late")).ok, false);
    assert.equal((await s.operate("end")).ok, false);

    s.observer.output("Completed after EOF");
    s.observer.close();

    assert.equal(f.events.at(-1).transcript, "Completed after EOF");
});

test("Stop remains available after EOF and uses the original execution callback", async t => {
    const f = fixture(t);
    const s = f.attach();

    await s.operate("end");

    assert.deepEqual(await s.operate("stop"), { ok: true });
    assert.equal(f.stopCount, 1);
});

test("External input closure immediately disables input operations", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.inputClosed("Broken pipe.");

    assert.equal(f.events.at(-1).inputOpen, false);
    assert.equal(f.events.at(-1).inputClosedReason, "Broken pipe.");
    assert.equal((await s.operate("send", "late")).ok, false);
    assert.equal(f.writes.length, 0);
});

test("Successive processes reject old identifiers and old observer events", async t => {
    const f = fixture(t);
    const first = f.attach();

    first.observer.output("first transcript");
    first.observer.close();

    const second = f.attach();

    assert.notEqual(first.id, second.id);

    first.observer.output("stale output");
    first.observer.inputClosed("stale reason");
    first.observer.close();

    for (const action of ["send", "end", "stop"]) {
        assert.equal((await first.operate(action, "stale")).ok, false);
    }

    assert.deepEqual(await second.operate("send", "current"), { ok: true });

    second.observer.close();

    assert.equal(f.events.at(-1).transcript, "");
    assert.equal(f.events.at(-1).id, second.id);
    assert.deepEqual(f.writes, ["current"]);
    assert.equal(f.stopCount, 0);
});

test("Input identities are unique across separate execution runs", async t => {
    const first = fixture(t);
    const second = fixture(t);

    const a = first.attach();
    const b = second.attach();

    assert.notEqual(a.id, b.id);

    const result = await second.run.operate(second.owner, {
        id: a.id, action: "send", value: "wrong run"
    });

    assert.equal(result.ok, false);
    assert.equal(second.writes.length, 0);
});

test("Late EOF completion cannot close input in a later process", async t => {
    const f = fixture(t);

    let resolveEnd;

    const a = f.attach({}, {
        send: async () => ({ ok: true }),
        end: () => new Promise(resolve => { resolveEnd = resolve; })
    });

    const pending = a.operate("end");

    a.observer.close();

    const b = f.attach();

    resolveEnd({ ok: true });

    assert.equal((await pending).ok, true);
    assert.equal(f.events.at(-1).id, b.id);
    assert.equal(f.events.at(-1).inputOpen, true);
    assert.equal((await b.operate("send", "current")).ok, true);
});

test("Finishing a run publishes the final transcript exactly once", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("Final partial output");

    f.run.finish();
    f.run.finish();

    assert.equal(f.events.filter(event => event.type === "close").length, 1);
    assert.equal(f.events.at(-1).transcript, "Final partial output");
    assert.equal((await s.operate("stop")).ok, false);
    assert.equal((await s.operate("send", "late")).ok, false);
    assert.throws(() => f.attach(), /finished/);
});

test("Two concurrent process attachments are rejected", t => {
    const f = fixture(t);

    f.attach();

    assert.throws(() => f.attach(), /already attached/);
});