const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
    createShellDiagnosticService,
    normalizeResult,
    requiresExternalParseContext,
    MAX_SOURCE_LENGTH,
    MAX_DIAGNOSTICS
} = require("../shell/diagnostics");

const EMPTY_RESULT = { ok: true, diagnostics: [], omitted: 0 };
const windowsOnly = { skip: process.platform !== "win32" };

function diagnostic(overrides = {}) {
    return {
        severity: "error",
        code: "UnexpectedToken",
        message: "Unexpected token.",
        start: 5,
        end: 6,
        incomplete: false,
        ...overrides
    };
}

function result(diagnostics, omitted = 0) {
    return { ok: true, diagnostics, omitted };
}

test("Empty Shell editors do not launch a parser process", async () => {
    let calls = 0;

    const service = createShellDiagnosticService({
        execute: async () => {
            calls++;
            return EMPTY_RESULT;
        }
    });

    for (const source of ["", " ", "\r\n\t"]) {
        assert.deepEqual(await service.diagnose(source), EMPTY_RESULT);
    }

    assert.equal(calls, 0);

    service.dispose();
});

test("Shell diagnostics reject invalid and oversized input before launching a parser", async () => {
    let calls = 0;

    const service = createShellDiagnosticService({
        execute: async () => {
            calls++;
            return EMPTY_RESULT;
        }
    });

    assert.equal((await service.diagnose(null)).ok, false);
    assert.equal((await service.diagnose({})).ok, false);
    assert.equal((await service.diagnose("x".repeat(MAX_SOURCE_LENGTH + 1))).ok, false);

    assert.equal(calls, 0);

    service.dispose();
});

test("Live validation conservatively skips external parse-time dependencies", async () => {
    let calls = 0;

    const service = createShellDiagnosticService({
        platform: "win32",
        execute: async () => {
            calls++;
            return EMPTY_RESULT;
        }
    });

    const sources = [
        "using module './example.psm1'",
        "USING ASSEMBLY './example.dll'",
        "using namespace System",
        "using\r\nmodule Example",
        "us" + String.fromCharCode(96) + "ing module Example",
        "#requires -Modules Example",
        "#Requires -Version 5.1",
        "configuration Example {}",
        "Import-DscResource -ModuleName Example",
        "# A comment about using modules"
    ];

    for (const source of sources) {
        assert.equal(requiresExternalParseContext(source), true);

        const response = await service.diagnose(source);

        assert.equal(response.ok, false);
        assert.match(response.error, /external PowerShell parse-time context/);
    }

    assert.equal(calls, 0);

    service.dispose();
});

test("Only one Shell validation can be active at a time", async () => {
    let calls = 0;
    let finish;

    const service = createShellDiagnosticService({
        execute: () => {
            calls++;

            return new Promise(resolve => { finish = resolve; });
        }
    });

    const first = service.diagnose("Write-Output first");

    const concurrent = await service.diagnose("Write-Output second");

    assert.equal(concurrent.ok, false);
    assert.match(concurrent.error, /busy/);
    assert.equal(calls, 1);

    finish(EMPTY_RESULT);

    assert.deepEqual(await first, EMPTY_RESULT);

    const next = service.diagnose("Write-Output next");

    assert.equal(calls, 2);

    finish(EMPTY_RESULT);

    assert.deepEqual(await next, EMPTY_RESULT);

    service.dispose();
});

test("Disposing the validator aborts pending work and rejects future requests", async () => {
    let signal;

    const service = createShellDiagnosticService({
        execute: (_source, receivedSignal) => {
            signal = receivedSignal;

            return new Promise(resolve => {
                signal.addEventListener("abort", () => resolve(EMPTY_RESULT), { once: true });
            });
        }
    });

    const pending = service.diagnose("Write-Output pending");

    assert.equal(signal.aborted, false);

    service.dispose();
    service.dispose();

    assert.equal(signal.aborted, true);

    const response = await pending;

    assert.equal(response.ok, false);
    assert.match(response.error, /cancelled/);
    assert.equal((await service.diagnose("Write-Output next")).ok, false);
});

