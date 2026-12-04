const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const agent = require("../agent");
const { applyChanges } = require("../ui/agent-source");
const { attachPowerShellStreams } = require("../shell/powershell");

const fence = "```";
const body = ["A description.", "", "@agent-start", '~~:section title="Files"', "", '~~:write path="fixture.txt" overwrite=false', fence + "text", "First line", "Second line", "Third line", "Fourth line", fence, "", "", '~~:tree path="." all=true', "", "~~:echo hello", "@agent-end", "", "A footer."].join("\n");
const { projectSources } = require("../ui/highlight-projection");
const combine = parts => projectSources(parts).source;

test("parser preserves markers, text, whitespace and literal payloads", () => {
    for (const eol of ["\n", "\r\n"]) {
        const source = body.replace(/\n/g, eol);
        const result = agent.parse(source);
        assert.equal(result.ok, true);
        assert.equal(result.cleanedInput, source);
        assert.equal(result.modules[0].value, ["A description.", "", "@agent-start", ""].join(eol));
        assert.equal(result.modules.at(-1).value, ["@agent-end", "", "A footer."].join(eol));
        const write = result.modules.find(m => m.type === "write");
        assert.equal(write.value, ["First line", "Second line", "Third line", "Fourth line"].join(eol));
        assert.equal(write.value.split(/\r\n|\r|\n/).length, 4);
        for (const module of result.modules) assert.ok(source.slice(module.sourceStart, module.sourceEnd).length);
        assert.equal(combine(applyChanges({ prefix: "", raw: source, suffix: "" }, [])), source);
    }
    const literal = ["@agent-start", '~~:write path="a.txt"', fence, "C:\\folder\\", "", fence, "@agent-end"].join("\n");
    assert.equal(agent.parse(literal).modules.find(m => m.type === "write").value, "C:\\folder\\\n");
    assert.equal(agent.parse("~~:echo no markers").ok, false);
    assert.equal(agent.parse("@agent-start\n@agent-start\n@agent-end").ok, false);
});

test("editing one rendered tool changes only its source span", () => {
    const parts = { prefix: "Prefix text\n", raw: body, suffix: "\nSuffix text" };
    const parsed = agent.parse(combine(parts));
    const echo = parsed.modules.find(m => m.type === "echo");
    const tree = parsed.modules.find(m => m.type === "tree");
    const changed = applyChanges(parts, [{ original: echo, updated: { ...echo, value: "edited" } }, { original: tree, updated: { ...tree, args: { ...tree.args, depth: "2" } } }]);
    assert.equal(changed.prefix, parts.prefix);
    assert.equal(changed.suffix, parts.suffix);
    assert.equal(changed.raw, body.replace('~~:tree path="." all=true', '~~:tree path=. all=true depth=2').replace("~~:echo hello", "~~:echo edited"));
    assert.equal(agent.parse(combine(changed)).modules.find(m => m.type === "tree").args.all, "true");
    const write = parsed.modules.find(m => m.type === "write");
    const renamed = applyChanges(parts, [{ original: write, updated: { ...write, args: { ...write.args, path: "a b.txt" } } }]);
    assert.ok(renamed.raw.includes(fence + "text\nFirst line\nSecond line\nThird line\nFourth line\n" + fence));
    assert.equal(agent.parse(combine(renamed)).modules.find(m => m.type === "write").args.path, "a b.txt");
    const edited = applyChanges(parts, [{ original: write, updated: { ...write, value: "First line\nEdited\nThird line\nFourth line" } }]);
    assert.equal(agent.parse(combine(edited)).modules.find(m => m.type === "write").value.split("\n").length, 4);
    const nested = applyChanges(parts, [{ original: write, updated: { ...write, value: fence } }]);
    assert.equal(agent.parse(combine(nested)).modules.find(m => m.type === "write").value, fence);
});

test("rendered edits preserve editor boundaries with automatic separators", () => {
    const parts = {
        prefix: "@agent-start",
        raw: "~~:echo hello\n~~:echo world",
        suffix: "@agent-end"
    };

    const source = combine(parts);

    assert.equal(source, "@agent-start\n~~:echo hello\n~~:echo world\n@agent-end");

    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true);

    const echoes = parsed.modules.filter(module => module.type === "echo");

    assert.equal(echoes.length, 2);

    const changed = applyChanges(parts, [
        { original: echoes[0], updated: { ...echoes[0], value: "hello edited" } },
        { original: echoes[1], updated: { ...echoes[1], value: "world edited" } }
    ]);

    assert.deepEqual(changed, {
        prefix: "@agent-start",
        raw: "~~:echo hello edited\n~~:echo world edited",
        suffix: "@agent-end"
    });

    assert.equal(agent.parse(combine(changed)).ok, true);
    assert.deepEqual(applyChanges(parts, []), parts);
});

