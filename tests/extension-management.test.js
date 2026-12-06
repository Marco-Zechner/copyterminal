const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { createExtensionManagementTool, ACTIONS } = require("../extensions/management");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-extension-management-"));
    const directory = fs.realpathSync.native(temporary);
    const config = createExtensionConfig(directory);
    const root = config.load().roots.tools;
    const management = createExtensionManagementTool({ config });

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    function createRoot() {
        fs.mkdirSync(root, { recursive: true });
    }

    function create(id = "example-tool", context = {}) {
        return management.run({
            action: "create-tool", id, expectedRoot: root
        }, context);
    }

    function validate(id = "example-tool", context = {}) {
        return management.run({ action: "validate-tool", id }, context);
    }

    return { directory, config, root, management, createRoot, create, validate };
}

test("Management exposes tool management and read-only Skills actions", () => {
    assert.deepEqual(ACTIONS, ["list", "create-tool", "validate-tool", "list-skills", "search-skills", "get-skill"]);
    assert.ok(Object.isFrozen(ACTIONS));
    assert.throws(() => createExtensionManagementTool({}), /configuration/);
});

test("Default management listing reports locations without creating storage", async t => {
    const f = fixture(t);

    const result = await f.management.run();

    assert.equal(result.ok, true);
    assert.ok(result.output.includes(JSON.stringify(f.root)));
    assert.match(result.output, /"status": "missing"/);
    assert.match(result.output, /"complete": true/);
    assert.match(result.output, /"entries": \[\]/);

    for (const root of Object.values(f.config.load().roots)) {
        assert.equal(fs.existsSync(root), false);
    }
});

test("Starter creation is visible on the next listing and does not grant authorization", async t => {
    const f = fixture(t);

    f.createRoot();

    const created = await f.create();

    assert.equal(created.ok, true);
    assert.match(created.output, /"authorizationGranted": false/);
    assert.match(created.output, /"status": "definition-ready"/);

    const listed = await f.management.run({ action: "list" });

    assert.equal(listed.ok, true);
    assert.match(listed.output, /"id": "example-tool"/);
    assert.match(listed.output, /"status": "definition-ready"/);
    assert.match(listed.output, /"entrypoint": "index.cjs"/);

    assert.equal(fs.existsSync(path.join(f.directory, "allowed-roots.json")), false);
});

test("Creation refuses missing roots, occupied destinations and outdated configured locations", async t => {
    const f = fixture(t);

    const missing = await f.create();

    assert.equal(missing.ok, false);
    assert.equal(fs.existsSync(f.root), false);

    f.createRoot();

    const created = await f.create();

    assert.equal(created.ok, true);

    const implementation = path.join(f.root, "example-tool", "index.cjs");
    const original = fs.readFileSync(implementation);

    const duplicate = await f.create();

    assert.equal(duplicate.ok, false);
    assert.deepEqual(fs.readFileSync(implementation), original);

    const alternative = path.join(f.directory, "alternative");

    fs.mkdirSync(alternative);
    f.config.save({ tools: alternative });

    const stale = await f.create("another-tool");

    assert.equal(stale.ok, false);
    assert.match(stale.error, /Tools root changed/);
    assert.deepEqual(fs.readdirSync(alternative), []);
});

test("Validation observes edits and removal without loading implementation code", async t => {
    const f = fixture(t);

    f.createRoot();

    assert.equal((await f.create()).ok, true);

    const directory = path.join(f.root, "example-tool");
    const implementation = path.join(directory, "index.cjs");
    const manifestFile = path.join(directory, "extension.json");

    fs.writeFileSync(implementation, 'throw new Error("MUST_NOT_EXECUTE");');

    const ready = await f.validate();

    assert.equal(ready.ok, true);
    assert.match(ready.output, /"status": "definition-ready"/);

    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));

    manifest.definition.runtime = "unsupported";
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));

    const invalid = await f.validate();

    assert.equal(invalid.ok, false);
    assert.match(invalid.output, /"status": "invalid-definition"/);
    assert.match(invalid.output, /INVALID_TOOL_DEFINITION/);

    fs.rmSync(directory, { recursive: true });

    const removed = await f.validate();

    assert.equal(removed.ok, false);
    assert.match(removed.error, /was not found/);
});

test("Validation reports name conflicts instead of selecting an arbitrary candidate", async t => {
    const f = fixture(t);

    f.createRoot();

    assert.equal((await f.create()).ok, true);

    fs.cpSync(path.join(f.root, "example-tool"), path.join(f.root, "duplicate"), {
        recursive: true
    });

    const result = await f.validate();

    assert.equal(result.ok, false);
    assert.match(result.error, /multiple candidates/);

    assert.equal([...result.output.matchAll(/"status": "conflict"/g)].length, 2);
});

test("Listing retains invalid candidates and their diagnostics", async t => {
    const f = fixture(t);

    f.createRoot();

    const directory = path.join(f.root, "broken");

    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, "extension.json"), "{broken");

    const result = await f.management.run();

    assert.equal(result.ok, true);
    assert.match(result.output, /"id": null/);
    assert.match(result.output, /"status": "invalid"/);
    assert.ok(result.output.includes(JSON.stringify(directory)));
});

test("Management rejects arbitrary destinations, unknown arguments and activation requests", async t => {
    const f = fixture(t);

    f.createRoot();

    const requests = [
        null,
        [],
        { action: "enable", id: "example-tool" },
        { action: "grant-root", path: f.root },
        { action: "list", path: f.directory },
        { action: "validate-tool" },
        { action: "validate-tool", id: "../outside" },
        { action: "create-tool", id: "example-tool" },
        { action: "create-tool", id: "example-tool", expectedRoot: f.root, activate: true },
        { action: "create-tool", id: "example-tool", expectedRoot: f.root, content: "arbitrary" },
        JSON.parse('{"action":"list","__proto__":"invalid"}')
    ];

    for (const request of requests) {
        const result = await f.management.run(request);

        assert.equal(result.ok, false, JSON.stringify(request));
    }

    assert.deepEqual(fs.readdirSync(f.root), []);
    assert.equal(fs.existsSync(path.join(f.directory, "allowed-roots.json")), false);
});

test("Management honors cancellation before discovery or creation", async t => {
    const f = fixture(t);
    const controller = new AbortController();

    f.createRoot();
    controller.abort();

    const context = { signal: controller.signal };

    const listed = await f.management.run({}, context);
    const created = await f.create("cancelled-tool", context);

    assert.equal(listed.ok, false);
    assert.equal(created.ok, false);
    assert.deepEqual(fs.readdirSync(f.root), []);
});

test("Management rejects catalog observations when locations change during discovery", async t => {
    const f = fixture(t);
    const alternative = path.join(f.directory, "alternative");

    f.createRoot();
    fs.mkdirSync(alternative);

    let checkpoints = 0;

    const result = await f.management.run({}, {
        checkpoint() {
            if (++checkpoints === 3) {
                f.config.save({ tools: alternative });
            }
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /locations changed during discovery/);
});