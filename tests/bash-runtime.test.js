const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { spawnSync } = require("node:child_process");

const {
    createBashRuntimeResolver, getBashRuntime, parseBashVersion
} = require("../shell/bash-runtime");

const {
    createBashEnvironment, createBashRun, attachBashStreams
} = require("../shell/bash");

const linuxOnly = { skip: process.platform !== "linux" };

test("Bash version parsing preserves release metadata", () => {
    assert.deepEqual(parseBashVersion("5.2.32(1)-release\n"), {
        version: "5.2.32(1)-release", major: 5, minor: 2, patch: 32
    });

    assert.equal(parseBashVersion("5.3.0").version, "5.3.0");

    for (const value of [null, "", "GNU Bash", "5.2", "0.1.2", "5.2.999999999999999999999"]) {
        assert.throws(() => parseBashVersion(value), /Invalid Bash version/);
    }
});

test("Bash runtime discovery rejects unsupported operating systems without probing", () => {
    for (const platform of ["win32", "darwin"]) {
        const resolver = createBashRuntimeResolver({
            platform,
            inspect: () => assert.fail("Unexpected executable inspection"),
            probe: () => assert.fail("Unexpected runtime probe")
        });

        assert.throws(() => resolver.resolve(), /only supported on Linux/);
    }
});

test("Bash runtime discovery resolves native candidates and caches successful validation", () => {
    const inspected = [];
    const probed = [];

    const resolver = createBashRuntimeResolver({
        platform: "linux",
        inspect(candidate) {
            inspected.push(candidate);
            return candidate === "/usr/bin/bash" ? null : "/usr/bin/bash";
        },
        probe(executable) {
            probed.push(executable);
            return "5.2.32(1)-release";
        }
    });

    const first = resolver.resolve();
    const second = resolver.resolve();

    assert.equal(first, second);
    assert.equal(Object.isFrozen(first), true);
    assert.equal(first.executable, "/usr/bin/bash");
    assert.equal(first.version, "5.2.32(1)-release");

    assert.deepEqual(inspected, ["/usr/bin/bash", "/bin/bash"]);
    assert.deepEqual(probed, ["/usr/bin/bash"]);
});

test("Bash runtime discovery rejects relative executable paths", () => {
    const resolver = createBashRuntimeResolver({
        platform: "linux",
        inspect: () => "bash",
        probe: () => assert.fail("Relative executable must not be probed")
    });

    assert.throws(() => resolver.resolve(), /non-absolute executable path/);
});

test("Bash runtime discovery reports unavailable interpreters", () => {
    const resolver = createBashRuntimeResolver({
        platform: "linux",
        inspect: () => null,
        probe: () => assert.fail("Unexpected runtime probe")
    });

    assert.throws(() => resolver.resolve(), /Bash could not be located/);
});

test("Failed Bash validation is not cached and canonical aliases are not probed twice", () => {
    let calls = 0;

    const resolver = createBashRuntimeResolver({
        platform: "linux",
        inspect: () => "/usr/bin/bash",
        probe() {
            calls++;

            if (calls === 1) throw new Error("Probe failed");

            return "5.2.32";
        }
    });

    assert.throws(() => resolver.resolve(), /Probe failed/);
    assert.equal(calls, 1);

    assert.equal(resolver.resolve().version, "5.2.32");
    assert.equal(calls, 2);
});

test("Bash environment excludes inherited startup and option settings", () => {
    const original = {
        PATH: "/custom/bin:/usr/bin",
        HOME: "/home/test",
        CUSTOM_VALUE: "preserved",
        BASH_ENV: "/tmp/startup",
        ENV: "/tmp/startup",
        SHELLOPTS: "errexit:nounset:pipefail",
        BASHOPTS: "expand_aliases",
        BASH_COMPAT: "4.2",
        POSIXLY_CORRECT: "1",
        "BASH_FUNC_example%%": "() { echo unexpected; }"
    };

    const env = createBashEnvironment(original);

    assert.equal(env.PATH, original.PATH);
    assert.equal(env.HOME, original.HOME);
    assert.equal(env.CUSTOM_VALUE, "preserved");
    assert.equal(env.LC_ALL, "C.UTF-8");

    for (const name of Object.keys(original).filter(name =>
        name.startsWith("BASH") || ["ENV", "SHELLOPTS", "POSIXLY_CORRECT"].includes(name))) {
        assert.equal(Object.hasOwn(env, name), false, name);
    }

    assert.equal(original.BASH_ENV, "/tmp/startup");
});

