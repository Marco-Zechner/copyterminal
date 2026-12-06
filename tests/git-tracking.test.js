const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { recordRunStart, getTracking, isReadOnlyAgentRun, createRunTracker } = require("../agent/modules/text/git-tracking");

function git(cwd, ...args) {
    return execFileSync("git", args, {
        cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
    }).trim();
}

function repository(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-git-tracking-"));

    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.name", "CopyTerminal Test");
    git(root, "config", "user.email", "copyterminal@example.invalid");
    fs.writeFileSync(path.join(root, "tracked.txt"), "test\n");
    git(root, "add", "--", "tracked.txt");
    git(root, "commit", "-qm", "Initial commit");

    return root;
}

test("Non-Git directories return no tracking information", async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-not-git-"));

    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    assert.equal(await recordRunStart(root, { mode: "shell" }), null);
    assert.equal(await getTracking(root), null);
});

test("Every accepted run increments total cycles immediately", async t => {
    const root = repository(t);

    const first = await recordRunStart(root, { mode: "agent", readOnly: true });
    assert.equal(first.cycles, 1);
    assert.equal(first.readCycles, 1);

    const second = await recordRunStart(root, { mode: "agent", readOnly: true });
    assert.equal(second.cycles, 2);
    assert.equal(second.readCycles, 2);

    const third = await recordRunStart(root, { mode: "shell" });
    assert.equal(third.cycles, 3);
    assert.equal(third.readCycles, 0);

    const fourth = await recordRunStart(root, { mode: "agent", readOnly: false });
    assert.equal(fourth.cycles, 4);
    assert.equal(fourth.readCycles, 0);
});

test("Reading tracking information does not increment counters", async t => {
    const root = repository(t);

    await recordRunStart(root, { mode: "agent", readOnly: true });

    const tracking = await getTracking(root);

    assert.equal(tracking.cycles, 1);
    assert.equal(tracking.readCycles, 1);
});

test("New commits reset both counters", async t => {
    const root = repository(t);

    const first = await recordRunStart(root, { mode: "agent", readOnly: true });
    await recordRunStart(root, { mode: "agent", readOnly: true });

    git(root, "commit", "--allow-empty", "-qm", "New commit");

    const afterCommit = await getTracking(root);

    assert.equal(afterCommit.cycles, 0);
    assert.equal(afterCommit.readCycles, 0);
    assert.notEqual(afterCommit.head, first.head);

    const next = await recordRunStart(root, { mode: "agent", readOnly: true });
    assert.equal(next.cycles, 1);
    assert.equal(next.readCycles, 1);
});

test("Repositories are tracked independently", async t => {
    const firstRoot = repository(t);
    const secondRoot = repository(t);

    await recordRunStart(firstRoot, { mode: "shell" });
    await recordRunStart(firstRoot, { mode: "shell" });
    await recordRunStart(secondRoot, { mode: "shell" });

    assert.equal((await getTracking(firstRoot)).cycles, 2);
    assert.equal((await getTracking(secondRoot)).cycles, 1);
});

test("Only exclusively read-only Agent tool combinations qualify", () => {
    assert.equal(isReadOnlyAgentRun([
        { type: "text" },
        { type: "section" },
        { type: "read" },
        { type: "tree" },
        { type: "git", value: "status --short" },
        { type: "git", value: "diff --stat" },
        { type: "search" },
        { type: "help" }
    ]), true);

    for (const args of [{}, { action: "list-skills" }, { action: "search-skills", query: "git" }, { action: "get-skill", id: "github", lod: "0" }, { action: "validate-tool", id: "example" }]) {
        assert.equal(isReadOnlyAgentRun([{ type: "extensions", args }]), true);
    }
    for (const args of [{ action: "create-tool", id: "example", expectedRoot: process.cwd() }, { action: "get-skill", id: "github" }, { action: "unknown" }, null]) {
        assert.equal(isReadOnlyAgentRun([{ type: "extensions", args }]), false);
    }
    assert.equal(isReadOnlyAgentRun([{ type: "read", dynamicTool: true }]), false);
    assert.equal(isReadOnlyAgentRun([{ type: "write" }]), false);
    assert.equal(isReadOnlyAgentRun([{ type: "exec" }]), false);
    assert.equal(isReadOnlyAgentRun([{ type: "git", value: "commit -m test" }]), false);
    assert.equal(isReadOnlyAgentRun([{ type: "git", value: "status; Remove-Item file" }]), false);
    assert.equal(isReadOnlyAgentRun([{ type: "text" }]), false);
    assert.equal(isReadOnlyAgentRun([]), false);
});

test("Run tracker waits for the accepted start before returning tracking data", async t => {
    const root = repository(t);
    const tracker = createRunTracker(root, { mode: "agent", readOnly: true });

    const pending = tracker.get();
    tracker.start();

    const result = await pending;

    assert.equal(result.cycles, 1);
    assert.equal(result.readCycles, 1);
});