function createDom() {
    class Element {
        style = {};
        constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.listeners = {}; this.value = ""; this.checked = false; }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        setAttribute() {}
        addEventListener(name, handler) { this.listeners[name] = handler; }
    }
    const elements = new Map();
    const document = { createElement: tag => new Element(tag), createTextNode: value => value, getElementById: id => { if (!elements.has(id)) elements.set(id, new Element("div")); return elements.get(id); } };
    const { createState } = require("../ui/editor-state");
    const editorStates = new WeakMap();

    Element.prototype.querySelectorAll = function (selector) {
        const result = [];

        function visit(element) {
            if (!element || typeof element !== "object") return;
            if (selector === "textarea" && element.tagName === "TEXTAREA") result.push(element);
            for (const child of element.children || []) visit(child);
        }

        for (const child of this.children) visit(child);

        return result;
    };

    const LineEditor = {
        attach(textarea, options = {}) {
            textarea.editorOptions = options;

            if (Object.hasOwn(options, "source")) {
                const state = createState(options.source);

                textarea.value = state.getView();
                editorStates.set(textarea, state);
            }
        },
        getValue(textarea) {
            const state = editorStates.get(textarea);

            return state ? state.accept(textarea.value) : textarea.value;
        },
        attachComparison(before, after, { beforeSource, afterSource, pathInput }) {
            LineEditor.attach(before, { source: beforeSource, pathInput, managedHighlight: true });
            LineEditor.attach(after, { source: afterSource, pathInput, managedHighlight: true });

            before.comparisonPeer = after;
            after.comparisonPeer = before;
        },
        detach(textarea) {
            textarea.detached = true;
            editorStates.delete(textarea);
        }
    };

    const context = vm.createContext({ document, console, LineEditor });
    context.window = context;
    context.copyTerminal = { platform: process.platform };
    const load = relative => vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", relative), "utf8"), context);
    load("agent/protocol.js");
    load("shell/runtime-metadata.js");
    return { context, document, load };
}
function findElement(element, predicate) {
    if (element && typeof element === "object") {
        if (predicate(element)) return element;
        for (const child of element.children || []) { const match = findElement(child, predicate); if (match) return match; }
    }
    return null;
}

test("rendered payload editors use exact sources and appropriate highlighting options", () => {
    const { context, document, load } = createDom();

    load("agent/modules/text/ui.js");
    load("agent/modules/raw/ui.js");
    load("agent/tools/ui.js");

    load("agent/tools/script-ui.js");

    for (const name of ["write", "replace", "overwrite-lines", "patch", "pwsh", "bash", "exec", "git", "echo"]) {
        load(`agent/tools/${name}/ui.js`);
    }

    const source = "first\r\nold\rthird\n";
    const expected = "first\r\nnew\rthird\n";

    const cases = [
        {
            type: "write",
            args: { path: "file.js" },
            value: source,
            validCodeBlock: true,
            fields: ["value"],
            fileLanguage: true
        },
        {
            type: "replace",
            args: { path: "file.py" },
            oldContent: source,
            newContent: source,
            fields: ["oldContent", "newContent"],
            fileLanguage: true
        },
        {
            type: "overwrite-lines",
            args: { path: "file.json", expectedRange: true, start: "0", endExclude: "4" },
            expectedContent: source,
            value: source,
            fields: ["expectedContent", "value"],
            fileLanguage: true
        },
        {
            type: "patch",
            args: { path: "file.txt" },
            value: source,
            validCodeBlock: true,
            fields: ["value"],
            language: "diff"
        },
        {
            type: "pwsh",
            args: {},
            value: source,
            fields: ["value"],
            language: "powershell"
        },
        {
            type: "bash",
            args: {},
            value: source,
            fields: ["value"],
            language: "bash"
        },
        {
            type: "exec",
            args: {},
            value: process.platform === "linux"
                ? 'value="a=b"; printf "%s" "$value"'
                : '$value = "a=b"; Write-Output $value',
            fields: ["value"],
            language: process.platform === "linux" ? "bash" : "powershell"
        },
        {
            type: "git",
            args: {},
            value: "status --short",
            fields: ["value"],
            language: "git"
        },
        {
            type: "echo",
            args: {},
            value: "hello",
            fields: ["value"]
        }
    ];

    for (const item of cases) {
        const renderer = context.AgentToolUI[item.type].render(item);
        const editors = renderer.element.querySelectorAll("textarea");

        assert.equal(editors.length, item.fields.length, item.type);

        if (item.type === "replace") {
            assert.equal(editors[0].comparisonPeer, editors[1]);
            assert.equal(editors[1].comparisonPeer, editors[0]);
            assert.equal(editors[0].editorOptions.managedHighlight, true);
            assert.equal(editors[1].editorOptions.managedHighlight, true);
        }

        for (let i = 0; i < editors.length; i++) {
            const editor = editors[i];
            const field = item.fields[i];

            assert.equal(editor.editorOptions.source, item[field], item.type);
            assert.equal(renderer.getModule()[field], item[field], item.type);

            if (item.fileLanguage) {
                assert.equal(editor.editorOptions.pathInput.value, item.args.path);
            } else {
                assert.equal(editor.editorOptions.language, item.language);
            }

            if (item[field] === source) {
                editor.value = "first\nnew\nthird\n";
                assert.equal(renderer.getModule()[field], expected, item.type);
            }
        }
    }

    const text = context.AgentModuleUI.text.render(source);
    const editor = text.element.querySelectorAll("textarea")[0];

    assert.equal(text.getValue(), source);
    editor.value = "first\nnew\nthird\n";
    assert.equal(text.getValue(), expected);
});

