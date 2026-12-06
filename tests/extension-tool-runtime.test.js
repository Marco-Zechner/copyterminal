const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { buildExtensionCatalog } = require("../extensions/catalog");
const { runDynamicTool } = require("../extensions/tool-runtime");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-tool-runtime-"));
    const directory = fs.realpathSync.native(temporary);
    const root = path.join(directory, "tools");
    const extension = path.join(root, "example");
    const cwd = path.join(directory, "project");

    fs.mkdirSync(extension, { recursive: true });
    fs.mkdirSync(cwd);

    fs.writeFileSync(path.join(extension, "help.md"), "# Example");

    const controller = new AbortController();

    t.after(() => {
        controller.abort();
        fs.rmSync(temporary, {
            recursive: true, force: true, maxRetries: 5, retryDelay: 100
        });
    });

    function manifest(overrides = {}) {
        fs.writeFileSync(path.join(extension, "extension.json"), JSON.stringify({
            version: 1,
            kind: "tools",
            id: "example",
            definition: {
                description: "Test dynamic tool execution.",
                runtime: "node",
                entrypoint: "index.cjs",
                platforms: ["win32", "linux"],
                arguments: [
                    { name: "name", type: "string", required: true },
                    { name: "count", type: "integer", default: 3 },
                    { name: "enabled", type: "boolean", default: false }
                ],
                payload: "text",
                ...overrides
            }
        }));
    }

    function implementation(source) {
        fs.writeFileSync(path.join(extension, "index.cjs"), source);
    }

    async function entry() {
        const catalog = await buildExtensionCatalog("tools", root);

        assert.equal(catalog.entries.length, 1);
        assert.equal(catalog.entries[0].status, "metadata-ready");

        return catalog.entries[0];
    }

    async function run({
        args = { name: "example" }, payload = "", context = {},
        options = {}, catalogEntry
    } = {}) {
        const output = [];
        const observed = [];

        const result = await runDynamicTool(catalogEntry ?? await entry(), args, payload, {
            cwd,
            signal: controller.signal,
            onOutput(text, metadata) {
                output.push({ text, metadata });
            },
            onTestOutput(text, source) {
                observed.push({ text, source });
            },
            ...context
        }, options);

        return {
            result, output, observed,
            text: output.map(item => item.text).join("")
        };
    }

    manifest();
    implementation('module.exports = () => ({ ok: true });');

    return {
        directory, root, extension, cwd, controller,
        manifest, implementation, entry, run
    };
}

test("Managed runtime normalizes arguments and streams both process output and returned output", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = ({ args, payload, cwd }) => {
    console.log("START");
    console.error("DIAGNOSTIC");

    return {
        ok: true,
        exitCode: 0,
        output: JSON.stringify({ args, payload, cwd })
    };
};
`);

    const payload = "first\\r\\nsecond\\n世界";

    const run = await f.run({
        args: { name: "Grüße 世界", count: "12" },
        payload
    });

    assert.deepEqual(run.result, { ok: true, exitCode: 0 });

    const final = run.output.at(-1);

    assert.deepEqual(JSON.parse(final.text), {
        args: { name: "Grüße 世界", count: 12, enabled: false },
        payload,
        cwd: f.cwd
    });

    assert.ok(run.output.every(item => item.metadata.kind === "content"));
    assert.match(run.text, /START/);
    assert.match(run.text, /DIAGNOSTIC/);

    assert.match(run.observed.filter(item => item.source === "stdout").map(item => item.text).join(""), /START/);
    assert.match(run.observed.filter(item => item.source === "stderr").map(item => item.text).join(""), /DIAGNOSTIC/);

    assert.equal(Object.hasOwn(run.result, "output"), false);
});

test("UTF-8 characters split across stream chunks are preserved", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = async () => {
    const bytes = Buffer.from("A世界😀B", "utf8");

    for (const byte of bytes) {
        process.stdout.write(Buffer.from([byte]));
        await new Promise(resolve => setTimeout(resolve, 5));
    }

    return { ok: true };
};
`);

    const run = await f.run();

    assert.equal(run.result.ok, true);
    assert.equal(run.text, "A世界😀B");
});