test("Bash script preparation uses UTF-8 without BOM and normalizes CRLF", t => {
    const prepared = createBashRun("\uFEFFprintf 'Grüße\\n'\r\nprintf 'done\\n'\r\n");
    t.after(() => prepared.cleanup());

    assert.deepEqual(prepared.args.slice(0, -1), ["--noprofile", "--norc", "--"]);

    const file = prepared.args.at(-1);

    assert.deepEqual(fs.readFileSync(file), Buffer.from("printf 'Grüße\\n'\nprintf 'done\\n'\n", "utf8"));

    prepared.cleanup();
    prepared.cleanup();

    assert.equal(fs.existsSync(path.dirname(file)), false);
});

test("Bash script preparation preserves ordinary script content and final newline behavior", t => {
    const source = "printf '%s\\n' 'literal\\path'";
    const prepared = createBashRun(source);

    t.after(() => prepared.cleanup());

    assert.equal(fs.readFileSync(prepared.args.at(-1), "utf8"), source);
    assert.throws(() => createBashRun(null), /requires a script/);
});

test("Bash streams preserve split UTF-8 characters and stream prompts immediately", () => {
    const child = { stdout: new PassThrough(), stderr: new PassThrough() };
    const displayed = [];
    const original = [];

    const streams = attachBashStreams(child,
        (text, metadata) => displayed.push({ text, metadata }),
        (text, source) => original.push({ text, source }));

    child.stderr.write(Buffer.from("Input: "));

    assert.deepEqual(original, [{ text: "Input: ", source: "stderr" }]);

    const bytes = Buffer.from("Grüße\n", "utf8");

    for (const byte of bytes) child.stdout.write(Buffer.from([byte]));

    assert.equal(original.filter(item => item.source === "stdout").map(item => item.text).join(""), "Grüße\n");

    assert.equal(streams.finish(), null);
    assert.equal(streams.finish(), null);

    assert.ok(displayed.every(item => item.metadata.stream === "processed"));
    assert.equal(displayed.map(item => item.text).join(""), "Input: Grüße\n");
});

test("Bash does not interpret ordinary stderr as PowerShell diagnostics", () => {
    const child = { stdout: new PassThrough(), stderr: new PassThrough() };
    let output = "";

    const streams = attachBashStreams(child, text => { output += text; });

    const message = '[CopyTerminal diagnostic] {"type":"error","message":"literal text"}\n';

    child.stderr.write(Buffer.from(message));

    assert.equal(streams.finish(), null);
    assert.equal(output, message);
});

test("Native Linux Bash runtime is available and validated", linuxOnly, () => {
    const runtime = getBashRuntime();

    assert.equal(path.isAbsolute(runtime.executable), true);
    assert.equal(fs.statSync(runtime.executable).isFile(), true);
    assert.ok(runtime.major >= 1);
    assert.equal(getBashRuntime(), runtime);
});

function executeBash(t, source, { input = "", env = process.env } = {}) {
    const runtime = getBashRuntime();
    const prepared = createBashRun(source, { env });

    t.after(() => prepared.cleanup());

    const result = spawnSync(runtime.executable, prepared.args, {
        cwd: path.dirname(prepared.args.at(-1)),
        env: prepared.env,
        input,
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 64 * 1024
    });

    if (result.error) throw result.error;

    return result;
}

test("Native Bash preserves standard exit and pipeline semantics", linuxOnly, t => {
    const result = executeBash(t, [
        "false",
        "false | true",
        'printf "recovered:%s\\n" "${COPYTERMINAL_UNSET_TEST_VALUE-}"',
        "printf 'warning\\n' >&2"
    ].join("\n"), {
        env: { ...process.env, SHELLOPTS: "errexit:nounset:pipefail" }
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "recovered:\n");
    assert.equal(result.stderr, "warning\n");
});

test("Native Bash preserves explicit nonzero exit status", linuxOnly, t => {
    const result = executeBash(t, "printf 'before exit\\n'; exit 7");

    assert.equal(result.status, 7);
    assert.equal(result.stdout, "before exit\n");
});

test("Native Bash accepts redirected input and observes EOF", linuxOnly, t => {
    const result = executeBash(t, [
        'IFS= read -r value || exit 2',
        'printf "received:%s\\n" "$value"',
        'if IFS= read -r extra; then exit 3; fi',
        "printf 'EOF\\n'"
    ].join("\n"), { input: "Grüße\\literal\n" });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "received:Grüße\\literal\nEOF\n");
});

test("Native Bash does not execute inherited BASH_ENV or imported functions", linuxOnly, t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-bash-env-test-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    const startup = path.join(directory, "startup.sh");

    fs.writeFileSync(startup, "printf 'UNEXPECTED_STARTUP\\n'; exit 99\n");

    const result = executeBash(t, [
        "if declare -F unexpected_function >/dev/null; then exit 98; fi",
        "printf 'SCRIPT_ONLY\\n'"
    ].join("\n"), {
        env: {
            ...process.env,
            BASH_ENV: startup,
            "BASH_FUNC_unexpected_function%%": "() { printf 'unexpected'; }"
        }
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "SCRIPT_ONLY\n");
});