test("replacing or clearing rendered modules disposes their previous editors", () => {
    const { context, document, load } = createDom();

    load("agent/modules/text/ui.js");
    load("agent/modules/raw/ui.js");
    load("agent/tools/ui.js");
    load("agent/tools/echo/ui.js");
    load("agent/ui.js");

    const container = document.getElementById("agentInputArea");

    const input = ["@agent-start", "~~:echo hello", "@agent-end"].join("\n");
    const parsed = agent.parse(input);

    assert.equal(parsed.ok, true);

    context.AgentUI.loadModules(parsed.modules);
    const firstEditors = container.querySelectorAll("textarea");

    assert.ok(firstEditors.length > 0);
    assert.ok(firstEditors.every(editor => !editor.detached));

    context.AgentUI.loadModules(parsed.modules);
    assert.ok(firstEditors.every(editor => editor.detached));

    const nextEditors = container.querySelectorAll("textarea");

    assert.ok(nextEditors.length > 0);
    assert.ok(nextEditors.every(editor => !editor.detached));

    context.AgentUI.clear();
    assert.ok(nextEditors.every(editor => editor.detached));
    assert.equal(container.querySelectorAll("textarea").length, 0);
});

test("actual rendered forms do not normalize source unless edited", () => {
    const { context, document, load } = createDom();
    load("agent/modules/text/ui.js"); load("agent/modules/raw/ui.js"); load("agent/tools/ui.js");
    for (const name of ["section", "write", "tree", "echo"]) load(`agent/tools/${name}/ui.js`);
    load("agent/ui.js");
    const parsed = agent.parse(body);
    context.AgentUI.loadModules(parsed.modules);
    assert.equal(context.AgentUI.getChanges().length, 0);
    assert.equal(context.AgentUI.getInput().find(m => m.type === "tree").args.all, "true");
    const modules = document.getElementById("agentInputArea").children;
    assert.equal(modules.length, parsed.modules.length);
    const echoIndex = parsed.modules.findIndex(m => m.type === "echo");
    findElement(modules[echoIndex], element => element.tagName === "TEXTAREA").value = "hello edited";
    const changes = context.AgentUI.getChanges();
    assert.equal(changes.length, 1);
    assert.equal(combine(applyChanges({ prefix: "", raw: body, suffix: "" }, changes)), body.replace("~~:echo hello", "~~:echo hello edited"));
});