test("Managed runtime preserves structured failures and streams their partial output", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = () => ({
    ok: false,
    error: "Operation failed.",
    exitCode: 7,
    output: "Partial result"
});
`);

    const run = await f.run();

    assert.deepEqual(run.result, {
        ok: false, error: "Operation failed.", exitCode: 7
    });

    assert.equal(run.text, "Partial result");
});

test("Invalid arguments and unsupported platforms fail before loading implementation code", {
    timeout: 10000
}, async t => {
    const f = fixture(t);
    const marker = path.join(f.cwd, "unexpected.txt");

    f.implementation(`
require("node:fs").writeFileSync("unexpected.txt", "loaded");
module.exports = () => ({ ok: true });
`);

    const cases = [
        { args: {} },
        { args: { name: "test", count: "1.5" } },
        { args: { name: "test", unknown: "value" } },
        { payload: null }
    ];

    for (const options of cases) {
        const run = await f.run(options);

        assert.equal(run.result.ok, false);
        assert.equal(fs.existsSync(marker), false);
    }

    f.manifest({
        platforms: [process.platform === "win32" ? "linux" : "win32"]
    });

    const unsupported = await f.run();

    assert.equal(unsupported.result.ok, false);
    assert.match(unsupported.result.error, /unavailable on platform/);
    assert.equal(fs.existsSync(marker), false);
});

test("A missing entrypoint or invalid project directory produces a structured failure", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    const badDirectory = await f.run({
        context: { cwd: "relative-directory" }
    });

    assert.equal(badDirectory.result.ok, false);
    assert.match(badDirectory.result.error, /absolute project directory/);

    const missingDirectory = await f.run({
        context: { cwd: path.join(f.directory, "missing-project") }
    });

    assert.equal(missingDirectory.result.ok, false);

    const entry = await f.entry();

    fs.unlinkSync(path.join(f.extension, "index.cjs"));

    const missingImplementation = await f.run({ catalogEntry: entry });

    assert.equal(missingImplementation.result.ok, false);
    assert.match(missingImplementation.result.error, /missing/);
});

test("Runtime spawn errors settle without reporting successful execution", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    const run = await f.run({
        options: { executable: path.join(f.directory, "missing-runtime.exe") }
    });

    assert.equal(run.result.ok, false);
    assert.match(run.result.error, /ENOENT|spawn/);
});

test("Worker exit without a result is rejected even when its exit code is zero", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = () => {
    console.log("EXITING");
    process.exit(0);
};
`);

    const run = await f.run();

    assert.equal(run.result.ok, false);
    assert.match(run.result.error, /without returning a result/);
    assert.match(run.text, /EXITING/);
});

test("Nonzero worker exit is not confused with an ordinary structured tool failure", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation("module.exports = () => process.exit(9);");

    const run = await f.run();

    assert.equal(run.result.ok, false);
    assert.equal(run.result.exitCode, 9);
    assert.match(run.result.error, /worker exited with 9/);
});

test("Malformed or duplicate worker protocol messages are rejected", {
    timeout: 20000
}, async t => {
    const f = fixture(t);

    for (const source of [
        `
module.exports = () => {
    process.send({ type: "unexpected" });
    return { ok: true };
};
`,
        `
module.exports = () => {
    process.send({ type: "result", result: { ok: true } });
    return { ok: true };
};
`,
        `
module.exports = () => {
    process.send({
        type: "result",
        result: { ok: true, structuralPrefixChars: 10 }
    });

    return { ok: true };
};
`
    ]) {
        f.implementation(source);

        const run = await f.run();

        assert.equal(run.result.ok, false);
        assert.match(run.result.error, /Invalid dynamic tool worker message|multiple results|Unsupported dynamic tool result field/);
    }
});

