const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const agent = require("../agent");
const { START_MARKER, END_MARKER } = require("../agent/protocol");

const {
    createRunTracker, getTracking, isReadOnlyAgentRun
} = require("../agent/modules/text/git-tracking");

const {
    createAllowedRootsConfig, createRootAuthorization
} = require("../allowed-roots");

function git(cwd, ...args) {
    return execFileSync("git", args, {
        cwd, encoding: "utf8", windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
    }).trim();
}

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-multi-root-git-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function repository(name) {
        const root = path.join(directory, name);

        fs.mkdirSync(root);

        git(root, "init", "-q", "-b", "main");
        git(root, "config", "user.name", "CopyTerminal Test");
        git(root, "config", "user.email", "copyterminal@example.invalid");
        git(root, "commit", "--allow-empty", "-qm", "Initial commit");

        return fs.realpathSync.native(root);
    }

    const first = repository("first project");
    const second = repository("second project");
    const child = path.join(first, "src");
    const nonGit = path.join(directory, "not-a-repository");

    fs.mkdirSync(child);
    fs.mkdirSync(nonGit);

    const config = createAllowedRootsConfig(path.join(directory, "allowed-roots.json"));
    const authorization = createRootAuthorization({ config });

    config.add(first);
    config.add(second);
    config.add(nonGit);

    return {
        first, second, child: fs.realpathSync.native(child),
        nonGit: fs.realpathSync.native(nonGit), authorization
    };
}

function snapshotFor(result, directory) {
    const normalized = value => {
        const resolved = path.resolve(value);

        return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    };

    return result.repositories.find(snapshot =>
        normalized(snapshot.root) === normalized(directory));
}

function switchCommand(directory) {
    return `~~:switch-root "${directory}"`;
}