test("file operations execute with four lines; errors propagate; history groups tools", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-regression-"));
    try {
        const source = ["@agent-start", '~~:section title="Files"', '~~:write path="test.txt" overwrite=false', fence, "One", "Two", "Three", "Four", fence, '~~:read path="test.txt"', '~~:replace path="test.txt" count=1', fence, "Two", fence, fence, "Second", fence, '~~:overwrite-lines path="test.txt" start=2 endExclude=3 startsWith="Three"', fence, "Third", fence, '~~:delete path="test.txt" has-lines=4', '~~:section title="Expected failure" error=continue-next-tool', '~~:read path="missing.txt"', '~~:echo continued', "@agent-end"].join("\n");
        const parsed = agent.parse(source);
        assert.equal(parsed.ok, true);
        const { context, document, load } = createDom();
        load("agent/execution-identity.js"); load("ui/history.js");
        let entry;
        context.RunHistory.init(loaded => { entry = loaded; });
        context.RunHistory.start({ mode: "agent", input: parsed.modules, inputSource: { prefix: "", raw: source, suffix: "" }, outputView: "processed" });
        const output = [], events = [];
        const exit = await new Promise(resolve => {
            assert.equal(agent.run({ input: parsed.cleanedInput, cwd: dir, onOutput: (text, metadata) => {
                if (metadata?.event) { events.push(metadata); context.RunHistory.handleEvent(metadata); }
                else { output.push(text); context.RunHistory.appendOutput(text, metadata?.stream); }
            }, onExit: resolve }).ok, true);
        });
        context.RunHistory.finish(exit);
        assert.equal(exit.code, 1);
        assert.match(output.join(""), /4 lines - 18 char/);
        assert.match(output.join(""), /Tool execution failures \(thrown\/structured\): 1/);
        assert.match(output.join(""), /continued/);
        assert.equal(fs.existsSync(path.join(dir, "test.txt")), false);
        assert.deepEqual(events.filter(e => e.event === "tool-end").map(e => e.status), ["done", "done", "done", "done", "done", "failed", "done"]);
        const list = document.getElementById("historyList");
        const button = findElement(list, element => element.dataset.historyLoad);
        list.listeners.click({ target: { closest: selector => selector === "[data-history-load]" ? button : null } });
        assert.equal(entry.status, "failed");
        assert.equal(entry.sections[0].children.length, 5);
        assert.match(entry.sections[0].children[0].title, /^~~:write/);
        assert.match(output.join(""), /Tool calls requested: 7/);
        assert.match(output.join(""), /Tool calls started: 7/);
        assert.match(output.join(""), /Tool calls returned: 7/);
        assert.equal(entry.sections[1].children.length, 2);
        assert.equal(entry.sections[1].children[0].status, "failed");
        assert.equal(entry.sections[1].children[1].status, "done");
        assert.equal(entry.inputSource.raw, source);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("PowerShell keeps human output separate from diagnostics", () => {
    const child = { stdout: new EventEmitter(), stderr: new EventEmitter() };
    const messages = [];
    const streams = attachPowerShellStreams(child, (text, meta) => messages.push({ text, stream: meta.stream }));
    const emit = (channel, text) => child[channel].emit("data", Buffer.from(text));
    emit("stdout", "Hello\r\n");
    emit("stderr", "[CopyTerminal diag");
    emit("stderr", 'nostic] {"type":"System.Management.Automation.ErrorRecord","value":{"FullyQualifiedErrorId":"NativeCommandError","TargetObject":"warning: LF will be replaced"}}\r\n');
    emit("stderr", "Real stderr\r\n");
    assert.equal(streams.finish(), null);
    assert.equal(messages.filter(m => m.stream === "processed").map(m => m.text).join(""), "Hello\r\nReal stderr\r\n");
    assert.equal(messages.filter(m => m.stream === "diagnostic").length, 1);
    const other = { stdout: new EventEmitter(), stderr: new EventEmitter() };
    const failing = attachPowerShellStreams(other, () => {});
    other.stderr.emit("data", Buffer.from('[CopyTerminal diagnostic] {"type":"error","message":"Test failure"}\n'));
    assert.equal(failing.finish(), "Test failure");
});

function createFileToolDom() {
    const dom = createDom();

    dom.load("agent/modules/text/ui.js");
    dom.load("agent/modules/raw/ui.js");
    dom.load("agent/tools/ui.js");

    for (const name of ["read", "write", "delete", "replace", "overwrite-lines", "patch"]) {
        dom.load(`agent/tools/${name}/ui.js`);
    }

    dom.load("agent/ui.js");

    return dom;
}

function loadFileToolSource(dom, source) {
    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true);

    dom.context.AgentUI.loadModules(parsed.modules);

    const index = parsed.modules.findIndex(module => module.args?.path);

    assert.ok(index >= 0);

    return {
        parsed,
        module: parsed.modules[index],
        element: dom.document.getElementById("agentInputArea").children[index]
    };
}

function applyRenderedChanges(dom, source) {
    const changes = dom.context.AgentUI.getChanges();

    return combine(applyChanges({
        prefix: "",
        raw: source,
        suffix: ""
    }, changes));
}

test("all modification forms preserve and update expectedHash arguments", () => {
    const originalHash = "a".repeat(64);
    const updatedHash = "b".repeat(64);

    const examples = [
        [`~~:write path="file.txt" overwrite=true expectedHash=${originalHash}`, fence, "content", fence],
        [`~~:delete path="file.txt" expectedHash=${originalHash}`],
        [`~~:replace path="file.txt" expectedHash=${originalHash}`, fence, "old", fence, fence, "new", fence],
        [`~~:overwrite-lines path="file.txt" start=0 endExclude=1 expectedHash=${originalHash}`, fence, "new", fence],
        [`~~:patch path="file.txt" expectedHash=${originalHash}`, fence + "diff", "@@ -1 +1 @@", "-old", "+new", fence]
    ];

    for (const eol of ["\n", "\r\n"]) {
        for (const lines of examples) {
            const source = ["@agent-start", ...lines, "@agent-end"].join(eol);
            const dom = createFileToolDom();
            const loaded = loadFileToolSource(dom, source);

            assert.equal(dom.context.AgentUI.getChanges().length, 0);
            assert.equal(applyRenderedChanges(dom, source), source);

            const field = findElement(loaded.element, item =>
                item.tagName === "INPUT" && item.placeholder === "64 hexadecimal characters"
            );

            assert.ok(field);
            assert.equal(field.value, originalHash);

            field.value = updatedHash;

            const changed = applyRenderedChanges(dom, source);
            const reparsed = agent.parse(changed);

            assert.equal(reparsed.ok, true);

            const updated = reparsed.modules.find(item => item.type === loaded.module.type);

            assert.equal(updated.args.expectedHash, updatedHash);
            assert.deepEqual(updated.args, { ...loaded.module.args, expectedHash: updatedHash });

            if (loaded.module.type !== "delete") {
                assert.equal(updated.value, loaded.module.value);
            }
            assert.equal(updated.oldContent, loaded.module.oldContent);
            assert.equal(updated.newContent, loaded.module.newContent);

            const firstEnding = changed.match(/\r\n|\r|\n/);

            assert.equal(firstEnding[0], eol);
            assert.ok(!/\r\r\n/.test(changed));

            field.value = "";

            const removed = agent.parse(applyRenderedChanges(dom, source));

            assert.equal(removed.ok, true);
            assert.equal(removed.modules.find(item => item.type === loaded.module.type).args.expectedHash, undefined);
        }
    }
});

test("replace count, expected and matching options round-trip through the rendered form", () => {
    for (const eol of ["\n", "\r\n"]) {
        const source = [
            "@agent-start",
            '~~:replace path="file.txt" count=0 expected=3 dryRun=true whitespaceInsensitive=false',
            fence, "old", fence,
            fence, "new", fence,
            "@agent-end"
        ].join(eol);

        const dom = createFileToolDom();
        const { element } = loadFileToolSource(dom, source);

        assert.equal(dom.context.AgentUI.getChanges().length, 0);
        assert.equal(applyRenderedChanges(dom, source), source);

        const expected = findElement(element, item => item.name === "expected");
        const dryRun = findElement(element, item => item.name === "dryRun");
        const whitespace = findElement(element, item => item.name === "whitespaceInsensitive");

        assert.ok(expected);
        assert.ok(dryRun);
        assert.ok(whitespace);
        assert.equal(expected.value, "3");
        assert.equal(dryRun.checked, true);
        assert.equal(whitespace.checked, false);

        expected.value = "1";
        dryRun.checked = false;
        whitespace.checked = true;

        const parsed = agent.parse(applyRenderedChanges(dom, source));
        assert.equal(parsed.ok, true, parsed.error);

        const module = parsed.modules.find(item => item.type === "replace");

        assert.equal(module.args.count, "0");
        assert.equal(module.args.expected, "1");
        assert.equal(module.args.dryRun, undefined);
        assert.equal(module.args.whitespaceInsensitive, "true");
        assert.equal(module.oldContent, "old");
        assert.equal(module.newContent, "new");
    }
});

test("rendered patch arguments and diff payload round-trip independently", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const source = [
            "Description before the batch.",
            "@agent-start",
            '~~:patch path="file.txt"',
            fence + "diff",
            "@@ -1 +1 @@",
            "-old",
            "+new",
            fence,
            "~~:echo untouched",
            "@agent-end",
            "Description after the batch."
        ].join(eol);

        const dom = createFileToolDom();
        const loaded = loadFileToolSource(dom, source);

        assert.equal(loaded.module.type, "patch");
        assert.equal(loaded.module.validCodeBlock, true);
        assert.equal(loaded.module.value, ["@@ -1 +1 @@", "-old", "+new"].join(eol));

        assert.equal(dom.context.AgentUI.getChanges().length, 0);
        assert.equal(applyRenderedChanges(dom, source), source);

        const pathInput = findElement(loaded.element, element =>
            element.tagName === "INPUT" && element.placeholder === "File path...");

        const dryRun = findElement(loaded.element, element =>
            element.tagName === "INPUT" && element.name === "dryRun");

        const editor = findElement(loaded.element, element =>
            element.tagName === "TEXTAREA");

        assert.ok(pathInput);
        assert.ok(dryRun);
        assert.ok(editor);
        assert.equal(dryRun.checked, false);

        pathInput.value = "folder/new file.txt";
        dryRun.checked = true;

        let changed = applyRenderedChanges(dom, source);
        let parsed = agent.parse(changed);

        assert.equal(parsed.ok, true, parsed.error);

        let module = parsed.modules.find(item => item.type === "patch");

        assert.equal(module.args.path, "folder/new file.txt");
        assert.equal(module.args.dryRun, "true");
        assert.equal(module.value, loaded.module.value);
        assert.equal(module.validCodeBlock, true);

        editor.value = [
            "@@ -1 +1,2 @@",
            "-old",
            "+edited",
            "+another line"
        ].join(eol);

        changed = applyRenderedChanges(dom, source);
        parsed = agent.parse(changed);

        assert.equal(parsed.ok, true, parsed.error);

        module = parsed.modules.find(item => item.type === "patch");

        assert.equal(module.value, editor.value);
        assert.equal(module.args.dryRun, "true");
        assert.ok(changed.includes(fence + "diff"));
        assert.ok(changed.startsWith("Description before the batch." + eol));
        assert.ok(changed.endsWith("Description after the batch."));
        assert.ok(changed.includes("~~:echo untouched"));
        assert.ok(!/\r\r\n/.test(changed));

        dryRun.checked = false;

        parsed = agent.parse(applyRenderedChanges(dom, source));

        assert.equal(parsed.ok, true, parsed.error);
        assert.equal(parsed.modules.find(item => item.type === "patch").args.dryRun, undefined);
    }
});

