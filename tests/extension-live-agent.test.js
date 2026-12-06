const test = require("node:test");
const assert = require("node:assert/strict");

const agent = require("../agent");
const { createLiveAgentRegistry } = require("../extensions/live-agent");

const SOURCE = ["@agent-start", "~~:echo original", "@agent-end"].join("\n");
const OTHER_SOURCE = ["@agent-start", "~~:echo modified", "@agent-end"].join("\n");

function deferred() {
    let resolve, reject;

    const promise = new Promise((accept, fail) => {
        resolve = accept;
        reject = fail;
    });

    return { promise, resolve, reject };
}

function fixture() {
    let clock = 0;
    let builds = 0;
    let generation = "a".repeat(64);
    let approvalError = null;
    let buildError = null;
    let buildOverride = null;

    function snapshot(value = generation) {
        return Object.freeze({
            generation: value,
            service: agent,
            toolIds: Object.freeze([]),
            bindings: Object.freeze([]),
            diagnostics: Object.freeze([]),
            assertCurrentApprovals() {
                if (approvalError) throw approvalError;
            }
        });
    }

    const registry = {
        async build() {
            builds++;

            if (buildOverride) return buildOverride();
            if (buildError) throw buildError;

            return snapshot();
        }
    };

    const live = createLiveAgentRegistry({
        registry,
        now: () => clock,
        refreshIntervalMs: 100,
        preparationLifetimeMs: 1000
    });

    return {
        registry, live, snapshot,
        builds: () => builds,
        advance(value) { clock += value; },
        setGeneration(value) { generation = value; },
        setApprovalError(value) { approvalError = value; },
        setBuildError(value) { buildError = value; },
        setBuildOverride(value) { buildOverride = value; }
    };
}

test("Live parsing and diagnostics share a cached registry until its refresh interval expires", async () => {
    const f = fixture();

    assert.equal(f.builds(), 0);

    const parsed = await f.live.parse(SOURCE);
    const diagnosed = await f.live.diagnose(SOURCE);

    assert.equal(parsed.ok, true);
    assert.equal(diagnosed.diagnostics.length, 0);
    assert.equal(parsed.registryGeneration, diagnosed.registryGeneration);
    assert.equal(parsed.registryWarning, null);
    assert.equal(f.builds(), 1);

    for (let index = 0; index < 20; index++) {
        assert.equal((await f.live.parse(SOURCE)).ok, true);
    }

    f.advance(99);

    await f.live.diagnose(SOURCE);

    assert.equal(f.builds(), 1);

    f.advance(1);

    await f.live.parse(SOURCE);

    assert.equal(f.builds(), 2);
});

test("Concurrent refresh consumers share one asynchronous registry construction", async () => {
    const f = fixture();
    const gate = deferred();

    f.setBuildOverride(() => gate.promise);

    const first = f.live.refresh();
    const second = f.live.refresh();
    const parsing = f.live.parse(SOURCE);
    const diagnosing = f.live.diagnose(SOURCE);

    assert.equal(first, second);

    await Promise.resolve();

    assert.equal(f.builds(), 1);

    gate.resolve(f.snapshot());

    const [a, b, parsed, diagnosed] = await Promise.all([
        first, second, parsing, diagnosing
    ]);

    assert.equal(a, b);
    assert.equal(parsed.registryGeneration, a.generation);
    assert.equal(diagnosed.registryGeneration, a.generation);
    assert.equal(f.builds(), 1);
});

test("Invalidation prevents a superseded asynchronous refresh from publishing an old registry", async () => {
    const f = fixture();
    const gate = deferred();

    f.setBuildOverride(() => gate.promise);

    const pending = f.live.refresh();

    await Promise.resolve();

    assert.equal(f.builds(), 1);

    f.live.invalidate();

    const joined = f.live.getSnapshot();

    gate.resolve(f.snapshot());

    await assert.rejects(pending, { code: "AGENT_REGISTRY_REFRESH_SUPERSEDED" });
    await assert.rejects(joined, { code: "AGENT_REGISTRY_REFRESH_SUPERSEDED" });

    f.setBuildOverride(null);
    f.setGeneration("b".repeat(64));

    const current = await f.live.getSnapshot();

    assert.equal(current.generation, "b".repeat(64));
    assert.equal(f.builds(), 2);
});

