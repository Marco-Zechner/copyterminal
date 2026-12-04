const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { normalizeBashError, getLineRange } = require("../shell/bash-diagnostics");
const { createShellDiagnosticService, MAX_SOURCE_LENGTH } = require("../shell/diagnostics");

const linuxOnly = { skip: process.platform !== "linux", timeout: 15000 };

test("Bash diagnostic ranges preserve original UTF-16 offsets and CRLF", () => {
    const source = "\uFEFFprintf 'Grüße'\r\necho )\r\n";

    assert.deepEqual(getLineRange(source, 1), {
        start: 1, end: source.indexOf("\r")
    });

    assert.deepEqual(getLineRange(source, 2), {
        start: source.indexOf("echo )"),
        end: source.indexOf("echo )") + 6
    });

    assert.deepEqual(getLineRange(source, 3), {
        start: source.length, end: source.length
    });

    assert.deepEqual(getLineRange(source, 99), {
        start: source.length, end: source.length
    });

    const result = normalizeBashError(source, [
        "/usr/bin/bash: line 2: syntax error near unexpected token ')'",
        "/usr/bin/bash: line 2: source excerpt"
    ].join("\n"));

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.omitted, 0);

    const diagnostic = result.diagnostics[0];

    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.code, "BashSyntaxError");
    assert.equal(diagnostic.incomplete, false);
    assert.equal(source.slice(diagnostic.start, diagnostic.end), "echo )");
});

test("Bash EOF diagnostics retain valid source ranges", () => {
    const source = "if true; then";

    const result = normalizeBashError(
        source, "/usr/bin/bash: line 2: syntax error: unexpected end of file\n"
    );

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].incomplete, true);
    assert.equal(result.diagnostics[0].code, "BashUnexpectedEOF");
    assert.equal(result.diagnostics[0].start, source.length);
    assert.equal(result.diagnostics[0].end, source.length);
});

test("Unrecognized Bash parser failures do not invent diagnostics", () => {
    for (const stderr of ["", "Permission denied", "/usr/bin/bash: line 1: warning: ordinary warning"]) {
        const result = normalizeBashError("echo hello", stderr);

        assert.equal(result.ok, false);
        assert.equal(result.diagnostics, undefined);
    }
});

test("Bash validation does not apply PowerShell parse-context restrictions", async t => {
    const source = 'printf "%s" "using configuration #requires"';
    let calls = 0;

    const service = createShellDiagnosticService({
        platform: "linux",
        async execute(received) {
            calls++;
            assert.equal(received, source);
            return { ok: true, diagnostics: [], omitted: 0 };
        }
    });

    t.after(() => service.dispose());

    assert.deepEqual(await service.diagnose(source), {
        ok: true, diagnostics: [], omitted: 0
    });

    assert.equal(calls, 1);
});

test("PowerShell validation retains its external parse-context restriction", async t => {
    const service = createShellDiagnosticService({
        platform: "win32",
        execute() {
            assert.fail("Restricted source was sent to the validator");
        }
    });

    t.after(() => service.dispose());

    const result = await service.diagnose("using module Example");

    assert.equal(result.ok, false);
    assert.match(result.error, /external PowerShell parse-time context/);
});

test("Bash diagnostics retain source limits and disposal behavior", async t => {
    const service = createShellDiagnosticService({
        platform: "linux",
        execute() {
            assert.fail("Source exceeding the limit was sent to the validator");
        }
    });

    t.after(() => service.dispose());

    const oversized = await service.diagnose("x".repeat(MAX_SOURCE_LENGTH + 1));

    assert.equal(oversized.ok, false);
    assert.match(oversized.error, /Live Bash validation is limited/);

    service.dispose();

    assert.deepEqual(await service.diagnose("true"), {
        ok: false, error: "Bash validator is closed."
    });
});

