const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const worker = path.resolve(__dirname, "../extensions/tool-worker.js");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-worker-"));
    const directory = fs.realpathSync.native(temporary);
    const extension = path.join(directory, "tool");
    const cwd = path.join(directory, "project");

    fs.mkdirSync(extension);
    fs.mkdirSync(cwd);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const entrypoint = path.join(extension, "index.cjs");

    function implementation(source) {
        fs.writeFileSync(entrypoint, source);
    }

    function request(overrides = {}) {
        return { entrypoint, args: {}, payload: null, ...overrides };
    }

    return { directory, extension, cwd, entrypoint, implementation, request };
}

function launch(t, fixture, request, executable = process.execPath) {
    return new Promise((resolve, reject) => {
        const child = spawn(executable, [worker], {
            cwd: fixture.cwd,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe", "ipc"]
        });

        const messages = [];
        let stdout = "";
        let stderr = "";

        t.after(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill();
        });

        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");

        child.stdout.on("data", chunk => { stdout += chunk; });
        child.stderr.on("data", chunk => { stderr += chunk; });
        child.on("message", message => messages.push(message));
        child.once("error", reject);

        child.once("close", (code, signal) => {
            resolve({ code, signal, messages, stdout, stderr });
        });

        child.send(request, error => {
            if (error) reject(error);
        });
    });
}

function resultOf(run) {
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.signal, null);
    assert.equal(run.messages.length, 1);
    assert.equal(run.messages[0].type, "result");

    return run.messages[0].result;
}

test("Worker executes a tool in the project directory with exact typed arguments and payload", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = ({ args, payload, cwd }) => {
    const fs = require("node:fs");
    fs.writeFileSync("result.txt", payload);
    console.log("ordinary stdout");
    console.error("ordinary stderr");

    return {
        ok: true,
        output: JSON.stringify({ args, payload, cwd })
    };
};
`);

    const args = { name: "Grüße 世界", count: 10, enabled: false };
    const payload = "first\r\nsecond\n  last  ";

    const run = await launch(t, f, f.request({ args, payload }));
    const result = resultOf(run);

    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(result.output), { args, payload, cwd: f.cwd });
    assert.equal(fs.readFileSync(path.join(f.cwd, "result.txt"), "utf8"), payload);
    assert.equal(fs.existsSync(path.join(f.extension, "result.txt")), false);
    assert.match(run.stdout, /ordinary stdout/);
    assert.match(run.stderr, /ordinary stderr/);
});

test("Worker awaits asynchronous implementations and resolves helpers relative to the entrypoint", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    fs.mkdirSync(path.join(f.extension, "lib"));
    fs.writeFileSync(path.join(f.extension, "lib", "helper.cjs"), `
module.exports = value => "helper:" + value;
`);

    f.implementation(`
const helper = require("./lib/helper.cjs");

module.exports = async ({ args }) => {
    await new Promise(resolve => setTimeout(resolve, 25));
    return { ok: true, output: helper(args.value), exitCode: 0 };
};
`);

    const run = await launch(t, f, f.request({ args: { value: "example" } }));

    assert.deepEqual(resultOf(run), {
        ok: true, output: "helper:example", exitCode: 0
    });
});

test("Worker preserves a structured tool failure independently of the worker exit code", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = () => ({
    ok: false,
    error: "Requested operation failed.",
    output: "Partial result",
    exitCode: 7
});
`);

    const run = await launch(t, f, f.request());

    assert.deepEqual(resultOf(run), {
        ok: false,
        error: "Requested operation failed.",
        output: "Partial result",
        exitCode: 7
    });
});

test("Worker rejects malformed results and unsupported result metadata", {
    timeout: 15000
}, async t => {
    const f = fixture(t);

    const cases = [
        ["undefined", /result object/],
        ["null", /result object/],
        ["({})", /boolean ok/],
        ['({ ok: true, output: 123 })', /output must be a string/],
        ['({ ok: false })', /require an error message/],
        ['({ ok: true, exitCode: 2 })', /nonzero exit code/],
        ['({ ok: true, structuralPrefixChars: 1 })', /Unsupported dynamic tool result field/],
        ['({ ok: true, output: "test", rootChanged: true })', /Unsupported dynamic tool result field/]
    ];

    for (const [expression, expected] of cases) {
        f.implementation(`module.exports = () => ${expression};`);

        const run = await launch(t, f, f.request());
        const result = resultOf(run);

        assert.equal(result.ok, false, expression);
        assert.match(result.error, expected);
    }
});

test("Worker reports implementation loading errors and execution exceptions", {
    timeout: 15000
}, async t => {
    const f = fixture(t);

    const cases = [
        ['throw new Error("LOAD_FAILURE");', /LOAD_FAILURE/],
        ['module.exports = {};', /must export a function/],
        ['module.exports = () => { throw new Error("RUN_FAILURE"); };', /RUN_FAILURE/],
        ['module.exports = async () => { throw new Error("ASYNC_FAILURE"); };', /ASYNC_FAILURE/],
        ['module.exports = (', /Unexpected|SyntaxError/]
    ];

    for (const [source, expected] of cases) {
        f.implementation(source);

        const run = await launch(t, f, f.request());
        const result = resultOf(run);

        assert.equal(result.ok, false);
        assert.match(result.error, expected);
    }
});

test("Invalid worker requests are rejected before importing implementation code", {
    timeout: 15000
}, async t => {
    const f = fixture(t);
    const marker = path.join(f.cwd, "unexpected.txt");

    f.implementation(`
require("node:fs").writeFileSync("unexpected.txt", "loaded");
module.exports = () => ({ ok: true });
`);

    const requests = [
        f.request({ args: null }),
        f.request({ args: { count: 1.5 } }),
        f.request({ args: { invalid: {} } }),
        f.request({ payload: 123 }),
        f.request({ entrypoint: "index.cjs" }),
        { ...f.request(), unknown: true }
    ];

    for (const request of requests) {
        const run = await launch(t, f, request);

        assert.equal(resultOf(run).ok, false);
        assert.equal(fs.existsSync(marker), false);
    }
});

test("Installed Electron executable can run a dynamic tool worker in Node mode", {
    timeout: 20000
}, async t => {
    const f = fixture(t);
    const executable = require("electron");

    assert.equal(typeof executable, "string");
    assert.equal(path.isAbsolute(executable), true);

    f.implementation(`
module.exports = ({ args }) => ({
    ok: true,
    output: JSON.stringify({
        value: args.value,
        node: process.versions.node,
        electron: process.versions.electron ?? null
    })
});
`);

    const run = await launch(t, f, f.request({
        args: { value: "embedded-node-runtime" }
    }), executable);

    const result = resultOf(run);

    assert.equal(result.ok, true);

    const metadata = JSON.parse(result.output);

    assert.equal(metadata.value, "embedded-node-runtime");
    assert.equal(typeof metadata.node, "string");
    assert.ok(metadata.node.length > 0);

    console.log("Electron executable successfully launched the worker:", metadata);
});