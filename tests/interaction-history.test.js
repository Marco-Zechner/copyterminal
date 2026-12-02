const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function element(tagName) {
    return {
        tagName,
        className: "",
        children: [],
        dataset: {},
        style: {},
        attributes: {},
        listeners: {},
        textContent: "",
        title: "",
        scrollTop: 0,
        scrollHeight: 0,
        open: false,

        append(...children) {
            for (const child of children) child.parent = this;
            this.children.push(...children);
        },

        replaceChildren(...children) {
            this.children = [];
            this.append(...children);
        },

        setAttribute(name, value) {
            this.attributes[name] = value;
        },

        addEventListener(name, callback) {
            this.listeners[name] = callback;
        },

        show() {
            assert.equal(this.tagName, "dialog");
            this.open = true;
        },

        close() {
            this.open = false;
            this.listeners.close?.();
        },

        remove() {
            if (this.parent) {
                this.parent.children = this.parent.children.filter(child => child !== this);
                this.parent = null;
            }
        }
    };
}

function fixture() {
    const list = element("div");
    const body = element("body");
    const copies = [];
    const loaded = [];
    const navigated = [];

    const window = {
        AgentProtocol: { INVOCATION_PREFIX: "~~:" },
        OutputModel: require("../ui/output-model"),
        AgentExecutionIdentity: require("../agent/execution-identity"),
        HistoryNavigation: require("../ui/history-navigation"),
        copyTerminal: {
            copy: async value => copies.push(value)
        }
    };

    const document = {
        body,
        getElementById: id => id === "historyList" ? list : null,
        createElement: element
    };

    const source = fs.readFileSync(path.join(__dirname, "../ui/history.js"), "utf8");

    vm.runInNewContext(source, { window, document });

    const history = window.RunHistory;

    history.init(entry => loaded.push(entry), (entry, node) => {
        navigated.push({ entry, node });
        return true;
    });

    return { history, list, body, copies, loaded, navigated };
}

function findAll(node, className) {
    const result = [];

    function visit(current) {
        if (current.className.split(/\s+/).includes(className)) result.push(current);

        for (const child of current.children) visit(child);
    }

    visit(node);

    return result;
}

function archived(id, overrides = {}) {
    return {
        id,
        mode: "agent",
        identity: {
            sectionId: "agent-section-1",
            toolId: "agent-tool-1",
            toolName: "pwsh",
            cwd: "C:/first"
        },
        transcript: "Number: 19\r\nResult: 19\r\n",
        omittedChars: 0,
        ...overrides
    };
}

function startAgent(f) {
    f.history.start({
        mode: "agent",
        cwd: "C:/first",
        input: [
            { type: "section", args: { title: "First section" } },
            { type: "pwsh", value: "First script" },
            { type: "exec", value: "Second script" }
        ]
    });
}

function startShell(f) {
    f.history.start({
        mode: "shell",
        cwd: "C:/shell",
        input: "Write-Output 'hello'"
    });
}

function shellArchive(id, overrides = {}) {
    return archived(id, {
        mode: "shell",
        identity: {
            toolName: "shell",
            cwd: "C:/shell"
        },
        ...overrides
    });
}

function buttons(f) {
    return findAll(f.list, "history-transcript-button");
}

function finish(f, sessions = [], omittedSessions = 0) {
    f.history.finish({
        code: 0, signal: null,
        interactionArchive: { sessions, omittedSessions }
    });
}

function openTranscript(f, button = buttons(f)[0]) {
    assert.ok(button, "Missing transcript button");
    button.listeners.click();

    const dialog = findAll(f.body, "history-transcript-viewer")[0];

    assert.ok(dialog?.open, "Transcript viewer did not open");

    return {
        dialog,
        output: findAll(dialog, "history-transcript-output")[0],
        identity: findAll(dialog, "history-transcript-identity")[0],
        notice: findAll(dialog, "history-transcript-notice")[0],
        copy: findAll(dialog, "history-transcript-actions")[0].children[0]
    };
}

test("Agent transcripts associate with their exact original tools", () => {
    const f = fixture();

    startAgent(f);

    const first = archived("first");
    const second = archived("second", {
        identity: {
            sectionId: "agent-section-1",
            toolId: "agent-tool-2",
            toolName: "exec",
            cwd: "C:/second"
        },
        transcript: "Second answer\r\n"
    });

    finish(f, [first, second]);

    const retained = buttons(f);

    assert.equal(retained.length, 2);

    assert.deepEqual(retained.map(button => button.dataset.historyTranscriptOrigin),
        ["agent-tool-1", "agent-tool-2"]);

    const viewer = openTranscript(f, retained[1]);

    assert.equal(viewer.output.textContent, "Second answer\r\n");
    assert.match(viewer.identity.textContent, /Second script/);
    assert.match(viewer.identity.textContent, /Root: C:\/second/);
    assert.deepEqual(f.loaded, []);
    assert.deepEqual(f.navigated, []);
});

test("History retains Shell interaction without loading the execution", async () => {
    const f = fixture();

    startShell(f);

    const transcript = "Name: Marco\r\n<literal text>\r\n";

    finish(f, [shellArchive("shell", { transcript })]);

    const viewer = openTranscript(f);

    assert.equal(viewer.output.textContent, transcript);
    assert.match(viewer.identity.textContent, /Root: C:\/shell/);
    assert.equal(viewer.output.tagName, "pre");

    await viewer.copy.listeners.click();

    assert.deepEqual(f.copies, [transcript]);
    assert.equal(viewer.copy.textContent, "Copied");
    assert.deepEqual(f.loaded, []);
    assert.deepEqual(f.navigated, []);
});