test("Native Bash accepts valid multiline syntax including CRLF", linuxOnly, async t => {
    const service = createShellDiagnosticService();

    t.after(() => service.dispose());

    const source = "\uFEFFif true; then\r\n    printf '%s\\n' 'Grüße'\r\nfi";

    assert.deepEqual(await service.diagnose(source), {
        ok: true, diagnostics: [], omitted: 0
    });
});

test("Native Bash reports the original malformed source line", linuxOnly, async t => {
    const service = createShellDiagnosticService();

    t.after(() => service.dispose());

    const source = "printf 'Grüße'\r\nif true; then\r\n    echo )\r\nfi";
    const result = await service.diagnose(source);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.diagnostics.length, 1);

    const diagnostic = result.diagnostics[0];

    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.incomplete, false);
    assert.equal(source.slice(diagnostic.start, diagnostic.end), "    echo )");
    assert.match(diagnostic.message, /syntax error/i);
});

test("Native Bash reports incomplete syntax without executing earlier commands", linuxOnly, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-bash-diagnostics-"));
    const sentinel = path.join(cwd, "executed.txt");
    const service = createShellDiagnosticService();

    t.after(() => {
        service.dispose();
        fs.rmSync(cwd, { recursive: true, force: true });
    });

    const source = `printf bad > "${sentinel}"\nif true; then\n`;
    const result = await service.diagnose(source);

    assert.equal(result.ok, true, result.error);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].incomplete, true);
    assert.equal(fs.existsSync(sentinel), false);
});

test("Valid Bash diagnostics never execute commands or substitutions", linuxOnly, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-bash-diagnostics-"));
    const direct = path.join(cwd, "direct.txt");
    const substitution = path.join(cwd, "substitution.txt");
    const service = createShellDiagnosticService();

    t.after(() => {
        service.dispose();
        fs.rmSync(cwd, { recursive: true, force: true });
    });

    const source = [
        `printf bad > "${direct}"`,
        `answer=$(printf bad > "${substitution}")`
    ].join("\n");

    assert.deepEqual(await service.diagnose(source), {
        ok: true, diagnostics: [], omitted: 0
    });

    assert.equal(fs.existsSync(direct), false);
    assert.equal(fs.existsSync(substitution), false);
});

test("Native Bash diagnostics do not load BASH_ENV startup scripts", linuxOnly, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-bash-diagnostics-"));
    const startup = path.join(cwd, "startup.sh");
    const sentinel = path.join(cwd, "startup-executed.txt");
    const previous = process.env.BASH_ENV;
    const service = createShellDiagnosticService();

    t.after(() => {
        if (previous === undefined) delete process.env.BASH_ENV;
        else process.env.BASH_ENV = previous;

        service.dispose();
        fs.rmSync(cwd, { recursive: true, force: true });
    });

    fs.writeFileSync(startup, `printf bad > "${sentinel}"\n`);
    process.env.BASH_ENV = startup;

    const result = await service.diagnose("true");

    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(fs.existsSync(sentinel), false);
});

test("Native Bash parser warnings are not promoted to syntax errors", linuxOnly, async t => {
    const service = createShellDiagnosticService();

    t.after(() => service.dispose());

    const result = await service.diagnose("cat <<EOF\nexample\n");

    assert.deepEqual(result, {
        ok: true, diagnostics: [], omitted: 0
    });
});

test("Native Bash diagnostic service rejects concurrent validation and cancels on disposal", linuxOnly, async () => {
    const service = createShellDiagnosticService();

    try {
        const pending = service.diagnose("printf 'hello\\n'");

        assert.deepEqual(await service.diagnose("true"), {
            ok: false, error: "Bash validator is busy."
        });

        service.dispose();

        assert.deepEqual(await pending, {
            ok: false, error: "Bash validation cancelled."
        });

        assert.deepEqual(await service.diagnose("true"), {
            ok: false, error: "Bash validator is closed."
        });
    } finally {
        service.dispose();
    }
});