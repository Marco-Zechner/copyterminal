const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createApplicationExtensionManagement } = require("../extensions/application-management");
const { createToolApprovalConfirmation } = require("../extensions/tool-approval-dialog");
const { definition } = require("./helpers/dynamic-tool-fixtures");

const ID = "example-tool";

function deferred() {
    let resolve;
    const promise = new Promise(accept => { resolve = accept; });

    return { promise, resolve };
}

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-app-management-"));
    const root = fs.realpathSync.native(temporary);
    const data = path.join(root, "data");
    const tools = path.join(root, "tools");
    const directory = path.join(tools, ID);
    const implementation = path.join(directory, "index.cjs");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
        version: 1, kind: "tools", id: ID, definition: definition()
    }));
    fs.writeFileSync(path.join(directory, "help.md"), "# Example\n");
    fs.writeFileSync(implementation, 'throw new Error("Management must never execute tools.");');

    const handlers = new Map();
    const dialogs = [];
    const copies = [];
    const pickers = [];

    function createWindow() {
        const frame = {};
        const window = {
            destroyed: false,
            isDestroyed() { return this.destroyed; },
            webContents: {
                mainFrame: frame,
                destroyed: false,
                isDestroyed() { return this.destroyed; }
            }
        };

        return { window, frame };
    }

    const first = createWindow();
    const second = createWindow();

    let idle = true;
    let response = async () => ({ response: 0 });
    let clipboardResponse = async () => ({ ok: true });
    let pickerResponse = async () => ({ canceled: true });

    const service = createApplicationExtensionManagement({
        sharedDataDirectory: data,
        ipcMain: {
            handle(channel, handler) {
                assert.equal(handlers.has(channel), false);

                handlers.set(channel, handler);
            }
        },
        authorizeSender(event) {
            if (![first.window, second.window].includes(event?.owner?.window)) return null;

            const { window, frame } = event.owner;

            if (window.destroyed || window.webContents.destroyed
                || window.webContents.mainFrame !== frame) return null;

            // Match production: each request constructs a new wrapper,
            // while its main frame has a stable object identity.
            return { window, frame };
        },
        assertIdle() {
            if (!idle) throw new Error("Application is busy.");
        },
        async showMessageBox(window, options) {
            dialogs.push({ window, options });

            return response(window, options);
        },
        async showOpenDialog(window, options) {
            pickers.push({ window, options });

            return pickerResponse(window, options);
        },
        async copyText(text) {
            copies.push(text);

            return clipboardResponse(text);
        }
    });

    service.config.save({ tools });

    function invoke(channel, argument, owner = first) {
        assert.ok(handlers.has(channel), `Missing IPC channel ${channel}`);

        return handlers.get(channel)({ owner }, argument);
    }

    async function load(owner = first) {
        const result = await invoke("extensions:load", undefined, owner);

        assert.equal(result.ok, true, result.error);

        return result;
    }

    async function row(owner = first) {
        const result = await load(owner);
        const current = result.toolMenu.rows.find(item => item.id === ID);

        assert.ok(current, "Missing dynamic tool row.");

        return current;
    }

    async function enable() {
        const selected = await row();
        const result = await invoke("extensions:enable-tool", selected.selectionId);

        assert.equal(result.ok, true, result.error);
        assert.equal(result.cancelled, false);

        return service.store.get(ID);
    }

    return {
        root, data, tools, directory, implementation, service, handlers,
        first, second, dialogs, copies, pickers, invoke, load, row, enable,
        setIdle(value) { idle = value; },
        setResponse(value) { response = value; },
        setClipboardResponse(value) { clipboardResponse = value; },
        setPickerResponse(value) { pickerResponse = value; }
    };
}

