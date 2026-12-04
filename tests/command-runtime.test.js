const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { selectRuntimeName, getCommandRuntime } = require("../shell/command-runtime");
const { createPowerShellRun, attachPowerShellStreams } = require("../shell/powershell");
const { createBashRun, attachBashStreams } = require("../shell/bash");

test("Generic commands select the native Windows PowerShell runtime", () => {
    for (const command of ["shell", "exec", "git", "pwsh"]) {
        assert.equal(selectRuntimeName(command, "win32"), "powershell");
    }
});

test("Generic commands select the native Linux Bash runtime", () => {
    for (const command of ["shell", "exec", "git", "bash"]) {
        assert.equal(selectRuntimeName(command, "linux"), "bash");
    }
});

test("Explicit Bash execution is unavailable on Windows", () => {
    assert.throws(() => selectRuntimeName("bash", "win32"), /bash tool is unavailable on Windows/);
});

test("Explicit PowerShell execution is unavailable on Linux", () => {
    assert.throws(() => selectRuntimeName("pwsh", "linux"), /pwsh tool is unavailable on Linux/);
});

test("Unsupported operating systems have no implicit interpreter fallback", () => {
    for (const platform of ["darwin", "freebsd", "aix", "unknown"]) {
        for (const command of ["shell", "exec", "git", "pwsh", "bash"]) {
            assert.throws(() => selectRuntimeName(command, platform), /unsupported on platform/);
        }
    }
});

test("Unknown command runtime types are rejected", () => {
    for (const command of ["", "sh", "cmd", "PowerShell", null, undefined]) {
        assert.throws(() => selectRuntimeName(command, "linux"), /Unknown command runtime type/);
        assert.throws(() => selectRuntimeName(command, "win32"), /Unknown command runtime type/);
    }
});

test("The active native runtime exposes a consistent immutable interface", {
    skip: !["win32", "linux"].includes(process.platform)
}, () => {
    const windows = process.platform === "win32";
    const expectedName = windows ? "powershell" : "bash";
    const expectedPrepare = windows ? createPowerShellRun : createBashRun;
    const expectedAttach = windows ? attachPowerShellStreams : attachBashStreams;

    assert.equal(typeof expectedPrepare, "function");
    assert.equal(typeof expectedAttach, "function");

    const first = getCommandRuntime("shell");

    for (const command of ["shell", "exec", "git", windows ? "pwsh" : "bash"]) {
        const runtime = getCommandRuntime(command);

        assert.equal(Object.isFrozen(runtime), true);
        assert.equal(runtime.name, expectedName);
        assert.equal(runtime.platform, process.platform);
        assert.equal(path.isAbsolute(runtime.executable), true);
        assert.equal(typeof runtime.version, "string");
        assert.ok(runtime.version.length > 0);
        assert.equal(runtime.executable, first.executable);
        assert.equal(runtime.version, first.version);
        assert.equal(runtime.prepare, expectedPrepare);
        assert.equal(runtime.attachStreams, expectedAttach);
    }
});

test("Unavailable native tools fail without falling back to another interpreter", {
    skip: !["win32", "linux"].includes(process.platform)
}, () => {
    const command = process.platform === "win32" ? "bash" : "pwsh";

    assert.throws(() => getCommandRuntime(command), /tool is unavailable/);
});