async function execute(f, lines, readOnly) {
    const tracker = createRunTracker(f.first, { mode: "agent", readOnly });
    const output = [];

    const exit = await new Promise(resolve => {
        const started = agent.run({
            input: [START_MARKER, ...lines, END_MARKER].join("\n"),
            cwd: f.first,
            rootAuthorization: f.authorization,
            prepareGitTracking: () => tracker.waitForVisits(),
            getGitTracking: () => tracker.get(),
            onOutput(text, metadata) {
                if (metadata?.event === "root-changed") {
                    void tracker.visit(metadata.root);
                }

                if (!metadata?.event && metadata?.stream !== "diagnostic") {
                    output.push(text);
                }
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);

        tracker.start();
    });

    return {
        exit, tracking: await tracker.get(),
        output: output.join("")
    };
}

test("Single-repository runs retain their existing tracking result shape", async t => {
    const f = fixture(t);
    const tracker = createRunTracker(f.first, { mode: "agent", readOnly: true });

    tracker.start();

    const result = await tracker.get();

    assert.equal(result.kind, "repository");
    assert.equal(result.cycles, 1);
    assert.equal(result.readCycles, 1);
    assert.equal(result.repositories, undefined);

    assert.equal(await tracker.get(), result);
});

test("Revisiting a repository does not increment its run counter twice", async t => {
    const f = fixture(t);
    const tracker = createRunTracker(f.first, { mode: "agent", readOnly: true });

    tracker.start();

    await tracker.visit(f.second);
    await tracker.visit(f.first);

    const result = await tracker.get();

    assert.equal(result.kind, "repositories");
    assert.equal(result.initialRoot, f.first);
    assert.equal(result.finalRoot, f.first);
    assert.equal(result.repositories.length, 2);
    assert.deepEqual(result.errors, []);

    for (const directory of [f.first, f.second]) {
        const snapshot = snapshotFor(result, directory);

        assert.equal(snapshot.cycles, 1);
        assert.equal(snapshot.readCycles, 1);
        assert.equal((await getTracking(directory)).cycles, 1);
    }

    assert.match(result.summary, /Git repositories observed: 2/);
});

test("Subdirectories of the same Git repository share one execution cycle", async t => {
    const f = fixture(t);
    const tracker = createRunTracker(f.first, { mode: "agent", readOnly: true });

    tracker.start();

    await tracker.visit(f.child);
    await tracker.visit(f.first);

    const result = await tracker.get();

    assert.equal(result.repositories.length, 1);
    assert.equal(result.repositories[0].cycles, 1);
    assert.equal(result.repositories[0].readCycles, 1);
    assert.deepEqual(result.errors, []);
});

test("Switching to a non-Git root retains visited repository information", async t => {
    const f = fixture(t);
    const tracker = createRunTracker(f.first, { mode: "agent", readOnly: true });

    tracker.start();

    await tracker.visit(f.nonGit);

    const result = await tracker.get();

    assert.equal(result.finalRoot, f.nonGit);
    assert.equal(result.repositories.length, 1);
    assert.equal(result.repositories[0].cycles, 1);
    assert.deepEqual(result.errors, []);

    assert.equal(await getTracking(f.nonGit), null);
});

test("Rejected execution does not increment any repository counters", async t => {
    const f = fixture(t);
    const tracker = createRunTracker(f.first);

    const pending = tracker.get();

    tracker.cancel();
    tracker.start();

    assert.equal(await pending, null);
    assert.equal((await getTracking(f.first)).cycles, 0);
});

test("Git tracking preparation waits for the accepted execution", async t => {
    const f = fixture(t);
    const tracker = createRunTracker(f.first);

    let completed = false;

    const pending = tracker.waitForVisits().then(() => { completed = true; });

    await Promise.resolve();

    assert.equal(completed, false);

    tracker.start();

    await pending;

    assert.equal(completed, true);
    assert.equal((await getTracking(f.first)).cycles, 1);
});

test("Root inspection and switching tools do not classify a batch as an edit", () => {
    const modules = [
        { type: "verify-root" },
        { type: "switch-root" },
        { type: "allowed-roots" },
        { type: "read" },
        { type: "git", value: "status --short" }
    ];

    assert.equal(isReadOnlyAgentRun(modules), true);
    assert.equal(isReadOnlyAgentRun([...modules, { type: "write" }]), false);
});

test("Real Agent root switches count visited repositories once", async t => {
    const f = fixture(t);

    const result = await execute(f, [
        switchCommand(f.second),
        "~~:allowed-roots",
        switchCommand(f.first)
    ], true);

    assert.equal(result.exit.code, 0, result.output);
    assert.equal(result.tracking.repositories.length, 2);
    assert.equal(snapshotFor(result.tracking, f.first).cycles, 1);
    assert.equal(snapshotFor(result.tracking, f.second).cycles, 1);
    assert.match(result.output, /Git repositories observed: 2/);
});

test("Denied Agent root switches do not count the requested destination", async t => {
    const f = fixture(t);
    const unauthorized = path.dirname(f.first);

    const result = await execute(f, [
        switchCommand(unauthorized),
        switchCommand(f.second)
    ], true);

    assert.equal(result.exit.code, 1, result.output);
    assert.equal(result.tracking.kind, "repository");
    assert.equal(result.tracking.cycles, 1);
    assert.equal((await getTracking(f.second)).cycles, 0);
});

test("A Git commit after a root switch resets that repository's counters", {
    timeout: 30000
}, async t => {
    const f = fixture(t);

    const result = await execute(f, [
        switchCommand(f.second),
        '~~:git commit --allow-empty -qm "Commit after switching"',
        switchCommand(f.first)
    ], false);

    assert.equal(result.exit.code, 0, result.output);

    const first = snapshotFor(result.tracking, f.first);
    const second = snapshotFor(result.tracking, f.second);

    assert.equal(first.cycles, 1);
    assert.equal(first.readCycles, 0);

    assert.equal(second.cycles, 0);
    assert.equal(second.readCycles, 0);

    assert.equal(second.head, git(f.second, "rev-parse", "HEAD"));
});

test("Repositories initialized after entering a non-Git root are not counted retroactively", {
    timeout: 30000
}, async t => {
    const f = fixture(t);

    const result = await execute(f, [
        switchCommand(f.nonGit),
        "~~:git init -q"
    ], false);

    assert.equal(result.exit.code, 0, result.output);
    assert.equal(result.tracking.repositories.length, 2);

    assert.equal(snapshotFor(result.tracking, f.first).cycles, 1);
    assert.equal(snapshotFor(result.tracking, f.nonGit).cycles, 0);
});