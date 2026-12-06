const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { createToolTrustStore } = require("../extensions/tool-trust-store");
const { createToolTrustService } = require("../extensions/tool-trust");
const { createToolMenuActions } = require("../extensions/tool-menu-actions");
const { definition } = require("./helpers/dynamic-tool-fixtures");

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-repair-review-"));
    const root = fs.realpathSync.native(temporary);
    const tools = path.join(root, "tools");
    const data = path.join(root, "data");

    t.after(() => fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

    fs.mkdirSync(tools);

    const config = createExtensionConfig(data);
    config.save({ tools });

    const store = createToolTrustStore(data);
    const copies = [];
    let confirmations = 0;

    const trust = createToolTrustService({
        config, store,
        async confirmApproval() {
            confirmations++;
            return true;
        }
    });

    const actions = createToolMenuActions({
        config, store, trust,
        async copyText(text) {
            copies.push(text);
            return true;
        }
    });

    function bundle(id, relativePath = id, toolDefinition = definition()) {
        const directory = path.join(tools, relativePath);
        fs.mkdirSync(directory, { recursive: true });

        const manifest = path.join(directory, "extension.json");
        const implementation = path.join(directory, "index.cjs");

        fs.writeFileSync(manifest, JSON.stringify({
            version: 1, kind: "tools", id, definition: toolDefinition
        }));
        fs.writeFileSync(path.join(directory, "help.md"), "# Fixture\n");
        fs.writeFileSync(implementation, 'throw new Error("REPAIR_REVIEW_MUST_NOT_EXECUTE");\n');

        return { directory, manifest, implementation, id };
    }

    async function row(directory) {
        const result = (await actions.load()).rows.find(item => item.directory === directory);
        assert.ok(result, `Missing tool directory: ${directory}`);
        return result;
    }

    return { root, tools, store, copies, actions, bundle, row, confirmations: () => confirmations };
}

function assertRepairOnly(row) {
    assert.match(row.selectionId, /^[0-9a-f-]{36}$/);
    assert.equal(row.canReview, true);
    assert.equal(row.canEnable, false);
    assert.equal(row.canDisable, false);
}

test("Malformed manifests can be reviewed by discovered directory without a validated identity", async t => {
    const f = fixture(t);
    const tool = f.bundle("broken-tool", "nested/broken-tool");

    fs.writeFileSync(tool.manifest, "{ invalid JSON");

    const row = await f.row(tool.directory);

    assert.equal(row.id, null);
    assert.equal(row.definitionStatus, "invalid");
    assertRepairOnly(row);

    const reviewed = await f.actions.review(row.selectionId);

    assert.equal(reviewed.mode, "repair");
    assert.equal(reviewed.inventoryComplete, true);
    assert.equal(reviewed.id, row.relativePath);
    assert.match(reviewed.fingerprint, /^[0-9a-f]{64}$/);
    assert.ok(reviewed.prompt.includes(JSON.stringify(tool.directory)));
    assert.match(reviewed.prompt, /Approval eligibility: none/);
    assert.match(reviewed.prompt, /FILE "extension\.json"/);
    assert.match(reviewed.prompt, /FILE "index\.cjs"/);
    assert.doesNotMatch(reviewed.prompt, /REPAIR_REVIEW_MUST_NOT_EXECUTE/);
    assert.equal(reviewed.prompt, f.copies[0]);
    assert.deepEqual(f.store.load().records, []);
    assert.equal(f.confirmations(), 0);
});

test("Repair Review explicitly reports unavailable inventories without traversing linked directories", async t => {
    const f = fixture(t);
    const tool = f.bundle("broken-tool");

    fs.unlinkSync(tool.implementation);

    const outside = path.join(f.root, "external");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "outside-only.txt"), "PRIVATE_FIXTURE_DATA");

    fs.symlinkSync(outside, path.join(tool.directory, "external-link"),
        process.platform === "win32" ? "junction" : "dir");

    const row = await f.row(tool.directory);
    assertRepairOnly(row);

    const reviewed = await f.actions.review(row.selectionId);

    assert.equal(reviewed.mode, "repair");
    assert.equal(reviewed.inventoryComplete, false);
    assert.equal(reviewed.fingerprint, null);
    assert.match(reviewed.prompt, /## Inventory unavailable/);
    assert.match(reviewed.prompt, /No complete inventory or bundle fingerprint is asserted/);
    assert.doesNotMatch(reviewed.prompt, /outside-only\.txt|PRIVATE_FIXTURE_DATA/);
    assert.doesNotMatch(reviewed.prompt, /## Complete observed bundle inventory/);
    assert.deepEqual(f.store.load().records, []);
    assert.equal(f.confirmations(), 0);
});

test("Repair selections expire when a candidate becomes valid and cannot replace earlier trust-bound Review", async t => {
    const f = fixture(t);
    const tool = f.bundle("example-tool");
    const original = fs.readFileSync(tool.implementation, "utf8");

    const before = await f.actions.review((await f.row(tool.directory)).selectionId);
    assert.equal(before.mode, "security-audit");

    fs.unlinkSync(tool.implementation);

    const repair = await f.actions.review((await f.row(tool.directory)).selectionId);
    assert.equal(repair.mode, "repair");

    const stale = await f.row(tool.directory);
    assertRepairOnly(stale);

    fs.writeFileSync(tool.implementation, original + "\n// Repaired version.");

    await assert.rejects(f.actions.review(stale.selectionId), { code: "TOOL_SELECTION_CHANGED" });

    const repaired = await f.row(tool.directory);
    assert.equal(repaired.definitionStatus, "definition-ready");
    assert.equal(repaired.canEnable, true);

    // Repair Review did not replace or erase the earlier valid Review.
    await assert.rejects(f.actions.enable(repaired.selectionId), /reviewed tool version/i);

    assert.equal(f.confirmations(), 0);
    assert.equal(f.store.get(tool.id), null);

    const freshReview = await f.actions.review((await f.row(tool.directory)).selectionId);
    assert.equal(freshReview.mode, "security-audit");
    assert.notEqual(freshReview.fingerprint, before.fingerprint);

    const approved = await f.actions.enable((await f.row(tool.directory)).selectionId);

    assert.equal(approved.state, "enabled");
    assert.equal(f.confirmations(), 1);
    assert.equal(f.store.get(tool.id).fingerprint, freshReview.fingerprint);
});

test("Reserved and platform-unavailable tools remain reviewable but cannot be activated", async t => {
    const f = fixture(t);
    const reserved = f.bundle("echo", "reserved-echo");
    const unsupported = f.bundle("other-platform", "other-platform", {
        ...definition(),
        platforms: [process.platform === "win32" ? "linux" : "win32"]
    });

    for (const [tool, expected] of [[reserved, "reserved"], [unsupported, "platform-unavailable"]]) {
        const row = await f.row(tool.directory);

        assert.equal(row.definitionStatus, expected);
        assertRepairOnly(row);

        await assert.rejects(f.actions.enable(row.selectionId), { code: "TOOL_SELECTION_CHANGED" });

        const result = await f.actions.review(row.selectionId);

        assert.equal(result.mode, "repair");
        assert.equal(result.inventoryComplete, true);
        assert.ok(result.prompt.includes(expected));
        assert.match(result.prompt, /Approval eligibility: none/);
    }

    assert.deepEqual(f.store.load().records, []);
    assert.equal(f.confirmations(), 0);
});