test("A worker must finish successfully after sending its result", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = () => {
    setTimeout(() => process.exit(8), 100);
    return { ok: true, output: "UNCONFIRMED_RESULT" };
};
`);

    const run = await f.run();

    assert.equal(run.result.ok, false);
    assert.equal(run.result.exitCode, 8);
    assert.equal(run.text.includes("UNCONFIRMED_RESULT"), false);
});

test("A pre-aborted invocation does not load the implementation", {
    timeout: 10000
}, async t => {
    const f = fixture(t);

    f.implementation(`
require("node:fs").writeFileSync("unexpected.txt", "loaded");
module.exports = () => ({ ok: true });
`);

    f.controller.abort();

    const run = await f.run();

    assert.equal(run.result.ok, false);
    assert.match(run.result.error, /cancelled before starting/);
    assert.equal(fs.existsSync(path.join(f.cwd, "unexpected.txt")), false);
});

test("Abort cancels an active worker and a subsequent invocation can run normally", {
    timeout: 15000
}, async t => {
    const f = fixture(t);
    let output = "";
    let requested = false;

    f.implementation(`
module.exports = async () => {
    console.log("READY");
    await new Promise(resolve => setTimeout(resolve, 10000));
    require("node:fs").writeFileSync("unexpected.txt", "late write");
    return { ok: true };
};
`);

    const cancelled = await f.run({
        context: {
            onOutput(text) {
                output += text;

                if (!requested && output.includes("READY")) {
                    requested = true;
                    f.controller.abort();
                    f.controller.abort();
                }
            }
        }
    });

    assert.equal(requested, true);
    assert.equal(cancelled.result.ok, false);
    assert.match(cancelled.result.error, /cancelled/);
    assert.equal(fs.existsSync(path.join(f.cwd, "unexpected.txt")), false);

    f.implementation('module.exports = () => ({ ok: true, output: "RECOVERED" });');

    const recovered = await f.run({
        context: { signal: new AbortController().signal }
    });

    assert.equal(recovered.result.ok, true);
    assert.equal(recovered.text, "RECOVERED");
});

test("Cancellation terminates ordinary child processes launched by the worker", {
    timeout: 20000
}, async t => {
    const f = fixture(t);
    const marker = path.join(f.cwd, "descendant-survived.txt");
    let output = "";
    let requested = false;

    f.implementation(`
const { spawn } = require("node:child_process");

module.exports = async () => {
    const child = spawn(process.execPath, ["-e", ${JSON.stringify(`
setTimeout(() => {
    require("node:fs").writeFileSync(${JSON.stringify(marker)}, "unexpected");
}, 3000);
`)}], { stdio: "ignore", windowsHide: true });

    await new Promise((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
    });

    console.log("DESCENDANT_READY");

    await new Promise(resolve => setTimeout(resolve, 10000));

    return { ok: true };
};
`);

    const run = await f.run({
        context: {
            onOutput(text) {
                output += text;

                if (!requested && output.includes("DESCENDANT_READY")) {
                    requested = true;
                    f.controller.abort();
                }
            }
        }
    });

    assert.equal(requested, true);
    assert.equal(run.result.ok, false);
    assert.match(run.result.error, /cancelled/);

    await new Promise(resolve => setTimeout(resolve, 3500));

    assert.equal(fs.existsSync(marker), false, output);
});

test("The managed runtime also works through the installed Electron executable", {
    timeout: 20000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = ({ args }) => ({
    ok: true,
    output: JSON.stringify({
        value: args.name,
        electron: process.versions.electron ?? null,
        node: process.versions.node
    })
});
`);

    const run = await f.run({
        options: { executable: require("electron") }
    });

    assert.equal(run.result.ok, true);

    const metadata = JSON.parse(run.text);

    assert.equal(metadata.value, "example");
    assert.equal(typeof metadata.electron, "string");
    assert.equal(typeof metadata.node, "string");
});

test("An output callback failure cancels execution and becomes a structured failure", {
    timeout: 15000
}, async t => {
    const f = fixture(t);

    f.implementation(`
module.exports = async () => {
    console.log("START");
    await new Promise(resolve => setTimeout(resolve, 10000));
    return { ok: true };
};
`);

    const run = await f.run({
        context: {
            onOutput() {
                throw new Error("OUTPUT_CALLBACK_FAILURE");
            }
        }
    });

    assert.equal(run.result.ok, false);
    assert.match(run.result.error, /OUTPUT_CALLBACK_FAILURE/);
});