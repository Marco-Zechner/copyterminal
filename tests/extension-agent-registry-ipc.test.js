const test = require("node:test");
const assert = require("node:assert/strict");

const agent = require("../agent");
const { createLiveAgentRegistry } = require("../extensions/live-agent");
const { registerAgentRegistryIpc } = require("../extensions/agent-registry-ipc");
const { registerExtensionIpc } = require("../extensions/actions");

const SOURCE = ["@agent-start", "~~:echo preparation-probe", "@agent-end"].join("\n");
const OTHER = ["@agent-start", "~~:echo different-source", "@agent-end"].join("\n");

function fixture() {
    const handlers = new Map();
    const first = { frame: {} };
    const second = { frame: {} };

    let idle = true;
    let buildOverride = null;

    function snapshot() {
        return Object.freeze({
            generation: "fixture-generation",
            service: agent,
            toolIds: Object.freeze([]),
            bindings: Object.freeze([]),
            diagnostics: Object.freeze([]),
            assertCurrentApprovals() {}
        });
    }

    const live = createLiveAgentRegistry({
        registry: {
            async build() {
                return buildOverride ? buildOverride() : snapshot();
            }
        }
    });

    const ipc = registerAgentRegistryIpc({
        handle(channel, handler) {
            assert.equal(handlers.has(channel), false);

            handlers.set(channel, handler);
        }
    }, {
        live,
        authorizeSender(event) {
            if (![first, second].includes(event?.owner)) return null;

            return { frame: event.owner.frame };
        },
        assertCanPrepare() {
            if (!idle) throw new Error("Application became busy.");
        }
    });

    function invoke(channel, source = SOURCE, owner = first) {
        return handlers.get(channel)({ owner }, source);
    }

    function consume(prepared, source = SOURCE, owner = first, extras = {}) {
        return ipc.consume({ owner }, {
            mode: "agent", input: source,
            preparationId: prepared.preparationId,
            ...extras
        });
    }

    return {
        handlers, live, ipc, first, second, snapshot, invoke, consume,
        setIdle(value) { idle = value; },
        setBuildOverride(value) { buildOverride = value; }
    };
}

test("Agent registry exposes descriptive parsing diagnostics and preparation but no execution endpoint", async () => {
    const f = fixture();

    assert.deepEqual([...f.handlers.keys()], [
        "agent:parse", "diagnostics:agent", "agent:prepare"
    ]);

    const parsed = await f.invoke("agent:parse");
    const diagnosed = await f.invoke("diagnostics:agent");

    assert.equal(parsed.ok, true);
    assert.equal(diagnosed.ok, true);
    assert.equal(diagnosed.diagnostics.length, 0);
    assert.equal(parsed.registryGeneration, diagnosed.registryGeneration);

    assert.equal(Object.hasOwn(parsed, "preparationId"), false);

    for (const channel of f.handlers.keys()) {
        const denied = await f.invoke(channel, SOURCE, { frame: {} });

        assert.equal(denied.ok, false);
        assert.match(denied.error, /authorized main frame/i);
    }
});

test("Actual Run consumption requires a matching single-use preparation and ignores renderer-supplied authority", async () => {
    const f = fixture();

    const prepared = await f.invoke("agent:prepare");

    assert.equal(prepared.ok, true);

    const accepted = f.consume(prepared, SOURCE, f.first, {
        toolBindings: [{ id: "invented-tool", fingerprint: "invented" }],
        modules: [{ type: "write" }],
        service: { run: "invented" }
    });

    assert.equal(accepted.snapshot.service, agent);
    assert.deepEqual(accepted.snapshot.bindings, []);
    assert.deepEqual(accepted.parsed, agent.parse(SOURCE));

    assert.throws(() => f.consume(prepared), { code: "AGENT_PREPARATION_STALE" });
    assert.throws(() => f.consume({}), { code: "AGENT_PREPARATION_STALE" });
});

