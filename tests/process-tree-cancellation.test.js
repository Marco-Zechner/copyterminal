const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { spawn } = require("node:child_process");

const { trackChildProcess } = require("../shell/process-lifecycle");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture() {
    const child = new EventEmitter();

    child.pid = 12345;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = { destroy() {} };
    child.stderr = { destroy() {} };

    let kills = 0;
    let callback = null;

    const warnings = [];
    const commands = [];

    child.kill = () => {
        kills++;
        return true;
    };

    const lifecycle = trackChildProcess(child, message => warnings.push(message), {
        platform: "win32",
        execute(file, args, options, complete) {
            commands.push({ file, args, options });
            callback = complete;
        }
    });

    return {
        child, lifecycle, warnings, commands,
        kills: () => kills,
        complete: error => callback(error)
    };
}

test("Repeated Stop requests initiate only one targeted tree termination", async () => {
    const f = fixture();

    f.lifecycle.stop();
    f.lifecycle.stop();
    f.lifecycle.stop();

    assert.equal(f.commands.length, 1);
    assert.equal(f.commands[0].file, "taskkill.exe");

    assert.deepEqual(f.commands[0].args, [
        "/PID", String(f.child.pid), "/T", "/F"
    ]);

    f.complete(null);

    await f.lifecycle.waitForTermination();

    assert.equal(f.kills(), 0);
    assert.deepEqual(f.warnings, []);
});

test("Execution cleanup waits for outstanding process-tree cancellation", async () => {
    const f = fixture();

    f.lifecycle.stop();

    let settled = false;

    const pending = f.lifecycle.waitForTermination().then(() => {
        settled = true;
    });

    f.child.exitCode = 1;
    f.child.emit("close", 1, null);

    await Promise.resolve();

    assert.equal(settled, false);

    f.complete(null);

    await pending;

    assert.equal(settled, true);
});

test("Tree cancellation failure is reported even after the parent has closed", async () => {
    const f = fixture();

    f.lifecycle.stop();

    f.child.exitCode = 1;
    f.child.emit("close", 1, null);

    f.complete(new Error("Access denied"));

    await f.lifecycle.waitForTermination();

    assert.equal(f.kills(), 0);
    assert.equal(f.warnings.length, 1);

    assert.match(f.warnings[0], /Access denied/);
    assert.match(f.warnings[0], /descendant processes may still be running/);
});

test("Tree cancellation failure attempts direct termination only of the live parent", async () => {
    const f = fixture();

    f.lifecycle.stop();

    f.complete(new Error("Tree termination unavailable"));

    await f.lifecycle.waitForTermination();

    assert.equal(f.kills(), 1);
    assert.equal(f.commands.length, 1);

    assert.match(f.warnings.join("\n"), /descendant processes may still be running/);
    assert.match(f.warnings.join("\n"), /direct termination of the tracked parent/);
});

test("Failed direct termination does not falsely mark an execution as finished", async () => {
    const f = fixture();

    f.child.kill = () => false;

    f.lifecycle.stop();
    f.complete(new Error("Access denied"));

    await f.lifecycle.waitForTermination();

    assert.equal(f.child.exitCode, null);
    assert.equal(f.child.signalCode, null);

    assert.match(f.warnings.join("\n"), /Execution remains locked/);
});

test("Stopping an already exited parent does not issue another PID-based command", async () => {
    const f = fixture();

    f.child.exitCode = 0;

    f.lifecycle.stop();

    await f.lifecycle.waitForTermination();

    assert.equal(f.commands.length, 0);
    assert.equal(f.kills(), 0);
    assert.match(f.warnings[0], /cannot be safely targeted/);
});

test("Synchronous process-tree termination failure still settles the cancellation attempt", async () => {
    const f = fixture();

    const lifecycle = trackChildProcess(f.child, message => f.warnings.push(message), {
        platform: "win32",
        execute() {
            throw new Error("Unable to start taskkill");
        }
    });

    lifecycle.stop();

    await lifecycle.waitForTermination();

    assert.equal(f.kills(), 1);
    assert.match(f.warnings.join("\n"), /Unable to start taskkill/);
});

test("Normal execution has no cancellation attempt to await", async () => {
    const f = fixture();

    await f.lifecycle.waitForTermination();

    assert.equal(f.commands.length, 0);
    assert.equal(f.kills(), 0);
    assert.deepEqual(f.warnings, []);
});

function definitelyExited(pid) {
    try {
        process.kill(pid, 0);
        return false;
    } catch (error) {
        return error.code === "ESRCH";
    }
}

async function until(predicate, message, timeout = 5000) {
    const deadline = Date.now() + timeout;

    while (Date.now() < deadline) {
        if (predicate()) return;

        await sleep(25);
    }

    assert.fail(message);
}

test("Windows cancellation terminates a real descendant without affecting an independent process", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const descendantSource = [
        "console.log('DESCENDANT_READY=' + process.pid);",
        "setTimeout(() => {}, 15000);"
    ].join("\n");

    const parentSource = [
        "const { spawn } = require('node:child_process');",
        `spawn(process.execPath, ["-e", ${JSON.stringify(descendantSource)}], {`,
        '    windowsHide: true, stdio: ["ignore", 1, 2]',
        "});",
        "setTimeout(() => {}, 15000);"
    ].join("\n");

    const parent = spawn(process.execPath, ["-e", parentSource], {
        windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
    });

    const independent = spawn(process.execPath, ["-e",
        "console.log('INDEPENDENT_READY'); setTimeout(() => {}, 15000);"
    ], {
        windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
    });

    const parentClosed = once(parent, "close");
    const independentClosed = once(independent, "close");

    t.after(async () => {
        if (parent.exitCode === null && parent.signalCode === null) parent.kill();
        if (independent.exitCode === null && independent.signalCode === null) independent.kill();

        await Promise.allSettled([parentClosed, independentClosed]);
    });

    const warnings = [];

    const lifecycle = trackChildProcess(parent, message => warnings.push(message));

    let parentOutput = "";
    let independentOutput = "";

    parent.stdout.on("data", chunk => { parentOutput += chunk.toString(); });
    independent.stdout.on("data", chunk => { independentOutput += chunk.toString(); });

    parent.stderr.resume();
    independent.stderr.resume();

    await until(() => /DESCENDANT_READY=\d+/.test(parentOutput),
        "The descendant process did not start.");

    await until(() => independentOutput.includes("INDEPENDENT_READY"),
        "The independent process did not start.");

    const descendantPid = Number(/DESCENDANT_READY=(\d+)/.exec(parentOutput)[1]);

    assert.notEqual(descendantPid, parent.pid);
    assert.notEqual(descendantPid, independent.pid);
    assert.equal(definitelyExited(descendantPid), false);

    lifecycle.stop();

    await Promise.all([
        parentClosed,
        lifecycle.waitForTermination()
    ]);

    await until(() => definitelyExited(descendantPid),
        "A descendant survived process-tree cancellation.");

    assert.equal(independent.exitCode, null);
    assert.equal(independent.signalCode, null);
    assert.equal(definitelyExited(independent.pid), false);

    assert.deepEqual(warnings, []);
});