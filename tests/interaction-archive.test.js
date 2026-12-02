const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");

const {
    createInteractionRun,
    MAX_ARCHIVED_SESSIONS,
    MAX_TRANSCRIPT_CHARS
} = require("../shell/interaction-session");

const { PROMPT_QUIET_MS } = require("../shell/prompt-detector");

function fixture(t, mode = "agent") {
    const owner = {};
    const events = [];
    const writes = [];

    let stops = 0;

    const run = createInteractionRun({
        owner, mode, cwd: "C:/initial",
        publish: event => events.push(event),
        stop: () => {
            stops++;
            return { ok: true };
        }
    });

    const capability = {
        send: async value => {
            writes.push(value);
            return { ok: true };
        },
        end: async () => ({ ok: true }),
        terminate: () => ({ ok: true })
    };

    function attach(identity = {}, input = capability) {
        const observer = run.attach(input, identity);
        const id = events.at(-1).id;

        return {
            id,
            observer,
            operate: (action, extra = {}) => run.operate(owner, { id, action, ...extra })
        };
    }

    t.after(() => run.finish());

    return {
        owner, events, writes, run, capability, attach,
        get stops() { return stops; }
    };
}

test("Ordinary Auto-mode processes are not archived", t => {
    const f = fixture(t);

    for (let i = 0; i < MAX_ARCHIVED_SESSIONS * 2; i++) {
        const s = f.attach();

        s.observer.output("Ordinary command output\r\n");
        s.observer.close();
    }

    assert.deepEqual(f.run.finish(), {
        sessions: [],
        omittedSessions: 0
    });
});

test("Detected prompts retain completed transcripts without submitted input", async t => {
    const f = fixture(t);
    const s = f.attach({
        sectionId: "section-1",
        toolId: "tool-1",
        toolName: "pwsh",
        cwd: "C:/switched"
    });

    s.observer.output("Proceed (Y/n)? ");

    await sleep(PROMPT_QUIET_MS + 100);

    assert.equal(f.events.at(-1).promptReason, "confirmation");

    s.observer.close();

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0].id, s.id);
    assert.equal(archive.sessions[0].transcript, "Proceed (Y/n)? ");
    assert.equal(archive.sessions[0].promptReason, "confirmation");

    assert.deepEqual(archive.sessions[0].identity, {
        sectionId: "section-1",
        toolId: "tool-1",
        toolName: "pwsh",
        cwd: "C:/switched"
    });

    assert.equal(archive.omittedSessions, 0);
});

test("Manual viewing retains unknown prompts without sending input", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("XYZ >>> ");

    assert.deepEqual(await s.operate("view"), { ok: true });
    assert.deepEqual(f.writes, []);
    assert.equal(f.stops, 0);

    s.observer.close();

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0].transcript, "XYZ >>> ");
    assert.equal(archive.sessions[0].promptReason, null);
});

test("Unauthorized and stale viewing requests cannot cause archive retention", async t => {
    const f = fixture(t);
    const first = f.attach();

    first.observer.output("Ordinary output");

    assert.equal((await f.run.operate({}, {
        id: first.id, action: "view"
    })).ok, false);

    first.observer.close();

    const second = f.attach();

    assert.equal((await first.operate("view")).ok, false);

    second.observer.close();

    assert.equal(f.run.finish().sessions.length, 0);
});

test("Recorded and private input remain distinct in completed archives", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("Number: ");

    assert.equal((await s.operate("send", {
        value: "19\r\n", echo: true
    })).ok, true);

    s.observer.output("Password: ");

    assert.equal((await s.operate("send", {
        value: "private-secret\r\n", echo: false
    })).ok, true);

    s.observer.output("Accepted\r\n");
    s.observer.close();

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0].transcript,
        "Number: 19\r\nPassword: Accepted\r\n");

    assert.deepEqual(f.writes, ["19\r\n", "private-secret\r\n"]);
    assert.doesNotMatch(JSON.stringify(archive), /private-secret/);
});

test("Unrecorded input still makes a session relevant without retaining its value", async t => {
    const f = fixture(t);
    const s = f.attach();

    assert.equal((await s.operate("send", {
        value: "private-secret\r\n", echo: false
    })).ok, true);

    s.observer.close();

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0].transcript, "");
    assert.doesNotMatch(JSON.stringify(archive), /private-secret/);
});

test("EOF retains an engaged session and subsequent process output", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("Waiting");

    assert.equal((await s.operate("end")).ok, true);

    s.observer.output("\r\nEOF received\r\n");
    s.observer.close();

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0].transcript,
        "Waiting\r\nEOF received\r\n");
});

test("Scoped termination retains the original interrupted process transcript", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("Waiting for input");

    assert.equal((await s.operate("terminate")).ok, true);

    s.observer.close();

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0].terminationRequested, true);
    assert.equal(archive.sessions[0].transcript, "Waiting for input");
});

test("Whole-run Stop retains the process transcript without reporting successful completion", async t => {
    const f = fixture(t);
    const s = f.attach();

    s.observer.output("Still working");

    assert.equal((await s.operate("stop")).ok, true);
    assert.equal(f.stops, 1);

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, 1);
    assert.equal(archive.sessions[0].transcript, "Still working");

    // Execution outcome belongs to the existing run/tool result.
    assert.equal(Object.hasOwn(archive.sessions[0], "status"), false);
});