test("overwrite-lines exact range and replacement payloads round-trip independently", () => {
    const source = [
        "@agent-start",
        '~~:overwrite-lines path="file.txt" start=0 endExclude=2 expectedRange=true',
        fence,
        "old first",
        "  old second",
        fence,
        fence,
        "new first",
        "  new second",
        fence,
        "@agent-end"
    ].join("\n");

    const dom = createFileToolDom();
    const { element } = loadFileToolSource(dom, source);

    assert.equal(dom.context.AgentUI.getChanges().length, 0);
    assert.equal(applyRenderedChanges(dom, source), source);

    const expected = findElement(element, item => item.placeholder === "Expected original content...");
    const replacement = findElement(element, item => item.placeholder === "New content...");
    const checkbox = findElement(element, item => item.name === "expectedRange");

    assert.ok(expected);
    assert.ok(replacement);
    assert.ok(checkbox);
    assert.equal(checkbox.checked, true);

    expected.value = "changed first\n  old second";

    let parsed = agent.parse(applyRenderedChanges(dom, source));

    assert.equal(parsed.ok, true);

    let module = parsed.modules.find(item => item.type === "overwrite-lines");

    assert.equal(module.expectedContent, "changed first\n  old second");
    assert.equal(module.value, "new first\n  new second");

    replacement.value = "replacement";

    parsed = agent.parse(applyRenderedChanges(dom, source));
    module = parsed.modules.find(item => item.type === "overwrite-lines");

    assert.equal(parsed.ok, true);
    assert.equal(module.expectedContent, expected.value);
    assert.equal(module.value, "replacement");

    checkbox.checked = false;
    checkbox.listeners.change();

    const removedSource = applyRenderedChanges(dom, source);

    parsed = agent.parse(removedSource);

    assert.equal(parsed.ok, true);

    module = parsed.modules.find(item => item.type === "overwrite-lines");

    assert.equal(module.args.expectedRange, undefined);
    assert.equal(module.expectedContent, undefined);
    assert.equal(module.value, "replacement");
    assert.equal(parsed.modules.filter(item => item.type === "unknown").length, 0);
    assert.equal(removedSource.split(fence).length - 1, 2);

    checkbox.checked = true;
    checkbox.listeners.change();

    parsed = agent.parse(applyRenderedChanges(dom, source));
    module = parsed.modules.find(item => item.type === "overwrite-lines");

    assert.equal(parsed.ok, true);
    assert.equal(module.args.expectedRange, "true");
    assert.equal(module.expectedContent, expected.value);
});

