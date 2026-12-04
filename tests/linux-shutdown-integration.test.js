const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

const agent = require("../agent");
const shell = require("../shell");
const { createApplicationShutdown } = require("../application-shutdown");

const linuxOnly = { skip: process.platform !== "linux", timeout: 25000 };

function bounded(promise, message, timeout = 5000) {
    return Promise.race([
        promise,
        delay(timeout, null, { ref: false }).then(() => {
            throw new Error(message);
        })
    ]);
}

async function until(predicate, message) {
    const deadline = Date.now() + 5000;

    while (Date.now() < deadline) {
        if (predicate()) return;

        await delay(10);
    }

    throw new Error(message);
}

for (const mode of ["shell", "agent"]) {
    test(`Linux ${mode} shutdown waits for real process settlement and preserves independent processes`, linuxOnly, async t => {
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-linux-shutdown-"));
        const module = mode === "shell" ? shell : agent;
        const warnings = [];
        const frames = [];
        const events = [];

        let active = false;
        let stops = 0;
        let quits = 0;
        let result;
        let snapshotAtQuit;
        let resolveExit;

        const completion = new Promise(resolve => { resolveExit = resolve; });

        const controller = createApplicationShutdown({
            isActive: () => active,

            stop() {
                stops++;
                return module.stop();
            },

            quit() {
                quits++;
                snapshotAtQuit = module.getExecutionSnapshot();
            },

            onWarning(message) {
                warnings.push(message);
            }
        });

        const independent = spawn(process.execPath, ["-e", [
            'process.stdout.write("INDEPENDENT_READY\\n");',
            'process.stdin.on("data", () => process.stdout.write("INDEPENDENT_ALIVE\\n"));',
            'process.stdin.resume();'
        ].join("\n")], {
            stdio: ["pipe", "pipe", "pipe"]
        });

        const independentClosed = once(independent, "close");

        // Ensure a spawn failure is handled even if another assertion fails first.
        independentClosed.catch(() => {});

        let independentOutput = "";

        independent.stdout.on("data", chunk => {
            independentOutput += chunk.toString("utf8");
        });

        independent.stderr.resume();
        independent.stdin.on("error", () => {});

        t.after(async () => {
            try {
                if (active) {
                    module.stop();
                    await bounded(completion, "Active execution did not settle during cleanup");
                }
            } finally {
                independent.stdin.destroy();

                if (independent.exitCode === null && independent.signalCode === null) {
                    independent.kill("SIGKILL");
                }

                await bounded(independentClosed, "Independent process did not settle during cleanup");

                fs.rmSync(cwd, { recursive: true, force: true });
            }
        });

        await until(
            () => independentOutput.includes("INDEPENDENT_READY"),
            "Independent process did not start"
        );

        const script = [
            "printf ready > ready.txt",
            "sleep 12",
            "printf bad > unexpected.txt"
        ].join("\n");

        const input = mode === "shell" ? script : [
            "@agent-start",
            "~~:bash",
            "```bash",
            script,
            "```",
            "~~:echo MUST-NOT-RUN",
            "@agent-end"
        ].join("\n");

        active = true;

        const started = module.run({
            cwd, input, nativeInteraction: false,

            onOutput(text, metadata) {
                if (metadata?.event) events.push(metadata);
                else frames.push(text);
            },

            onExit(exit) {
                result = exit;
                active = false;

                controller.settled();

                resolveExit(exit);
            }
        });

        if (!started.ok) {
            active = false;
            assert.fail(started.error);
        }

        await until(
            () => fs.existsSync(path.join(cwd, "ready.txt")),
            "Native process did not start"
        );

        assert.equal(active, true);
        assert.ok(module.getExecutionSnapshot());

        let prevented = 0;

        const closeEvent = {
            preventDefault() {
                prevented++;
            }
        };

        assert.equal(controller.request(closeEvent), false);
        assert.equal(controller.request(closeEvent), false);
        assert.equal(prevented, 2);
        assert.equal(stops, 1);
        assert.equal(quits, 0);
        assert.equal(controller.isPending(), true);

        await bounded(completion, "Shutdown did not settle");

        assert.notEqual(result.code, 0, frames.join(""));
        assert.equal(active, false);
        assert.equal(quits, 1);
        assert.equal(snapshotAtQuit, null);
        assert.equal(controller.isPending(), false);
        assert.equal(controller.isClosing(), true);
        assert.deepEqual(warnings, []);

        assert.equal(fs.existsSync(path.join(cwd, "unexpected.txt")), false);

        if (mode === "agent") {
            assert.deepEqual(
                events.filter(event => event.event === "tool-end").map(event => event.status),
                ["interrupted", "skipped"]
            );
        }

        assert.equal(controller.request(closeEvent), true);
        assert.equal(controller.settled(), false);
        assert.equal(quits, 1);
        assert.equal(stops, 1);

        // A live independent process must still accept input and produce output.
        assert.equal(independent.exitCode, null);
        assert.equal(independent.signalCode, null);

        independent.stdin.write("probe\n");

        await until(
            () => independentOutput.includes("INDEPENDENT_ALIVE"),
            "Independent process was affected by CopyTerminal cancellation"
        );

        independent.stdin.end();

        const [code, signal] = await bounded(
            independentClosed, "Independent process did not exit naturally"
        );

        assert.equal(code, 0);
        assert.equal(signal, null);
    });
}