test("A failed refresh discards the old generation and exposes only built-in capabilities", async () => {
    const f = fixture();

    const original = await f.live.getSnapshot();

    f.setBuildError(new Error("Fixture trust configuration is invalid."));

    const failed = await f.live.refresh();

    assert.notEqual(failed, original);
    assert.notEqual(failed.generation, original.generation);
    assert.deepEqual(failed.bindings, []);
    assert.deepEqual(failed.toolIds, []);
    assert.equal(failed.service, agent);
    assert.match(failed.warning, /trust configuration is invalid/i);

    const parsed = await f.live.parse(SOURCE);

    assert.equal(parsed.ok, true);
    assert.match(parsed.registryWarning, /dynamic tools unavailable/i);
    assert.equal(f.builds(), 2);

    const unavailable = await f.live.parse([
        "@agent-start", "~~:not-approved", "@agent-end"
    ].join("\n"));

    assert.equal(unavailable.ok, false);

    f.setBuildError(null);
    f.live.invalidate();

    const recovered = await f.live.parse(SOURCE);

    assert.equal(recovered.registryWarning, null);
    assert.equal(recovered.registryGeneration, original.generation);
});

test("Run preparation refreshes even when the editor registry is still cached", async () => {
    const f = fixture();
    const owner = {};

    await f.live.parse(SOURCE);

    assert.equal(f.builds(), 1);

    const prepared = await f.live.prepare(owner, SOURCE);

    assert.equal(prepared.ok, true);
    assert.match(prepared.preparationId, /^[0-9a-f-]{36}$/);
    assert.equal(f.builds(), 2);
    assert.deepEqual(prepared.toolBindings, []);
    assert.equal(Object.hasOwn(prepared, "service"), false);
    assert.equal(Object.hasOwn(prepared, "snapshot"), false);

    const accepted = f.live.consume(owner, {
        preparationId: prepared.preparationId, source: SOURCE
    });

    assert.equal(accepted.parsed.ok, true);
    assert.equal(accepted.snapshot.generation, prepared.registryGeneration);

    assert.throws(() => f.live.consume(owner, {
        preparationId: prepared.preparationId, source: SOURCE
    }), { code: "AGENT_PREPARATION_STALE" });
});

test("Preparation tickets cannot be transferred to another requesting window", async () => {
    const f = fixture();
    const owner = {};
    const other = {};

    const prepared = await f.live.prepare(owner, SOURCE);

    assert.throws(() => f.live.consume(other, {
        preparationId: prepared.preparationId, source: SOURCE
    }), { code: "AGENT_PREPARATION_STALE" });

    const accepted = f.live.consume(owner, {
        preparationId: prepared.preparationId, source: SOURCE
    });

    assert.equal(accepted.parsed.ok, true);
});

test("Changed source consumes and invalidates the matching preparation ticket", async () => {
    const f = fixture();
    const owner = {};

    const prepared = await f.live.prepare(owner, SOURCE);

    assert.throws(() => f.live.consume(owner, {
        preparationId: prepared.preparationId, source: OTHER_SOURCE
    }), { code: "AGENT_PREPARATION_STALE" });

    assert.throws(() => f.live.consume(owner, {
        preparationId: prepared.preparationId, source: SOURCE
    }), { code: "AGENT_PREPARATION_STALE" });
});

test("Expired, discarded and explicitly invalidated preparations cannot start execution", async () => {
    const f = fixture();
    const owner = {};

    function consume(prepared) {
        return f.live.consume(owner, {
            preparationId: prepared.preparationId, source: SOURCE
        });
    }

    const expired = await f.live.prepare(owner, SOURCE);

    f.advance(1000);

    assert.throws(() => consume(expired), { code: "AGENT_PREPARATION_STALE" });

    const discarded = await f.live.prepare(owner, SOURCE);

    assert.equal(f.live.discard(owner), true);
    assert.equal(f.live.discard(owner), false);
    assert.throws(() => consume(discarded), { code: "AGENT_PREPARATION_STALE" });

    const invalidated = await f.live.prepare(owner, SOURCE);

    f.live.invalidate();

    await f.live.refresh();

    assert.throws(() => consume(invalidated), { code: "AGENT_PREPARATION_STALE" });
});

