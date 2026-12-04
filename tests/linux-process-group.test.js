const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { once, EventEmitter } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

const { spawnManagedProcess, trackChildProcess } = require("../shell/process-lifecycle");

const linuxOnly = { skip: process.platform !== "linux", timeout: 15000 };

function readProcessStatus(pid) {
    try {
        const text = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        const fields = text.slice(text.lastIndexOf(")") + 2).trim().split(/\s+/);

        return {
            state: fields[0],
            parent: Number(fields[1]),
            group: Number(fields[2]),
            session: Number(fields[3])
        };
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ESRCH") return null;
        throw error;
    }
}

async function waitForProcessExit(pid) {
    const deadline = Date.now() + 3000;

    while (Date.now() < deadline) {
        const status = readProcessStatus(pid);

        // A zombie has already stopped executing, even if its parent
        // or the environment's init process has not yet reaped it.
        if (!status || ["Z", "X"].includes(status.state)) return true;

        await delay(25);
    }

    return false;
}

test("Managed process launching preserves normal completion and output", {
    timeout: 10000
}, async () => {
    const child = spawnManagedProcess(process.execPath, ["-e", "console.log('NORMAL_OUTPUT')"], {
        stdio: ["ignore", "pipe", "pipe"], windowsHide: true
    });

    const warnings = [];
    let output = "";

    const lifecycle = trackChildProcess(child, message => warnings.push(message));

    child.stdout.on("data", chunk => { output += chunk.toString(); });
    child.stderr.resume();

    const [code, signal] = await once(child, "close");

    await lifecycle.waitForTermination();

    assert.equal(code, 0);
    assert.equal(signal, null);
    assert.match(output, /NORMAL_OUTPUT/);
    assert.deepEqual(warnings, []);
});

test("Managed Linux cancellation terminates the dedicated group and its ordinary descendants", linuxOnly, async t => {
    const descendantSource = [
        "console.log('DESCENDANT_READY:' + process.pid);",
        "setTimeout(() => {}, 20000);"
    ].join("\n");

    const parentSource = [
        "const { spawn } = require('node:child_process');",
        `const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendantSource)}], {`,
        "    stdio: ['ignore', 1, 2]",
        "});",
        "child.on('error', error => { console.error(error); process.exit(1); });",
        "setTimeout(() => {}, 20000);"
    ].join("\n");

    const child = spawnManagedProcess(process.execPath, ["-e", parentSource], {
        stdio: ["ignore", "pipe", "pipe"]
    });

    const warnings = [];
    let output = "";

    const lifecycle = trackChildProcess(child, message => warnings.push(message));
    const closed = once(child, "close");

    t.after(() => lifecycle.stop());

    child.stderr.resume();

    const ready = new Promise(resolve => {
        child.stdout.on("data", chunk => {
            output += chunk.toString();

            const match = /DESCENDANT_READY:(\d+)/.exec(output);

            if (match) resolve(Number(match[1]));
        });
    });

    const descendantPid = await Promise.race([
        ready,
        closed.then(() => {
            throw new Error(`Parent exited before descendant readiness: ${output}`);
        }),
        delay(5000, null, { ref: false }).then(() => {
            throw new Error(`Descendant did not become ready: ${output}`);
        })
    ]);

    const parentStatus = readProcessStatus(child.pid);
    const descendantStatus = readProcessStatus(descendantPid);

    assert.ok(parentStatus, "Managed parent must be running");
    assert.ok(descendantStatus, "Descendant must be running");

    assert.equal(parentStatus.group, child.pid);
    assert.equal(parentStatus.session, child.pid);
    assert.equal(descendantStatus.parent, child.pid);
    assert.equal(descendantStatus.group, child.pid);
    assert.equal(descendantStatus.session, child.pid);

    lifecycle.stop();
    lifecycle.stop();

    const [code, signal] = await closed;

    await lifecycle.waitForTermination();

    assert.equal(code, null);
    assert.equal(signal, "SIGKILL");
    assert.equal(await waitForProcessExit(descendantPid), true,
        "Descendant must no longer be executing");

    assert.deepEqual(warnings, []);
});

test("Unmanaged Linux process records retain direct termination rather than group signalling", () => {
    const child = new EventEmitter();

    child.pid = 2147483647;
    child.exitCode = null;
    child.signalCode = null;

    let calls = 0;

    child.kill = () => {
        calls++;
        return true;
    };

    const lifecycle = trackChildProcess(child, () => {}, { platform: "linux" });

    lifecycle.stop();
    lifecycle.stop();

    assert.equal(calls, 1);
});

test("An already exited unmanaged process is never targeted for termination", () => {
    const child = new EventEmitter();

    child.pid = 2147483647;
    child.exitCode = 0;
    child.signalCode = null;
    child.kill = () => assert.fail("Exited child must not be killed");

    const warnings = [];

    const lifecycle = trackChildProcess(child, message => warnings.push(message), {
        platform: "linux"
    });

    lifecycle.stop();

    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /already exited/);
});