test("adding an exact-range guard creates two valid payload blocks, including empty guards", () => {
    const source = [
        "@agent-start",
        '~~:overwrite-lines path="file.txt" start=0 endExclude=0',
        fence,
        "inserted content",
        fence,
        "@agent-end"
    ].join("\n");

    const dom = createFileToolDom();
    const { element } = loadFileToolSource(dom, source);

    const checkbox = findElement(element, item => item.name === "expectedRange");
    const expected = findElement(element, item => item.placeholder === "Expected original content...");

    assert.equal(checkbox.checked, false);
    assert.equal(expected.value, "");

    checkbox.checked = true;
    checkbox.listeners.change();

    const changed = applyRenderedChanges(dom, source);
    const parsed = agent.parse(changed);

    assert.equal(parsed.ok, true);

    const module = parsed.modules.find(item => item.type === "overwrite-lines");

    assert.equal(module.args.expectedRange, "true");
    assert.equal(module.expectedContent, "");
    assert.equal(module.value, "inserted content");
    assert.equal(changed.split(fence).length - 1, 4);
    assert.equal(parsed.modules.filter(item => item.type === "unknown").length, 0);

    loadFileToolSource(dom, changed);

    assert.equal(dom.context.AgentUI.getChanges().length, 0);
    assert.equal(applyRenderedChanges(dom, changed), changed);
});


test("section settings round-trip through the rendered directive", () => {
    const dom = createDom();

    dom.load("agent/modules/text/ui.js");
    dom.load("agent/modules/raw/ui.js");
    dom.load("agent/tools/ui.js");
    dom.load("agent/tools/section/ui.js");
    dom.load("agent/ui.js");

    const source = [
        "@agent-start",
        '~~:section title="Inspection" maxOutputChars=5000 maxLineLength=120 timeout=30000 truncateDirection=end combineLines=false error=stop',
        "@agent-end"
    ].join("\n");

    const parsed = agent.parse(source);

    assert.equal(parsed.ok, true, parsed.error);

    dom.context.AgentUI.loadModules(parsed.modules);

    assert.equal(dom.context.AgentUI.getChanges().length, 0);
    assert.equal(applyRenderedChanges(dom, source), source);

    const sectionIndex = parsed.modules.findIndex(module => module.type === "section");
    const element = dom.document.getElementById("agentInputArea").children[sectionIndex];

    const field = name => {
        const input = findElement(element, item => item.name === name);
        assert.ok(input, `Missing section field ${name}`);
        return input;
    };

    assert.equal(field("title").value, "Inspection");
    assert.equal(field("maxOutputChars").value, "5000");
    assert.equal(field("maxLineLength").value, "120");
    assert.equal(field("timeout").value, "30000");
    assert.equal(field("combineLines").checked, false);

    field("title").value = "Updated";
    field("maxOutputChars").value = "0";
    field("maxLineLength").value = "";
    field("timeout").value = "1000";
    field("combineLines").checked = true;
    field("truncateDirection").value = "start";
    field("error").value = "skip-section";

    const changed = applyRenderedChanges(dom, source);
    const reparsed = agent.parse(changed);

    assert.equal(reparsed.ok, true, reparsed.error);

    const args = reparsed.modules.find(module => module.type === "section").args;

    assert.deepEqual(args, {
        title: "Updated",
        maxOutputChars: "0",
        timeout: "1000",
        truncateDirection: "start",
        combineLines: "true",
        error: "skip-section"
    });

    dom.context.AgentUI.loadModules(reparsed.modules);

    assert.equal(dom.context.AgentUI.getChanges().length, 0);
    assert.equal(applyRenderedChanges(dom, changed), changed);
});