test("Application management composes the actual catalog, trust store, Review and native approval services", async t => {
    const f = fixture(t);

    const discovered = await f.row();

    assert.equal(discovered.state, "untrusted");
    assert.equal(f.service.store.get(ID), null);
    assert.equal(f.dialogs.length, 0);

    const review = await f.invoke("extensions:review-tool", discovered.selectionId);

    assert.equal(review.ok, true, review.error);
    assert.equal(review.copied, true);
    assert.equal(review.mode, "security-audit");
    assert.ok(f.copies[0].includes(review.fingerprint));

    assert.equal(f.service.store.get(ID), null);

    const declined = await f.invoke("extensions:enable-tool", (await f.row()).selectionId);

    assert.equal(declined.ok, true);
    assert.equal(declined.cancelled, true);
    assert.equal(f.service.store.get(ID), null);

    f.setResponse(async () => ({ response: 1 }));

    const approved = await f.enable();

    assert.equal(approved.state, "enabled");
    assert.equal(approved.fingerprint, review.fingerprint);
    assert.equal(approved.directory, f.directory);

    const dialog = f.dialogs.at(-1);

    assert.equal(dialog.window, f.first.window);
    assert.equal(dialog.options.type, "warning");
    assert.deepEqual(dialog.options.buttons, ["Cancel", "Approve"]);
    assert.equal(dialog.options.defaultId, 0);
    assert.equal(dialog.options.cancelId, 0);
    assert.ok(dialog.options.detail.includes(f.directory));
    assert.ok(dialog.options.detail.includes("Installation: Standalone Tools"));
    assert.ok(dialog.options.detail.includes(approved.fingerprint));
    assert.ok(dialog.options.detail.includes("ordinary user permissions"));

    const enabled = await f.row();

    assert.equal(enabled.state, "enabled");
    assert.equal(enabled.canDisable, true);

    const disabled = await f.invoke("extensions:disable-tool", enabled.selectionId);

    assert.equal(disabled.ok, true);
    assert.equal(disabled.state, "disabled");
    assert.equal(f.service.store.get(ID).fingerprint, null);
    assert.equal(f.service.isBusy(), false);
});

test("Native approval accepts only the explicit numeric Approve response", async () => {
    const owner = {};
    let response;

    const confirmation = createToolApprovalConfirmation({
        getOwner: () => owner,
        assertCanChange() {},
        async showMessageBox(window, options) {
            assert.equal(window, owner);
            assert.equal(options.defaultId, 0);

            return response;
        }
    });

    const observation = {
        status: "untrusted",
        candidate: { status: "definition-ready" },
        approval: {
            id: ID,
            directory: "/tools/example-tool",
            root: "/tools",
            fingerprint: "a".repeat(64),
            fingerprintVersion: 1
        }
    };

    for (const value of [
        undefined, null, {}, { response: 0 }, { response: 2 },
        { response: "1" }, { response: true }
    ]) {
        response = value;

        assert.equal(await confirmation(observation), false);
    }

    response = { response: 1 };

    assert.equal(await confirmation(observation), true);
});

test("Native approval identifies the owning skill and binds the actual associated installation", async t => {
    const f = fixture(t);
    const skills = f.service.config.load().roots.skills;
    const directory = path.join(skills, "github");
    const container = path.join(directory, "tools");
    const associated = path.join(container, ID);
    fs.mkdirSync(container, { recursive: true });
    fs.writeFileSync(path.join(directory, "extension.json"), JSON.stringify({
        version: 1, kind: "skills", id: "github", definition: {}
    }));
    for (const lod of [0, 1, 2]) fs.writeFileSync(path.join(directory, `LOD${lod}.md`), "GitHub instructions.");
    fs.renameSync(f.directory, associated);

    const row = await f.row();
    assert.equal(row.origin.kind, "skill");
    assert.equal(row.origin.skillId, "github");
    assert.equal(row.state, "untrusted");

    f.setResponse(async () => ({ response: 1 }));
    const approved = await f.enable();
    const detail = f.dialogs.at(-1).options.detail;
    assert.ok(detail.includes("Installation: Skill github"));
    assert.ok(detail.includes(directory));
    assert.ok(detail.includes(approved.fingerprint));
    assert.equal(approved.directory, associated);
    assert.equal(approved.root, skills);
});

test("Unknown windows and selections published for another window cannot request approval", async t => {
    const f = fixture(t);

    const selected = await f.row(f.first);

    const unauthorized = await f.invoke("extensions:enable-tool", selected.selectionId, null);

    assert.equal(unauthorized.ok, false);

    const otherWindow = await f.invoke("extensions:enable-tool", selected.selectionId, f.second);

    assert.equal(otherWindow.ok, false);
    assert.match(otherWindow.error, /different window/i);

    assert.equal(f.dialogs.length, 0);
    assert.equal(f.service.store.get(ID), null);

    const newer = await f.row(f.second);

    const stale = await f.invoke("extensions:enable-tool", selected.selectionId, f.first);

    assert.equal(stale.ok, false);

    f.setResponse(async () => ({ response: 1 }));

    const accepted = await f.invoke("extensions:enable-tool", newer.selectionId, f.second);

    assert.equal(accepted.ok, true, accepted.error);
    assert.equal(f.dialogs.at(-1).window, f.second.window);
    assert.equal(f.service.store.get(ID).state, "enabled");
});