test("Archive retention preserves distinct process identities and roots", async t => {
    const f = fixture(t);

    const first = f.attach({
        sectionId: "section-1",
        toolId: "tool-1",
        toolName: "pwsh",
        cwd: "C:/first"
    });

    await first.operate("view");
    first.observer.output("FIRST TRANSCRIPT");
    first.observer.close();

    const second = f.attach({
        sectionId: "section-2",
        toolId: "tool-2",
        toolName: "exec",
        cwd: "C:/second"
    });

    await second.operate("view");
    second.observer.output("SECOND TRANSCRIPT");
    second.observer.close();

    const archive = f.run.finish();

    assert.deepEqual(archive.sessions.map(s => s.id), [first.id, second.id]);

    assert.deepEqual(archive.sessions.map(s => s.identity.cwd),
        ["C:/first", "C:/second"]);

    assert.deepEqual(archive.sessions.map(s => s.transcript),
        ["FIRST TRANSCRIPT", "SECOND TRANSCRIPT"]);
});

test("Archive retains only the newest bounded number of relevant sessions", async t => {
    const f = fixture(t);

    for (let i = 0; i < MAX_ARCHIVED_SESSIONS + 3; i++) {
        const s = f.attach();

        await s.operate("view");

        s.observer.output(`TRANSCRIPT-${i}`);
        s.observer.close();
    }

    // Ordinary processes must not evict relevant transcripts.
    const ordinary = f.attach();

    ordinary.observer.output("Ordinary command");
    ordinary.observer.close();

    const archive = f.run.finish();

    assert.equal(archive.sessions.length, MAX_ARCHIVED_SESSIONS);
    assert.equal(archive.omittedSessions, 3);

    assert.equal(archive.sessions[0].transcript, "TRANSCRIPT-3");

    assert.equal(archive.sessions.at(-1).transcript,
        `TRANSCRIPT-${MAX_ARCHIVED_SESSIONS + 2}`);
});

test("Archived transcripts preserve truncation metadata and valid surrogate pairs", async t => {
    const f = fixture(t);
    const s = f.attach();

    await s.operate("view");

    s.observer.output("😀".repeat(MAX_TRANSCRIPT_CHARS));
    s.observer.output("X");
    s.observer.close();

    const archived = f.run.finish().sessions[0];

    assert.ok(archived.transcript.length <= MAX_TRANSCRIPT_CHARS);
    assert.ok(archived.omittedChars > 0);
    assert.ok(archived.transcript.endsWith("X"));

    const first = archived.transcript.charCodeAt(0);

    assert.ok(first < 0xDC00 || first > 0xDFFF);

    assert.equal(archived.transcript.length + archived.omittedChars,
        MAX_TRANSCRIPT_CHARS * 2 + 1);
});

test("Finished archives expose data only and cannot reacquire process capabilities", async t => {
    const f = fixture(t);
    const s = f.attach();

    await s.operate("view");
    s.observer.output("Recorded output");

    const archive = f.run.finish();

    assert.equal(Object.isFrozen(archive), true);
    assert.equal(Object.isFrozen(archive.sessions), true);
    assert.equal(Object.isFrozen(archive.sessions[0]), true);
    assert.equal(Object.isFrozen(archive.sessions[0].identity), true);

    for (const key of ["capability", "active", "inputOpen", "timer", "detector", "deadline"]) {
        assert.equal(Object.hasOwn(archive.sessions[0], key), false, key);
    }

    assert.deepEqual(JSON.parse(JSON.stringify(archive)), archive);

    for (const action of ["send", "end", "stop", "terminate", "view", "pause-deadline"]) {
        assert.equal((await s.operate(action, {
            value: "late input\r\n"
        })).ok, false);
    }

    s.observer.output("STALE OUTPUT");
    s.observer.close();

    assert.deepEqual(f.run.finish(), archive);
    assert.equal(archive.sessions[0].transcript, "Recorded output");
});

test("Run completion archives the active session exactly once", async t => {
    const f = fixture(t);
    const s = f.attach();

    await s.operate("view");

    s.observer.output("Active transcript");

    const first = f.run.finish();
    const second = f.run.finish();

    s.observer.close();

    assert.deepEqual(first, second);
    assert.deepEqual(f.run.finish(), first);
    assert.equal(first.sessions.length, 1);

    assert.equal(f.events.filter(event => event.type === "close").length, 1);
});

test("Separate execution runs have independent archives", async t => {
    const first = fixture(t);
    const second = fixture(t, "shell");

    const a = first.attach();
    const b = second.attach();

    await a.operate("view");
    await b.operate("view");

    a.observer.output("AGENT OUTPUT");
    b.observer.output("SHELL OUTPUT");

    const firstArchive = first.run.finish();
    const secondArchive = second.run.finish();

    assert.equal(firstArchive.sessions.length, 1);
    assert.equal(secondArchive.sessions.length, 1);

    assert.equal(firstArchive.sessions[0].mode, "agent");
    assert.equal(secondArchive.sessions[0].mode, "shell");

    assert.equal(firstArchive.sessions[0].transcript, "AGENT OUTPUT");
    assert.equal(secondArchive.sessions[0].transcript, "SHELL OUTPUT");

    assert.notEqual(firstArchive.sessions[0].id, secondArchive.sessions[0].id);
});