test("Parser failures release the single-flight guard", async () => {
    let calls = 0;

    const service = createShellDiagnosticService({
        execute: async () => {
            calls++;

            if (calls === 1) throw new Error("Simulated process failure");

            return EMPTY_RESULT;
        }
    });

    assert.equal((await service.diagnose("Write-Output first")).ok, false);
    assert.deepEqual(await service.diagnose("Write-Output second"), EMPTY_RESULT);
    assert.equal(calls, 2);

    service.dispose();
});

test("PowerShell diagnostic responses preserve exact ranges and incomplete input", () => {
    const diagnostics = [
        diagnostic(),
        diagnostic({ start: 10, end: 10, incomplete: true })
    ];

    assert.deepEqual(normalizeResult(result(diagnostics, 3), 10),
        result(diagnostics, 3));
});

test("Malformed or out-of-range diagnostic responses are rejected", () => {
    const invalid = [
        null,
        {},
        result(null),
        result([diagnostic({ start: -1 })]),
        result([diagnostic({ start: 1.5 })]),
        result([diagnostic({ start: 8, end: 7 })]),
        result([diagnostic({ end: 11 })]),
        result([diagnostic({ incomplete: "true" })]),
        result([diagnostic({ severity: "unknown" })]),
        result([diagnostic({ message: null })]),
        result([], -1),
        result(Array.from({ length: MAX_DIAGNOSTICS + 1 }, () => diagnostic()))
    ];

    for (const response of invalid) {
        assert.equal(normalizeResult(response, 10).ok, false);
    }
});

test("Actual PowerShell 7 accepts valid source and does not execute it", windowsOnly, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-diagnostic-test-"));
    const sentinel = path.join(directory, "must-not-exist.txt");
    const quotedPath = "'" + sentinel.replace(/'/g, "''") + "'";

    const service = createShellDiagnosticService();

    try {
        const source = [
            "$value = 42",
            `[System.IO.File]::WriteAllText(${quotedPath}, 'This script must not execute')`,
            "Write-Output 'Grüße 😀'",
            "exit 42"
        ].join("\r\n");

        const response = await service.diagnose(source);

        assert.equal(response.ok, true, response.error);
        assert.deepEqual(response.diagnostics, []);
        assert.equal(response.omitted, 0);
        assert.equal(fs.existsSync(sentinel), false);
    } finally {
        service.dispose();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("Actual PowerShell 7 reports an unexpected token at its exact UTF-16 offset", windowsOnly, async () => {
    const service = createShellDiagnosticService();

    try {
        const source = "# Unicode 😀\r\n$x = 1 2";

        const response = await service.diagnose(source);

        assert.equal(response.ok, true, response.error);

        const error = response.diagnostics.find(item =>
            item.code === "UnexpectedToken" &&
            source.slice(item.start, item.end) === "2");

        assert.ok(error, JSON.stringify(response));
        assert.equal(error.start, source.lastIndexOf("2"));
        assert.equal(error.end, source.length);
        assert.equal(error.severity, "error");
    } finally {
        service.dispose();
    }
});

test("Actual PowerShell 7 reports incomplete source and clears corrected diagnostics", windowsOnly, async () => {
    const service = createShellDiagnosticService();

    try {
        const incomplete = 'Write-Output "unfinished';

        const invalid = await service.diagnose(incomplete);

        assert.equal(invalid.ok, true, invalid.error);
        assert.ok(invalid.diagnostics.length > 0);
        assert.ok(invalid.diagnostics.some(item => item.incomplete));

        for (const item of invalid.diagnostics) {
            assert.ok(item.start >= 0);
            assert.ok(item.end >= item.start);
            assert.ok(item.end <= incomplete.length);
        }

        const corrected = await service.diagnose(incomplete + '"');

        assert.deepEqual(corrected, EMPTY_RESULT);
    } finally {
        service.dispose();
    }
});

test("Shell validation does not evaluate commands that would fail at runtime", windowsOnly, async () => {
    const service = createShellDiagnosticService();

    try {
        const response = await service.diagnose([
            "ThisCommandDoesNotExist123456",
            "throw 'Never evaluate this'",
            "exit 99"
        ].join("\n"));

        assert.deepEqual(response, EMPTY_RESULT);
    } finally {
        service.dispose();
    }
});