test("An equivalent registry refresh preserves preparation but a different generation rejects it", async () => {
    const f = fixture();
    const owner = {};

    const first = await f.live.prepare(owner, SOURCE);

    await f.live.refresh();

    assert.equal(f.live.consume(owner, {
        preparationId: first.preparationId, source: SOURCE
    }).snapshot.generation, first.registryGeneration);

    const second = await f.live.prepare(owner, SOURCE);

    f.setGeneration("b".repeat(64));

    await f.live.refresh();

    assert.throws(() => f.live.consume(owner, {
        preparationId: second.preparationId, source: SOURCE
    }), { code: "AGENT_PREPARATION_STALE" });
});

test("Persistent approval changes are checked again at the actual preparation consumption boundary", async () => {
    const f = fixture();
    const owner = {};

    const prepared = await f.live.prepare(owner, SOURCE);

    f.setApprovalError(new Error("Approvals changed in another instance."));

    assert.throws(() => f.live.consume(owner, {
        preparationId: prepared.preparationId, source: SOURCE
    }), error => error.code === "AGENT_PREPARATION_STALE"
        && /another instance/i.test(error.message));

    const fallback = await f.live.parse(SOURCE);

    assert.equal(fallback.registryGeneration, "builtin-fallback");
    assert.match(fallback.registryWarning, /another instance/i);
});

test("New preparations supersede earlier requests for the same owner without affecting other owners", async () => {
    const f = fixture();
    const owner = {};
    const other = {};
    const gate = deferred();

    f.setBuildOverride(() => gate.promise);

    const first = f.live.prepare(owner, SOURCE);
    const second = f.live.prepare(owner, OTHER_SOURCE);
    const third = f.live.prepare(other, SOURCE);

    gate.resolve(f.snapshot());

    await assert.rejects(first, { code: "AGENT_PREPARATION_STALE" });

    const [current, independent] = await Promise.all([second, third]);

    assert.equal(f.builds(), 1);

    assert.equal(f.live.consume(owner, {
        preparationId: current.preparationId, source: OTHER_SOURCE
    }).parsed.ok, true);

    assert.equal(f.live.consume(other, {
        preparationId: independent.preparationId, source: SOURCE
    }).parsed.ok, true);
});

test("Invalid Agent source produces no preparation ticket and replaces an older preparation", async () => {
    const f = fixture();
    const owner = {};
    const original = await f.live.prepare(owner, SOURCE);

    const rejected = await f.live.prepare(owner, "@agent-start\n~~:unknown-tool\n@agent-end");

    assert.equal(rejected.ok, false);
    assert.equal(Object.hasOwn(rejected, "preparationId"), false);

    assert.throws(() => f.live.consume(owner, {
        preparationId: original.preparationId, source: SOURCE
    }), { code: "AGENT_PREPARATION_STALE" });
});

test("Built-in execution can be prepared while dynamic registry construction is unavailable", async () => {
    const f = fixture();
    const owner = {};

    f.setBuildError(new Error("Fixture registry unavailable."));

    const prepared = await f.live.prepare(owner, SOURCE);

    assert.equal(prepared.ok, true);
    assert.match(prepared.registryWarning, /registry unavailable/i);

    const accepted = f.live.consume(owner, {
        preparationId: prepared.preparationId, source: SOURCE
    });

    assert.equal(accepted.snapshot.service, agent);
    assert.deepEqual(accepted.snapshot.bindings, []);
});

test("Invalidating a refresh in progress also rejects its awaiting preparation", async () => {
    const f = fixture();
    const owner = {};
    const gate = deferred();

    f.setBuildOverride(() => gate.promise);

    const pending = f.live.prepare(owner, SOURCE);

    await Promise.resolve();

    f.live.invalidate();
    gate.resolve(f.snapshot());

    await assert.rejects(pending, { code: "AGENT_REGISTRY_REFRESH_SUPERSEDED" });

    f.setBuildOverride(null);

    const recovered = await f.live.prepare(owner, SOURCE);

    assert.equal(recovered.ok, true);
});

test("Preparation rejects non-text source and non-object owners before creating tickets", async () => {
    const f = fixture();

    await assert.rejects(f.live.prepare("renderer-owner-id", SOURCE), /requesting window/i);
    await assert.rejects(f.live.prepare({}, null), /source must be text/i);
    await assert.rejects(f.live.parse({ source: SOURCE }), /source must be text/i);
    await assert.rejects(f.live.diagnose(123), /source must be text/i);

    assert.equal(f.builds(), 0);
});