test("An approval dialog holds the shared management lock until the decision settles", { timeout: 30000 }, async t => {
    const f = fixture(t);
    const entered = deferred();
    const finish = deferred();

    f.setResponse(async () => {
        entered.resolve();

        return finish.promise;
    });

    const selected = await f.row();
    const pending = f.invoke("extensions:enable-tool", selected.selectionId);

    try {
        await Promise.race([
            entered.promise,
            pending.then(result => {
                throw new Error(`Approval returned before opening its dialog: ${JSON.stringify(result)}`);
            })
        ]);

        assert.equal(f.service.isBusy(), true);

        for (const [channel, argument] of [
            ["extensions:load", undefined],
            ["extensions:choose-root", "tools"],
            ["extensions:review-tool", selected.selectionId],
            ["extensions:disable-tool", selected.selectionId]
        ]) {
            const result = await f.invoke(channel, argument);

            assert.equal(result.ok, false);
            assert.match(result.error, /operation is in progress/i);
        }

        f.setIdle(false);
    } finally {
        finish.resolve({ response: 1 });
    }

    const rejected = await pending;

    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /application is busy/i);
    assert.equal(f.service.store.get(ID), null);
    assert.equal(f.service.isBusy(), false);

    f.setIdle(true);
    f.setResponse(async () => ({ response: 1 }));

    assert.equal((await f.enable()).state, "enabled");
});

test("Replacing the requesting main frame while confirmation is open prevents approval", async t => {
    const f = fixture(t);

    f.setResponse(async window => {
        window.webContents.mainFrame = {};

        return { response: 1 };
    });

    const result = await f.invoke("extensions:enable-tool", (await f.row()).selectionId);

    assert.equal(result.ok, false);
    assert.match(result.error, /requesting window is no longer available/i);
    assert.equal(f.service.store.get(ID), null);
    assert.equal(f.service.isBusy(), false);

    assert.equal((await f.row(f.second)).state, "untrusted");
});

test("Failed clipboard publication cannot replace an existing Review binding", async t => {
    const f = fixture(t);

    const original = await f.invoke("extensions:review-tool", (await f.row()).selectionId);

    assert.equal(original.ok, true, original.error);

    fs.appendFileSync(f.implementation, "\n// Changed after Review.");

    f.setClipboardResponse(async () => ({ ok: false, error: "Fixture clipboard unavailable." }));

    const failed = await f.invoke("extensions:review-tool", (await f.row()).selectionId);

    assert.equal(failed.ok, false);
    assert.match(failed.error, /clipboard unavailable/i);

    const rejected = await f.invoke("extensions:enable-tool", (await f.row()).selectionId);

    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /reviewed tool version/i);

    assert.equal(f.service.store.get(ID), null);
    assert.equal(f.dialogs.length, 0);
});

test("Tool root changes immediately invalidate approvals even without another renderer refresh", async t => {
    const f = fixture(t);

    f.setResponse(async () => ({ response: 1 }));

    const approved = await f.enable();

    const other = path.join(f.root, "other-tools");

    fs.mkdirSync(other);
    fs.cpSync(f.directory, path.join(other, ID), { recursive: true });

    f.setPickerResponse(async () => ({ canceled: false, filePaths: [other] }));

    const changed = await f.invoke("extensions:choose-root", "tools");

    assert.equal(changed.ok, true, changed.error);
    assert.equal(f.pickers.at(-1).window, f.first.window);
    assert.equal(f.service.config.load().roots.tools, other);

    // Check persistence immediately, before any new load request.
    const revoked = f.service.store.get(ID);

    assert.equal(revoked.state, "changed");
    assert.equal(revoked.fingerprint, null);
    assert.notEqual(revoked.revision, approved.revision);

    f.setPickerResponse(async () => ({ canceled: false, filePaths: [f.tools] }));

    assert.equal((await f.invoke("extensions:choose-root", "tools")).ok, true);
    assert.equal(f.service.store.get(ID).state, "changed");
    assert.equal((await f.row()).state, "changed");
});

test("A completed root change reports trust-refresh failure without claiming rollback", async t => {
    const f = fixture(t);
    const other = path.join(f.root, "other-tools");

    fs.mkdirSync(other);

    const selected = await f.row();
    const trustFile = path.join(f.data, "tool-trust.json");

    fs.writeFileSync(trustFile, "{");
    f.setPickerResponse(async () => ({ canceled: false, filePaths: [other] }));

    const changed = await f.invoke("extensions:choose-root", "tools");

    assert.equal(changed.ok, false);
    assert.match(changed.error, /location operation completed, but trust refresh failed/i);
    assert.equal(f.service.config.load().roots.tools, other);
    assert.equal(f.service.isBusy(), false);

    const stale = await f.invoke("extensions:enable-tool", selected.selectionId);

    assert.equal(stale.ok, false);
    assert.equal(f.dialogs.length, 0);

    // Remove only the deliberately malformed test fixture.
    fs.unlinkSync(trustFile);

    assert.equal((await f.load()).toolMenu.rows.length, 0);
});