test("history preserves section and tool identities when execution skips operations", async () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");

    let entry;

    context.RunHistory.init(loaded => { entry = loaded; });

    const processor = require("../agent/modules/text/processor");
    const { success, failure } = require("../agent/tools/tool-result");

    const input = [
        { type: "echo", value: "first" },
        { type: "section", args: { title: "Failing section", error: "skip-section" } },
        { type: "echo", value: "failure" },
        { type: "echo", value: "skipped" },
        { type: "section", args: { title: "Final section" } },
        { type: "echo", value: "last" }
    ];

    context.RunHistory.start({
        mode: "agent",
        input,
        outputView: "processed"
    });

    const exit = await new Promise(resolve => {
        const started = processor.run({
            input,
            tools: {
                echo: {
                    run(value) {
                        return value === "failure"
                            ? failure("Expected failure")
                            : success(value + "\r\n");
                    }
                }
            },
            onOutput(text, metadata) {
                if (metadata?.event) context.RunHistory.handleEvent(metadata);
                else context.RunHistory.appendOutput(text, metadata?.stream);
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    context.RunHistory.finish(exit);

    const list = document.getElementById("historyList");
    const button = findElement(list, element => element.dataset.historyLoad);

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.equal(entry.status, "failed");

    assert.deepEqual(Array.from(entry.sections, section => section.id), [
        "agent-section-0",
        "agent-section-1",
        "agent-section-2"
    ]);

    assert.deepEqual(Array.from(entry.sections, section => section.status), [
        "done", "failed", "done"
    ]);

    assert.deepEqual(Array.from(entry.sections.flatMap(section => section.children), tool => tool.status), [
        "done", "failed", "skipped", "done"
    ]);

    assert.equal(entry.sections[2].children[0].id, "agent-tool-4");
});

test("history stores raw and transformed output independently", () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");

    let entry;

    context.RunHistory.init(loaded => { entry = loaded; });

    const history = context.RunHistory;

    history.start({
        mode: "agent",
        input: [
            { type: "section", args: { title: "Output test" } },
            { type: "echo", value: "example" }
        ],
        outputView: "processed"
    });

    history.handleEvent({ event: "section-start", sectionId: "agent-section-1", title: "Output test" });
    history.handleEvent({ event: "tool-start", sectionId: "agent-section-1", toolId: "agent-tool-1", title: "echo" });

    history.appendOutput("hello\r", "processed", "");
    history.appendOutput("\nworld", "processed", "");
    history.appendOutput('{"type":"notice"}\r\n', "diagnostic", "");
    history.appendOutput("", "agent", "short\n");

    history.handleEvent({ event: "tool-end", toolId: "agent-tool-1", status: "done" });
    history.handleEvent({ event: "section-end", sectionId: "agent-section-1", status: "done" });
    history.finish({ code: 0, signal: null });

    const list = document.getElementById("historyList");
    const button = findElement(list, element => element.dataset.historyLoad);

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.equal(entry.rawOutput, "hello\r\nworld");
    assert.equal(entry.processedOutput, "short\n");
    assert.equal(entry.status, "done");

    const summary = findElement(list, element => element.className === "history-summary");

    assert.equal(summary.textContent, "2 raw lines · 12 raw chars");
    assert.equal(entry.rawTotals.chars, 12);

    const section = entry.sections[0];
    const tool = section.children[0];

    assert.equal(tool.chars, 12);
    assert.equal(tool.lines, 2);
    assert.equal(tool.status, "done");

    assert.equal(section.chars, 12);
    assert.equal(section.lines, 2);
    assert.equal(section.status, "done");
});

test("history reports exact omission statistics even with a zero-character section budget", () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");

    let entry;

    context.RunHistory.init(loaded => { entry = loaded; });

    const history = context.RunHistory;

    history.start({
        mode: "agent",
        input: [
            { type: "section", args: { title: "Limited output", maxOutputChars: "0" } },
            { type: "echo", value: "example" }
        ],
        outputView: "processed"
    });

    history.handleEvent({
        event: "section-start",
        sectionId: "agent-section-1",
        title: "Limited output"
    });

    history.handleEvent({
        event: "tool-start",
        sectionId: "agent-section-1",
        toolId: "agent-tool-1",
        title: "echo"
    });

    history.appendOutput("abcdef\r\n", "agent", "");

    history.handleEvent({
        event: "tool-end",
        toolId: "agent-tool-1",
        status: "done"
    });

    const outputStats = {
        emittedChars: 0,
        omittedChars: 5,
        truncatedLines: 1,
        truncatedChars: 4,
        compactLines: 1,
        summaryChars: 0,
        summaryMode: "none"
    };

    history.handleEvent({
        event: "section-end",
        sectionId: "agent-section-1",
        status: "done",
        outputStats
    });

    history.finish({ code: 0, signal: null });

    const list = document.getElementById("historyList");

    const limits = findElement(list, element =>
        element.className === "history-summary history-section-output-limits");

    assert.ok(limits);
    assert.match(limits.textContent, /Output limited/);
    assert.match(limits.textContent, /Budget omitted: 5 chars/);
    assert.match(limits.textContent, /Lines truncated: 1/);
    assert.match(limits.textContent, /Line omission: 4 chars/);
    assert.match(limits.textContent, /Compact truncations: 1/);

    const button = findElement(list, element => element.dataset.historyLoad);

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.equal(entry.status, "done");
    assert.equal(entry.sections[0].status, "done");
    assert.equal(entry.sections[0].children[0].status, "done");
    assert.equal(entry.sections[0].outputStats.omittedChars, 5);
    assert.equal(entry.sections[0].outputStats.truncatedChars, 4);
    assert.equal(entry.rawOutput, "abcdef\r\n");
    assert.equal(entry.processedOutput, "");
});

test("history does not report output limiting when all output fits", () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");

    const history = context.RunHistory;

    history.init(() => {});

    history.start({
        mode: "agent",
        input: [
            { type: "section", args: { title: "Complete output" } },
            { type: "echo", value: "example" }
        ],
        outputView: "processed"
    });

    history.handleEvent({
        event: "section-start",
        sectionId: "agent-section-1",
        title: "Complete output"
    });

    history.handleEvent({
        event: "section-end",
        sectionId: "agent-section-1",
        status: "done",
        outputStats: {
            emittedChars: 100,
            omittedChars: 0,
            truncatedLines: 0,
            truncatedChars: 0,
            compactLines: 0,
            summaryChars: 0,
            summaryMode: "none"
        }
    });

    history.finish({ code: 0, signal: null });

    const list = document.getElementById("historyList");

    const limits = findElement(list, element =>
        element.className === "history-summary history-section-output-limits");

    assert.ok(!limits);
});

test("Shell history retains untransformed output in both views", () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");

    let entry;

    context.RunHistory.init(loaded => { entry = loaded; });

    const history = context.RunHistory;

    history.start({
        mode: "shell",
        input: "Write-Output 'Hello'",
        outputView: "raw"
    });

    history.appendOutput("Hello\r", "processed");
    history.appendOutput("\nWorld", "processed");
    history.appendOutput('{"type":"notice"}\n', "diagnostic");

    history.finish({ code: 0, signal: null });

    const list = document.getElementById("historyList");
    const button = findElement(list, element => element.dataset.historyLoad);

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.equal(entry.rawOutput, "Hello\r\nWorld");
    assert.equal(entry.processedOutput, entry.rawOutput);
    assert.equal(entry.outputView, "raw");
    assert.equal(entry.status, "done");
});

