const test = require("node:test");
const assert = require("node:assert/strict");

const { formatGitStatus, createGitStatusController } = require("../ui/git-status");

function tracking(branch, cycles = 0, committedAt = 0) {
    return { branch, cycles, committedAt };
}

function deferred() {
    let resolve;

    const promise = new Promise(done => { resolve = done; });

    return { promise, resolve };
}

test("Git status displays branch, commit age and cycle count", () => {
    assert.equal(formatGitStatus(tracking("main", 4), 840000), "main · 14m ago · 4 cycles");
    assert.equal(formatGitStatus(tracking("main", 1), 2000), "main · just now · 1 cycle");
    assert.equal(formatGitStatus(tracking("main", 0), 7200000), "main · 2h ago · 0 cycles");
    assert.equal(formatGitStatus(tracking("main", 0), 172800000), "main · 2d ago · 0 cycles");
});

test("Unborn repositories and missing Git have appropriate display states", () => {
    assert.equal(formatGitStatus(tracking("main", 0, null)), "main · no commits · 0 cycles");
    assert.equal(formatGitStatus(null), "");
    assert.equal(formatGitStatus({ error: "Access denied" }), "Git tracking unavailable");
});

test("Refreshing status displays the selected repository", async () => {
    const expected = tracking("main", 4);
    const rendered = [];

    const controller = createGitStatusController({
        readRoot: () => "repository",
        getTracking: async root => {
            assert.equal(root, "repository");
            return { ok: true, tracking: expected };
        },
        render: value => rendered.push(value)
    });

    await controller.refresh();

    assert.deepEqual(rendered, [expected]);
});

test("A slower old repository response cannot overwrite the selected repository", async () => {
    let root = "old";
    const oldRequest = deferred();
    const newRequest = deferred();
    const rendered = [];

    const controller = createGitStatusController({
        readRoot: () => root,
        getTracking: selected => selected === "old" ? oldRequest.promise : newRequest.promise,
        render: value => rendered.push(value)
    });

    const oldRefresh = controller.refresh();

    root = "new";

    const newRefresh = controller.rootChanged();
    const expected = tracking("new-branch", 8);

    newRequest.resolve({ ok: true, tracking: expected });

    await newRefresh;

    oldRequest.resolve({ ok: true, tracking: tracking("old-branch", 99) });

    await oldRefresh;

    assert.deepEqual(rendered, [null, expected]);
});

test("Older requests for the same repository cannot overwrite newer refreshes", async () => {
    const first = deferred();
    const second = deferred();
    const requests = [first, second];
    const rendered = [];

    const controller = createGitStatusController({
        readRoot: () => "repository",
        getTracking: () => requests.shift().promise,
        render: value => rendered.push(value)
    });

    const firstRefresh = controller.refresh();
    const secondRefresh = controller.refresh();

    second.resolve({ ok: true, tracking: tracking("main", 2) });
    await secondRefresh;

    first.resolve({ ok: true, tracking: tracking("main", 1) });
    await firstRefresh;

    assert.deepEqual(rendered, [tracking("main", 2)]);
});

test("Changing to a non-Git root clears the previous repository status", async () => {
    let root = "repository";
    const rendered = [];

    const controller = createGitStatusController({
        readRoot: () => root,
        getTracking: async selected => ({
            ok: true, tracking: selected === "repository" ? tracking("main", 4) : null
        }),
        render: value => rendered.push(value)
    });

    await controller.refresh();

    root = "non-git";

    await controller.rootChanged();

    assert.deepEqual(rendered, [tracking("main", 4), null, null]);
});

test("Repeated root edits only request tracking for the final input", async () => {
    let root = "a";
    const requested = [];
    const completed = deferred();

    const controller = createGitStatusController({
        readRoot: () => root,
        getTracking: async selected => {
            requested.push(selected);
            return { ok: true, tracking: tracking("main") };
        },
        render: value => {
            if (value) completed.resolve(value);
        },
        delayMs: 10
    });

    controller.schedule();

    root = "ab";
    controller.schedule();

    root = "abc";
    controller.schedule();

    const result = await completed.promise;

    assert.deepEqual(requested, ["abc"]);
    assert.equal(result.branch, "main");

    controller.dispose();
});

test("Tracking errors do not escape the controller", async () => {
    const rendered = [];

    const controller = createGitStatusController({
        readRoot: () => "repository",
        getTracking: async () => { throw new Error("Storage unavailable"); },
        render: value => rendered.push(value)
    });

    await controller.refresh();

    assert.deepEqual(rendered, [{ error: "Storage unavailable" }]);
});

test("Disposing the controller prevents an outstanding response from rendering", async () => {
    const request = deferred();
    const rendered = [];

    const controller = createGitStatusController({
        readRoot: () => "repository",
        getTracking: () => request.promise,
        render: value => rendered.push(value)
    });

    const refresh = controller.refresh();

    controller.dispose();

    request.resolve({ ok: true, tracking: tracking("main") });

    await refresh;

    assert.deepEqual(rendered, []);
});