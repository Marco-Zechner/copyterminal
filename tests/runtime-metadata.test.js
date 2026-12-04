const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { describePlatform, formatRuntimeMetadata } = require("../shell/runtime-metadata");
const { getRuntimeInfo, getCommandRuntime } = require("../shell/command-runtime");
const agent = require("../agent");

test("Runtime metadata describes both supported operating systems", () => {
    assert.deepEqual(describePlatform("win32"), {
        platform: "win32", name: "powershell", language: "powershell",
        workspaceLabel: "Shell", nativeScriptTool: "pwsh", unavailableScriptTool: "bash"
    });

    assert.deepEqual(describePlatform("linux"), {
        platform: "linux", name: "bash", language: "bash",
        workspaceLabel: "Bash", nativeScriptTool: "bash", unavailableScriptTool: "pwsh"
    });

    assert.equal(describePlatform("darwin").name, null);
    assert.equal(describePlatform("darwin").nativeScriptTool, null);
});

test("Runtime metadata formats available, unavailable and unknown runtimes", () => {
    assert.deepEqual(formatRuntimeMetadata({
        ...describePlatform("linux"), ok: true, version: "5.2.32"
    }), [
        "platform: linux", "runtime: bash", "runtime-version: 5.2.32"
    ]);

    assert.deepEqual(formatRuntimeMetadata({
        ...describePlatform("win32"), ok: false
    }), [
        "platform: win32", "runtime: powershell", "runtime-version: unavailable"
    ]);

    assert.deepEqual(formatRuntimeMetadata(undefined), [
        "platform: unknown", "runtime: unknown", "runtime-version: unknown"
    ]);
});

test("Actual runtime metadata agrees with the native command runtime", {
    skip: !["win32", "linux"].includes(process.platform)
}, () => {
    const info = getRuntimeInfo();
    const runtime = getCommandRuntime("shell");

    assert.equal(info.ok, true, info.error);
    assert.equal(info.platform, process.platform);
    assert.equal(info.name, runtime.name);
    assert.equal(info.version, runtime.version);
    assert.equal(info.executable, runtime.executable);
    assert.ok(path.isAbsolute(info.executable));
    assert.equal(Object.hasOwn(info, "prepare"), false);
    assert.equal(Object.hasOwn(info, "attachStreams"), false);
    assert.deepEqual(JSON.parse(JSON.stringify(info)), info);
});

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-runtime-info-"));

    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

    return cwd;
}

function runAgent(cwd, runtimeInfo) {
    const frames = [];

    return new Promise((resolve, reject) => {
        const started = agent.run({
            cwd, runtimeInfo,
            input: "@agent-start\n~~:echo METADATA_PROBE\n@agent-end",
            onOutput(text, metadata) {
                if (!metadata?.event) frames.push(text);
            },
            onExit(exit) {
                resolve({ exit, output: frames.join("") });
            }
        });

        if (!started.ok) reject(new Error(started.error));
    });
}

test("Agent run metadata identifies the platform and unavailable script tool", async t => {
    const cwd = fixture(t);

    for (const platform of ["win32", "linux"]) {
        const profile = describePlatform(platform);
        const info = { ...profile, ok: true, version: "test-version" };

        const result = await runAgent(cwd, info);

        assert.equal(result.exit.code, 0, result.output);
        assert.ok(result.output.includes(`platform: ${platform}\r\n`));
        assert.ok(result.output.includes(`runtime: ${profile.name}\r\n`));
        assert.ok(result.output.includes("runtime-version: test-version\r\n"));
        assert.ok(result.output.includes(`Platform-unavailable tools: ${profile.unavailableScriptTool}\r\n`));

        const available = result.output.match(/^Available tools: (.+)$/m)[1].trim().split(", ");

        assert.ok(available.includes("pwsh"));
        assert.ok(available.includes("bash"));
        assert.match(result.output, /METADATA_PROBE/);
        assert.doesNotMatch(result.output, /^powershell-version:/m);
    }
});

test("Unavailable command runtime does not prevent non-process Agent tools", async t => {
    const cwd = fixture(t);

    const result = await runAgent(cwd, {
        ...describePlatform(process.platform),
        ok: false, error: "Synthetic unavailable runtime"
    });

    assert.equal(result.exit.code, 0, result.output);
    assert.match(result.output, /^runtime-version: unavailable\r?$/m);
    assert.match(result.output, /METADATA_PROBE/);
});