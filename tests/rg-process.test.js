const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");

const {
    createRgTool, resolveSearchTarget, resolveRgExecutable
} = require("../agent/tools/rg");
const { validateToolResult } = require("../agent/tools/tool-result");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-rg-"));
    const cwd = path.join(directory, "project");

    fs.mkdirSync(cwd);
    fs.mkdirSync(path.join(cwd, "src"));
    fs.writeFileSync(path.join(cwd, "src", "example.cpp"), "before\nclass Mesh\nafter\n");
    fs.writeFileSync(path.join(cwd, "src", "other.txt"), "class Mesh\n");
    fs.writeFileSync(path.join(directory, "outside.txt"), "OUTSIDE\n");

    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    return { directory, cwd };
}

function fakeRunner(t) {
    const f = fixture(t);
    const events = [];
    const output = [];
    const calls = [];
    const children = [];

    let settleTermination;
    let termination = Promise.resolve();

    const executable = path.join(f.directory, process.platform === "win32" ? "rg.exe" : "rg");

    const runner = createRgTool({
        findExecutable: () => executable,
        spawnProcess(command, args, options) {
            calls.push({ command, args, options });

            const child = new EventEmitter();
            child.stdout = new PassThrough();
            child.stderr = new PassThrough();
            child.stdin = null;
            children.push(child);

            return child;
        },
        trackProcess() {
            return {
                stop() {
                    events.push("stop");
                    termination = new Promise(resolve => {
                        settleTermination = resolve;
                    });
                },
                waitForTermination: () => termination
            };
        }
    });

    function run(args = {}, context = {}) {
        return runner.run({ path: ".", pattern: "Mesh", ...args }, {
            cwd: f.cwd,
            onOutput: (text, metadata) => output.push({ text, metadata }),
            ...context
        });
    }

    function finish(code, signal = null) {
        children.at(-1).emit("close", code, signal);
    }

    return {
        ...f, runner, run, finish, calls, children, output, events, executable,
        settle: () => settleTermination?.(),
        text: () => output.map(entry => entry.text).join("")
    };
}

test("Native rg uses a structured argument vector and unavailable stdin", async t => {
    const f = fakeRunner(t);
    const pending = f.run({
        path: "src", pattern: '-x; "literal" | other',
        globs: '["*.cpp"]', context: "1"
    });

    assert.equal(f.calls.length, 1);

    const call = f.calls[0];

    assert.equal(call.command, f.executable);
    assert.deepEqual(call.options, {
        cwd: f.cwd, windowsHide: true, shell: false,
        stdio: ["ignore", "pipe", "pipe"]
    });

    assert.ok(call.args.includes("--no-config"));
    assert.deepEqual(call.args.slice(-4), [
        "--glob=*.cpp", '--regexp=-x; "literal" | other', "--",
        path.join(f.cwd, "src")
    ]);

    f.children[0].stdout.write("example.cpp:2:class Mesh\n");
    f.finish(0);

    const result = await pending;

    validateToolResult(result);
    assert.equal(result.ok, true);
    assert.match(f.text(), /example\.cpp:2:class Mesh/);
    assert.match(f.text(), /\[rg exit 0\]/);
});

test("Native rg does not expose an interaction capability", async t => {
    const f = fakeRunner(t);
    let inputReady = false;

    const pending = f.run({}, {
        nativeInteraction: true,
        onInputReady() { inputReady = true; }
    });

    f.finish(0);

    assert.equal((await pending).ok, true);
    assert.equal(inputReady, false);
});

test("Native rg preserves split UTF-8 output", async t => {
    const f = fakeRunner(t);
    const pending = f.run();
    const encoded = Buffer.from("Mesh — café\n", "utf8");

    for (const byte of encoded) {
        f.children[0].stdout.write(Buffer.from([byte]));
    }

    f.finish(0);

    assert.equal((await pending).ok, true);
    assert.match(f.text(), /Mesh — café/);
    assert.doesNotMatch(f.text(), /\uFFFD/);
});

test("Native rg treats exit 1 as a successful search with no matches", async t => {
    const f = fakeRunner(t);
    const pending = f.run();

    f.finish(1);

    const result = await pending;

    validateToolResult(result);
    assert.equal(result.ok, true);
    assert.match(f.text(), /\[NO MATCHES\]/);
    assert.match(f.text(), /\[rg exit 1\]/);
});

test("Native rg preserves errors and unsuccessful exit codes", async t => {
    const f = fakeRunner(t);
    const pending = f.run();

    f.children[0].stderr.write("invalid regular expression");
    f.finish(2);

    const result = await pending;

    validateToolResult(result);
    assert.equal(result.ok, false);
    assert.match(result.error, /rg exit 2/);
    assert.match(f.text(), /invalid regular expression\r\n\[rg exit 2\]/);
});

test("Native rg reports asynchronous process startup errors", async t => {
    const f = fakeRunner(t);
    const pending = f.run();

    f.children[0].emit("error", new Error("spawn ENOENT"));
    f.finish(-4058);

    const result = await pending;

    validateToolResult(result);
    assert.equal(result.ok, false);
    assert.match(result.error, /ENOENT/);
});

test("Native rg rejects invalid targets before starting a process", t => {
    const f = fakeRunner(t);

    for (const target of ["-", "", "../outside.txt", f.directory, "missing.txt"]) {
        const result = f.run({ path: target });

        validateToolResult(result);
        assert.equal(result.ok, false, target);
    }

    assert.equal(f.calls.length, 0);
});

