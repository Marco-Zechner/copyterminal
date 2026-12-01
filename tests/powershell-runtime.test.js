const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const {
    createRuntimeResolver, getPowerShellRuntime, getCandidates, parseVersion
} = require("../shell/runtime");

const standardDirectory = "C:\\Program Files";
const standardExecutable = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";

function fixture(options = {}) {
    const inspected = [];
    const probed = [];

    const resolver = createRuntimeResolver({
        platform: "win32",
        env: {
            ProgramFiles: standardDirectory,
            PATH: "C:\\UntrustedProject"
        },
        inspect(executable) {
            inspected.push(executable);

            return executable;
        },
        probe(executable) {
            probed.push(executable);

            return "7.6.10|Core";
        },
        ...options
    });

    return { resolver, inspected, probed };
}

test("Standard MSI installation is discovered without searching PATH", () => {
    const f = fixture();
    const result = f.resolver.resolve();

    assert.equal(result.executable, standardExecutable);
    assert.equal(result.version, "7.6.10");
    assert.equal(result.edition, "Core");
    assert.deepEqual(f.inspected, [standardExecutable]);
    assert.deepEqual(f.probed, [standardExecutable]);
});

test("Runtime candidates prioritize native Program Files and deduplicate aliases", () => {
    const candidates = getCandidates({
        ProgramW6432: "C:\\Program Files",
        ProgramFiles: "C:\\PROGRAM FILES",
        "ProgramFiles(x86)": "C:\\Program Files (x86)"
    });

    assert.equal(candidates.length, 2);
    assert.equal(candidates[0].toLowerCase(), standardExecutable.toLowerCase());
    assert.equal(candidates[1], "C:\\Program Files (x86)\\PowerShell\\7\\pwsh.exe");
});

test("Relative Program Files values and project PATH entries are ignored", () => {
    const candidates = getCandidates({
        ProgramW6432: ".",
        ProgramFiles: "relative\\directory",
        "ProgramFiles(x86)": "C:relative",
        PATH: "C:\\Project"
    });

    assert.deepEqual(candidates, []);
});

test("Runtime discovery uses the canonical inspected executable", () => {
    const actual = "D:\\Applications\\PowerShell\\7\\pwsh.exe";
    const probed = [];

    const f = fixture({
        inspect: () => actual,
        probe(executable) {
            probed.push(executable);

            return "7.6.10|Core";
        }
    });

    assert.equal(f.resolver.resolve().executable, actual);
    assert.deepEqual(probed, [actual]);
});

test("Validated runtime information is immutable and cached", () => {
    const f = fixture();

    const first = f.resolver.resolve();
    const second = f.resolver.resolve();

    assert.equal(first, second);
    assert.equal(Object.isFrozen(first), true);
    assert.equal(f.inspected.length, 1);
    assert.equal(f.probed.length, 1);
});

test("Supported stable PowerShell patch releases are accepted", () => {
    for (const patch of [0, 1, 10, 100]) {
        assert.deepEqual(parseVersion(`7.6.${patch}|Core`), {
            version: `7.6.${patch}`,
            edition: "Core",
            major: 7, minor: 6, patch
        });
    }
});

test("Unsupported versions, editions and previews are rejected", () => {
    for (const value of [
        "5.1.0|Desktop",
        "7.4.0|Core",
        "7.5.0|Core",
        "7.7.0|Core",
        "7.6.0-preview.1|Core",
        "7.6.0-rc.1|Core",
        "7.6.10|Desktop",
        "7.6|Core",
        "invalid",
        ""
    ]) {
        assert.throws(() => parseVersion(value), /unsupported/i, value);
    }
});

test("Missing runtime provides actionable installation guidance", () => {
    const f = fixture({ inspect: () => null });

    assert.throws(() => f.resolver.resolve(), /Install the official Windows MSI/);
    assert.deepEqual(f.probed, []);
});

test("Non-absolute inspected executables cannot be launched", () => {
    const f = fixture({ inspect: () => "pwsh.exe" });

    assert.throws(() => f.resolver.resolve(), /non-absolute executable path/);
    assert.deepEqual(f.probed, []);
});

test("Runtime probe failures are reported without a legacy fallback", () => {
    const f = fixture({
        probe() {
            throw new Error("Probe timed out");
        }
    });

    assert.throws(() => f.resolver.resolve(), /Probe timed out/);
    assert.equal(f.inspected.length, 1);
});

test("A failed candidate does not prevent discovery of another valid MSI installation", () => {
    const f = fixture({
        env: {
            ProgramW6432: "C:\\Program Files",
            ProgramFiles: "D:\\Program Files"
        },
        probe(executable) {
            return executable.startsWith("C:") ? "7.5.0|Core" : "7.6.10|Core";
        }
    });

    assert.equal(f.resolver.resolve().executable, "D:\\Program Files\\PowerShell\\7\\pwsh.exe");
});

test("Failed discovery can be retried after installation", () => {
    let installed = false;

    const f = fixture({
        inspect: executable => installed ? executable : null
    });

    assert.throws(() => f.resolver.resolve(), /could not be located/);

    installed = true;

    assert.equal(f.resolver.resolve().version, "7.6.10");
});

test("Non-Windows platforms fail explicitly", () => {
    const f = fixture({ platform: "linux" });

    assert.throws(() => f.resolver.resolve(), /requires Windows/);
    assert.deepEqual(f.inspected, []);
});

test("Actual installed PowerShell runtime is supported", {
    skip: process.platform !== "win32",
    timeout: 15000
}, () => {
    const result = getPowerShellRuntime();

    assert.ok(path.isAbsolute(result.executable));
    assert.equal(path.basename(result.executable).toLowerCase(), "pwsh.exe");
    assert.equal(result.major, 7);
    assert.equal(result.minor, 6);
    assert.equal(result.edition, "Core");
});