test("Preparation cannot be transferred between frames or used for different source", async () => {
    const f = fixture();

    const prepared = await f.invoke("agent:prepare");

    assert.throws(() => f.consume(prepared, SOURCE, f.second), {
        code: "AGENT_PREPARATION_STALE"
    });

    assert.throws(() => f.consume(prepared, OTHER), {
        code: "AGENT_PREPARATION_STALE"
    });

    assert.throws(() => f.consume(prepared), {
        code: "AGENT_PREPARATION_STALE"
    });

    const current = await f.invoke("agent:prepare");

    assert.throws(() => f.consume(current, SOURCE, f.first, { mode: "shell" }),
        /expected an agent execution request/i);

    assert.equal(f.consume(current).parsed.ok, true);
});

test("Unavailable preparation and syntax errors do not return execution capabilities", async () => {
    const f = fixture();

    const invalid = await f.invoke("agent:prepare",
        "@agent-start\n~~:unknown-tool\n@agent-end");

    assert.equal(invalid.ok, false);
    assert.equal(Object.hasOwn(invalid, "preparationId"), false);

    f.setIdle(false);

    const busy = await f.invoke("agent:prepare");

    assert.equal(busy.ok, false);
    assert.match(busy.error, /application became busy/i);

    f.setIdle(true);

    const prepared = await f.invoke("agent:prepare");

    f.setIdle(false);

    assert.throws(() => f.consume(prepared), /application became busy/i);
});

test("Preparation rechecks application state and main-frame identity after asynchronous refresh", async () => {
    const f = fixture();

    let release;

    f.setBuildOverride(() => new Promise(resolve => {
        release = resolve;
    }));

    const pending = f.invoke("agent:prepare");

    await Promise.resolve();

    assert.equal(typeof release, "function");

    f.setIdle(false);

    release(f.snapshot());

    const busy = await pending;

    assert.equal(busy.ok, false);
    assert.match(busy.error, /application became busy/i);
    assert.equal(Object.hasOwn(busy, "preparationId"), false);

    f.setIdle(true);

    const replaced = f.invoke("agent:prepare");

    await Promise.resolve();

    f.first.frame = {};

    release(f.snapshot());

    const stale = await replaced;

    assert.equal(stale.ok, false);
    assert.match(stale.error, /requesting frame changed/i);
    assert.equal(Object.hasOwn(stale, "preparationId"), false);

    f.setBuildOverride(null);

    const current = await f.invoke("agent:prepare");

    assert.equal(f.consume(current).parsed.ok, true);
});

test("Successful and failed extension management observations invalidate pending Agent preparations", async () => {
    const f = fixture();

    const handlers = new Map();
    const owner = {};

    let invalidations = 0;
    let fail = false;

    const actions = {
        async load() {
            return {
                settings: { roots: { tools: "/tools", skills: "/skills" } },
                catalogs: {
                    tools: { canonicalRoot: "/tools" },
                    skills: { canonicalRoot: "/skills" }
                }
            };
        },
        async chooseRoot() { return { cancelled: true }; },
        async resetRoot() { return {}; },
        async createRoot() { return {}; }
    };

    const toolMenu = {
        async load() {
            if (fail) throw new Error("Trust refresh failed.");

            return {
                root: "/tools", canonicalRoot: "/tools",
                roots: { tools: "/tools", skills: "/skills" },
                canonicalRoots: { tools: "/tools", skills: "/skills" },
                status: "ready", complete: true,
                rows: []
            };
        },
        async enable() { return {}; },
        async disable() { return {}; },
        async review() { return {}; }
    };

    registerExtensionIpc({
        handle(channel, handler) {
            handlers.set(channel, handler);
        }
    }, actions, {
        toolMenu,
        authorizeSender: event => event.owner === owner ? owner : null,
        onRegistryChanged() {
            invalidations++;
            f.live.invalidate();
        }
    });

    const first = await f.invoke("agent:prepare");

    const loaded = await handlers.get("extensions:load")({ owner });

    assert.equal(loaded.ok, true);
    assert.equal(invalidations, 1);
    assert.throws(() => f.consume(first), { code: "AGENT_PREPARATION_STALE" });

    const second = await f.invoke("agent:prepare");

    fail = true;

    const failed = await handlers.get("extensions:load")({ owner });

    assert.equal(failed.ok, false);
    assert.equal(invalidations, 2);
    assert.throws(() => f.consume(second), { code: "AGENT_PREPARATION_STALE" });

    const denied = await handlers.get("extensions:load")({ owner: {} });

    assert.equal(denied.ok, false);
    assert.equal(invalidations, 2);
});