test("Search target validation accepts files and directories within the root", t => {
    const f = fixture(t);

    assert.equal(resolveSearchTarget(".", f.cwd), f.cwd);
    assert.equal(resolveSearchTarget("src", f.cwd), path.join(f.cwd, "src"));
    assert.equal(resolveSearchTarget("src/example.cpp", f.cwd),
        path.join(f.cwd, "src", "example.cpp"));
});

test("Search target validation rejects junctions and intermediate junctions", t => {
    const f = fixture(t);

    const link = path.join(f.cwd, "linked");
    fs.symlinkSync(f.directory, link, process.platform === "win32" ? "junction" : "dir");

    assert.throws(() => resolveSearchTarget("linked", f.cwd), /symbolic link|junction/i);
    assert.throws(() => resolveSearchTarget("linked/outside.txt", f.cwd), /symbolic link|junction/i);
});

test("Native rg refuses alternate data streams on Windows", {
    skip: process.platform !== "win32"
}, t => {
    const f = fixture(t);

    assert.throws(() => resolveSearchTarget("src/example.cpp:stream", f.cwd),
        /Alternate data streams/);
});

test("Native rg rejects pre-cancelled work without spawning", t => {
    const f = fakeRunner(t);
    const controller = new AbortController();

    controller.abort();

    const result = f.run({}, { signal: controller.signal });

    assert.equal(result.ok, false);
    assert.equal(f.calls.length, 0);
});

test("Native rg cancellation waits for process termination to settle", async t => {
    const f = fakeRunner(t);
    const controller = new AbortController();

    const pending = f.run({}, { signal: controller.signal });

    let settled = false;
    pending.then(() => { settled = true; });

    controller.abort();
    f.finish(1);

    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(f.events, ["stop"]);
    assert.equal(settled, false);
    assert.equal(f.run().ok, false);

    f.settle();

    const result = await pending;

    assert.equal(result.ok, false);
    assert.match(result.error, /cancelled/);
    assert.doesNotMatch(f.text(), /\[NO MATCHES\]/);

    const next = f.run();
    f.finish(0);

    assert.equal((await next).ok, true);
    assert.equal(f.calls.length, 2);
});

test("Explicit stop cancels only the active rg invocation", async t => {
    const f = fakeRunner(t);
    const pending = f.run();

    assert.equal(f.runner.stop().ok, true);
    assert.equal(f.runner.stop().ok, true);
    assert.deepEqual(f.events, ["stop"]);

    f.finish(null, "SIGTERM");
    f.settle();

    assert.equal((await pending).ok, false);
    assert.equal(f.runner.stop().ok, false);
});

test("Executable discovery ignores relative PATH entries", t => {
    const f = fixture(t);
    const name = process.platform === "win32" ? "rg.exe" : "rg";
    const executable = path.join(f.directory, name);

    fs.writeFileSync(executable, "", { mode: 0o700 });

    assert.equal(resolveRgExecutable({
        PATH: [".", "relative", f.directory].join(path.delimiter)
    }), executable);

    assert.throws(() => resolveRgExecutable({ PATH: "." }), /not found on PATH/);
});

test("Linux ripgrep resolution respects literal PATH names and executable permissions",
    { skip: process.platform !== "linux" }, t => {
        const f = fixture(t);
        const blocked = path.join(f.directory, "rg");
        const bin = path.join(f.directory, "bin ");
        const executable = path.join(bin, "rg");

        fs.mkdirSync(bin);
        fs.writeFileSync(blocked, "", { mode: 0o600 });
        fs.writeFileSync(executable, "", { mode: 0o700 });

        assert.equal(resolveRgExecutable({
            PATH: [".", f.directory, bin].join(path.delimiter)
        }), executable);

        assert.throws(() => resolveRgExecutable({ PATH: f.directory }), /not found on PATH/);
        assert.throws(() => resolveRgExecutable({ Path: bin }), /not found on PATH/);
    });

let installedRg = null;

try {
    installedRg = resolveRgExecutable();
} catch {
    // Unit tests do not require ripgrep to be installed.
}

test("Real ripgrep searches an explicit directory without reading stdin", {
    skip: !installedRg, timeout: 20000
}, async t => {
    const f = fixture(t);
    const output = [];
    const runner = createRgTool();

    const result = await runner.run({
        path: "src", pattern: "class Mesh",
        context: "1", globs: '["*.cpp"]'
    }, {
        cwd: f.cwd, signal: AbortSignal.timeout(10000),
        nativeInteraction: true,
        onInputReady() { assert.fail("Unexpected interactive input capability."); },
        onOutput: text => output.push(text)
    });

    const text = output.join("");

    validateToolResult(result);
    assert.equal(result.ok, true, text);
    assert.match(text, /example\.cpp:2:class Mesh/);
    assert.match(text, /example\.cpp-1-before/);
    assert.match(text, /example\.cpp-3-after/);
    assert.doesNotMatch(text, /other\.txt/);
    assert.match(text, /\[rg exit 0\]/);
});

test("Real ripgrep no-match and invalid-regex exits remain distinct", {
    skip: !installedRg, timeout: 20000
}, async t => {
    const f = fixture(t);
    const runner = createRgTool();

    for (const [pattern, expected, exitCode] of [
        ["DOES_NOT_EXIST", true, 1],
        ["[", false, 2]
    ]) {
        const output = [];

        const result = await runner.run({ path: "src", pattern }, {
            cwd: f.cwd, signal: AbortSignal.timeout(10000),
            onOutput: text => output.push(text)
        });

        validateToolResult(result);
        assert.equal(result.ok, expected, output.join(""));
        assert.match(output.join(""), new RegExp(`\\[rg exit ${exitCode}\\]`));
    }
});