test("Archived transcripts are independent of Raw and Processed output", () => {
    const f = fixture();

    startAgent(f);

    // No ordinary output is retained in this History entry.
    finish(f, [archived("budget", {
        transcript: "Prompt: answer\r\n"
    })]);

    assert.equal(openTranscript(f).output.textContent, "Prompt: answer\r\n");
});

test("Malformed or mismatched identities cannot attach to unrelated tools", () => {
    const f = fixture();

    startAgent(f);

    finish(f, [
        archived("valid"),
        archived("wrong-mode", { mode: "shell" }),
        archived("wrong-section", {
            identity: {
                ...archived("x").identity,
                sectionId: "agent-section-99"
            }
        }),
        archived("wrong-tool", {
            identity: {
                ...archived("x").identity,
                toolId: "agent-tool-99"
            }
        }),
        archived("wrong-tool-type", {
            identity: {
                ...archived("x").identity,
                toolName: "exec"
            }
        }),
        archived("invalid-size", {
            transcript: "x".repeat(65537)
        }),
        archived("valid")
    ]);

    assert.equal(buttons(f).length, 1);

    assert.equal(findAll(f.list, "history-transcript-omission")[0].textContent,
        "6 interaction transcripts omitted");
});

test("Transcript and archive omission notices remain visible", () => {
    const f = fixture();

    startAgent(f);

    finish(f, [archived("truncated", {
        transcript: "Retained suffix",
        omittedChars: 1000
    })], 3);

    const viewer = openTranscript(f);

    assert.match(buttons(f)[0].textContent, /truncated/);
    assert.equal(viewer.notice.textContent,
        `${(1000).toLocaleString()} earlier transcript characters omitted.`);
    assert.match(findAll(f.list, "history-transcript-omission")[0].textContent,
        /3 interaction transcripts omitted/);
});

test("Ordinary executions do not display transcript controls", () => {
    const f = fixture();

    startShell(f);
    finish(f);

    assert.equal(buttons(f).length, 0);
});

test("An old transcript remains independent while a new run is active", () => {
    const f = fixture();

    startShell(f);
    finish(f, [shellArchive("old", { transcript: "OLD" })]);

    const old = buttons(f)[0];

    startAgent(f);

    const viewer = openTranscript(f, old);

    assert.equal(viewer.output.textContent, "OLD");

    finish(f, [archived("new", { transcript: "NEW" })]);

    assert.equal(viewer.output.textContent, "OLD");

    const next = buttons(f).find(button => button.dataset.historyTranscript === "new");
    const newViewer = openTranscript(f, next);

    assert.equal(newViewer.output.textContent, "NEW");
    assert.equal(findAll(f.body, "history-transcript-viewer").length, 1);
    assert.deepEqual(f.loaded, []);
    assert.deepEqual(f.navigated, []);
});

test("History eviction also closes an evicted run's transcript viewer", () => {
    const f = fixture();

    startShell(f);
    finish(f, [shellArchive("evicted")]);

    const staleButton = buttons(f)[0];

    openTranscript(f, staleButton);

    for (let i = 0; i < 6; i++) {
        startShell(f);
        finish(f);
    }

    assert.equal(findAll(f.body, "history-transcript-viewer").length, 0);

    staleButton.listeners.click();

    assert.equal(findAll(f.body, "history-transcript-viewer").length, 0);
    assert.equal(buttons(f).length, 0);
});

test("Historical transcript viewing does not expose process actions", () => {
    const f = fixture();

    startAgent(f);
    finish(f, [archived("read-only")]);

    const viewer = openTranscript(f);
    const tags = [];

    function visit(node) {
        tags.push(node.tagName);
        for (const child of node.children) visit(child);
    }

    visit(viewer.dialog);

    assert.equal(tags.filter(tag => tag === "button").length, 2);
    assert.equal(tags.includes("input"), false);
    assert.equal(tags.includes("textarea"), false);
    assert.equal(tags.includes("form"), false);

    viewer.dialog.close();

    assert.equal(findAll(f.body, "history-transcript-viewer").length, 0);
});

test("A completed transcript is detached from the supplied archive object", () => {
    const f = fixture();

    startAgent(f);

    const session = archived("original", {
        transcript: "Original text",
        capability: { send() {} }
    });

    finish(f, [session]);

    session.transcript = "Changed text";
    session.identity.cwd = "C:/changed";

    const viewer = openTranscript(f);

    assert.equal(viewer.output.textContent, "Original text");
    assert.match(viewer.identity.textContent, /Root: C:\/first/);
});

test("The structural exit marker separates an unfinished prompt", () => {
    const { createInteractionOutput } = require("../shell/interaction-output");

    const frames = [];
    const output = createInteractionOutput((text, metadata) => {
        frames.push({ text, metadata });
    });

    assert.equal(output.exitSeparator(), "");

    output.observe("Select option: ");

    assert.equal(output.exitSeparator(), "\r\n");

    // Calculating the separator must not emit or alter process output.
    assert.deepEqual(frames, []);

    output.lineSubmitted("5\r\n");

    assert.equal(output.exitSeparator(), "");
    assert.equal(frames[0].metadata.processedText, "5\r\n");

    output.observe("Finished\r\n");

    assert.equal(output.exitSeparator(), "");

    output.observe("Another prompt: \x1b[0m");

    assert.equal(output.exitSeparator(), "\r\n");
});