test("nested PowerShell headings preserve split CRLF and final partial lines", () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");

    let entry;

    context.RunHistory.init(loaded => { entry = loaded; });

    const history = context.RunHistory;

    history.start({
        mode: "agent",
        input: [{ type: "pwsh", value: "example" }],
        outputView: "processed"
    });

    history.handleEvent({ event: "section-start", sectionId: "agent-section-0", implicit: true });
    history.handleEvent({ event: "tool-start", sectionId: "agent-section-0", toolId: "agent-tool-1" });

    history.appendOutput("=== Heading ===\r", "processed", "");
    history.appendOutput("\nfirst\r", "processed", "");
    history.appendOutput("\nsecond", "processed", "");
    history.appendOutput("", "agent", "compressed");

    history.handleEvent({ event: "tool-end", toolId: "agent-tool-1", status: "done" });
    history.handleEvent({ event: "section-end", sectionId: "agent-section-0", status: "done" });
    history.finish({ code: 0, signal: null });

    const list = document.getElementById("historyList");
    const button = findElement(list, element => element.dataset.historyLoad);

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    const tool = entry.sections[0].children[0];

    assert.equal(tool.children.length, 1);

    const nested = tool.children[0];

    assert.equal(nested.title, "Heading");
    assert.equal(nested.lines, 2);
    assert.equal(nested.chars, "first\r\nsecond".length);
    assert.equal(nested.status, "done");
    assert.equal(entry.processedOutput, "compressed");
});

test("oversized streamed lines remain ordinary content and do not prevent later headings", () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");

    let entry;

    context.RunHistory.init(loaded => { entry = loaded; });

    const history = context.RunHistory;

    history.start({
        mode: "agent",
        input: [{ type: "pwsh", value: "example" }],
        outputView: "processed"
    });

    history.handleEvent({ event: "section-start", sectionId: "agent-section-0", implicit: true });
    history.handleEvent({ event: "tool-start", sectionId: "agent-section-0", toolId: "agent-tool-1" });

    const longLine = "=== " + "x".repeat(70 * 1024) + " ===";
    const source = "=== First ===\r\n" + longLine + "\r\n=== Second ===\r\nlast";

    history.appendOutput("=== First ===\r\n", "processed", "");

    for (let offset = 0; offset < longLine.length; offset += 8192) {
        history.appendOutput(longLine.slice(offset, offset + 8192), "processed", "");
    }

    history.appendOutput("\r", "processed", "");
    history.appendOutput("\n=== Second ===\r", "processed", "");
    history.appendOutput("\nlast", "processed", "");

    history.appendOutput("", "agent", "transformed\n");

    history.handleEvent({ event: "tool-end", toolId: "agent-tool-1", status: "done" });
    history.handleEvent({ event: "section-end", sectionId: "agent-section-0", status: "done" });
    history.finish({ code: 0, signal: null });

    const list = document.getElementById("historyList");
    const button = findElement(list, element => element.dataset.historyLoad);

    list.listeners.click({
        target: {
            closest: selector => selector === "[data-history-load]" ? button : null
        }
    });

    assert.equal(entry.rawOutput, source);
    assert.equal(entry.processedOutput, "transformed\n");

    const tool = entry.sections[0].children[0];

    assert.equal(tool.children.length, 2);
    assert.equal(tool.lines, 4);
    assert.equal(tool.chars, source.length);

    const first = tool.children[0];
    const second = tool.children[1];

    assert.equal(first.title, "First");
    assert.equal(first.lines, 1);
    assert.equal(first.chars, longLine.length + 2);

    assert.equal(second.title, "Second");
    assert.equal(second.lines, 1);
    assert.equal(second.chars, 4);
});

test("history run headers expose the current execution result", () => {
    const { context, document, load } = createDom();

    load("agent/execution-identity.js"); load("ui/history.js");
    context.RunHistory.init(() => {});

    const examples = [
        { code: 0, signal: null, expected: "done" },
        { code: 1, signal: null, expected: "failed" },
        { code: null, signal: "stopped", expected: "stopped" },
        { code: null, signal: "timeout", expected: "timed out" }
    ];

    function latestHeader() {
        const list = document.getElementById("historyList");
        return findElement(list.children.at(-1), item => item.className === "history-entry-header");
    }

    for (const example of examples) {
        context.RunHistory.start({ mode: "agent", input: [], outputView: "processed" });

        assert.equal(latestHeader().dataset.state, "running");

        context.RunHistory.finish({ code: example.code, signal: example.signal });

        assert.equal(latestHeader().dataset.state, example.expected);
    }
});
