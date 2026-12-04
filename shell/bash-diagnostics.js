const path = require("node:path");
const { execFile } = require("node:child_process");
const { createBashEnvironment } = require("./bash");
const { getCommandRuntime } = require("./command-runtime");

const TIMEOUT_MS = 8000;
const MAX_OUTPUT_BYTES = 1024 * 1024;

function unavailable(error) {
    return { ok: false, error };
}

// Bash reports physical line numbers rather than exact character
// offsets. Map those lines into the original, unnormalized source.
function getLineRange(source, lineNumber) {
    let start = 0;

    for (let line = 1; line < lineNumber; line++) {
        const newline = source.indexOf("\n", start);

        if (newline === -1) {
            return { start: source.length, end: source.length };
        }

        start = newline + 1;
    }

    let end = source.indexOf("\n", start);

    if (end === -1) end = source.length;

    if (end > start && source[end - 1] === "\r") end--;
    if (start === 0 && source.charCodeAt(0) === 0xFEFF) start++;

    return { start: Math.min(start, end), end };
}

function normalizeBashError(source, stderr) {
    for (const line of stderr.split(/\r?\n/)) {
        const match = /^(?:[^:\r\n]*\/)?bash: line ([1-9]\d*): (.+)$/.exec(line);

        if (!match) continue;

        const lineNumber = Number(match[1]);
        const message = match[2];

        if (!Number.isSafeInteger(lineNumber)) continue;
        if (!/^(?:syntax error|unexpected EOF)/i.test(message)) continue;

        const incomplete = /unexpected (?:end of file|EOF)/i.test(message);

        return {
            ok: true,
            diagnostics: [{
                severity: "error",
                code: incomplete ? "BashUnexpectedEOF" : "BashSyntaxError",
                message: message.slice(0, 1000),
                ...getLineRange(source, lineNumber),
                incomplete
            }],
            omitted: 0
        };
    }

    return unavailable("Bash validator returned an unrecognized syntax diagnostic.");
}

function runBashParser(source, signal) {
    let runtime;

    try {
        runtime = getCommandRuntime("shell");

        if (runtime.name !== "bash") {
            return Promise.resolve(unavailable("Native Bash validation is unavailable on this platform."));
        }
    } catch (error) {
        return Promise.resolve(unavailable(error.message));
    }

    if (signal.aborted) {
        return Promise.resolve(unavailable("Bash validation cancelled."));
    }

    // Match the source normalization used for native Bash execution.
    const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

    return new Promise(resolve => {
        let child;

        try {
            child = execFile(runtime.executable, ["--noprofile", "--norc", "-n", "-s"], {
                cwd: path.dirname(runtime.executable),
                env: createBashEnvironment(),
                windowsHide: true,
                encoding: "utf8",
                timeout: TIMEOUT_MS,
                maxBuffer: MAX_OUTPUT_BYTES,
                signal
            }, (error, stdout, stderr) => {
                if (signal.aborted) {
                    resolve(unavailable("Bash validation cancelled."));
                    return;
                }

                if (!error) {
                    // A zero exit status means Bash accepted the syntax.
                    // Ordinary parser warnings are not execution-blocking errors.
                    resolve({ ok: true, diagnostics: [], omitted: 0 });
                    return;
                }

                if (error.code === 2 && !error.killed && !error.signal) {
                    resolve(normalizeBashError(source, stderr));
                    return;
                }

                resolve(unavailable(error.killed
                    ? "Bash validation exceeded its time limit."
                    : "Bash validator could not complete."));
            });
        } catch {
            resolve(unavailable("Bash validator could not start."));
            return;
        }

        // Source is supplied only through stdin. Bash's no-execution
        // option prevents commands and substitutions from being run.
        child.stdin.on("error", () => {});
        child.stdin.end(normalized, "utf8");
    });
}

module.exports = { runBashParser, normalizeBashError, getLineRange };