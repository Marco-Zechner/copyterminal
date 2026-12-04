const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { StringDecoder } = require("node:string_decoder");

function createBashEnvironment(inherited = process.env) {
    const env = {
        ...inherited,
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        LC_MESSAGES: "C.UTF-8",
        LANGUAGE: "C"
    };

    for (const name of ["BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "BASH_COMPAT", "POSIXLY_CORRECT"]) {
        delete env[name];
    }

    // Do not import exported Bash functions into an independent run.
    for (const name of Object.keys(env)) {
        if (name.startsWith("BASH_FUNC_")) delete env[name];
    }

    return env;
}

function createBashRun(script, { env = process.env } = {}) {
    if (typeof script !== "string") {
        throw new Error("Bash requires a script.");
    }

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-bash-"));
    const scriptPath = path.join(directory, "command.sh");

    try {
        const source = script.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

        fs.writeFileSync(scriptPath, source, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (error) {
        fs.rmSync(directory, { recursive: true, force: true });
        throw error;
    }

    let cleaned = false;

    function cleanup() {
        if (cleaned) return;

        fs.rmSync(directory, { recursive: true, force: true });
        cleaned = true;
    }

    return {
        args: ["--noprofile", "--norc", "--", scriptPath],
        env: createBashEnvironment(env),
        cleanup
    };
}

function attachBashStreams(child, onOutput, onOriginalOutput) {
    const stdout = new StringDecoder("utf8");
    const stderr = new StringDecoder("utf8");

    function emit(text, source) {
        if (!text) return;

        onOriginalOutput?.(text, source);
        onOutput(text, { stream: "processed" });
    }

    child.stdout.on("data", chunk => emit(stdout.write(chunk), "stdout"));
    child.stderr.on("data", chunk => emit(stderr.write(chunk), "stderr"));

    let finished = false;

    return {
        finish() {
            if (finished) return null;

            finished = true;

            emit(stdout.end(), "stdout");
            emit(stderr.end(), "stderr");

            // Bash failures are determined by exit status or process errors,
            // not by the presence of ordinary stderr text.
            return null;
        }
    };
}

module.exports = { createBashEnvironment, createBashRun, attachBashStreams };