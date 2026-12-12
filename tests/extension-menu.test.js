const test = require("node:test");
const assert = require("node:assert/strict");
const { createExtensionMenu } = require("../ui/extension-menu");

test("Reminder controls reflect persisted policy without exposing executable approval actions", async () => {
    const f = fixture();
    const id = "prefer-guarded-file-tools";
    f.current.catalogs.reminders.status = "ready";
    f.current.reminderMenu = {
        policy: { enabled: true, disabledIds: [] },
        entries: [{ id, directory: "/reminders/example", relativePath: "example",
            status: "definition-ready", diagnostics: [],
            definition: { detector: "native-file-tool", priority: 50, cooldownRuns: 3 } }]
    };
    f.api.setReminderPolicy = async request => {
        f.calls.push(["reminder-policy", request]);
        const policy = f.current.reminderMenu.policy;
        if (request.id) policy.disabledIds = request.enabled ? [] : [request.id];
        else policy.enabled = request.enabled;
        return { ok: true, reminderPolicyChanged: true };
    };

    await f.menu.refresh();
    assert.match(texts(f.section("reminders")), /Cooldown: 3 runs/);
    const global = f.button("reminders", "Disable all reminders");
    assert.equal(global.attributes["aria-checked"], "true");
    await global.fire("click");
    assert.equal(f.button("reminders", "Enable all reminders").attributes["aria-checked"], "false");
    assert.match(texts(f.section("reminders")), /globally disabled/);
    await f.button("reminders", "Disable reminder").fire("click");
    assert.equal(f.button("reminders", "Enable reminder").attributes["aria-checked"], "false");
    assert.match(texts(f.section("reminders")), /Individually disabled/);
    assert.equal(descendants(f.section("reminders")).some(node =>
        node.tagName === "button" && ["Review", "Enable", "Disable"].includes(node.textContent)), false);
    assert.deepEqual(f.calls.filter(call => call[0] === "reminder-policy"), [
        ["reminder-policy", { enabled: false }], ["reminder-policy", { id, enabled: false }]
    ]);

    f.current.reminderMenu.policy = null;
    await f.menu.refresh();
    assert.match(texts(f.section("reminders")), /Reminder settings unavailable/);
});

test("Default restoration is available only for default Skills and Reminders locations", async () => {
    const f = fixture();

    f.current.settings.overrides.reminders = "/custom/reminders";
    f.current.settings.roots.reminders = "/custom/reminders";

    f.api.restoreExtensionDefaults = async kind => {
        f.calls.push(["restore", kind]);
        return { ok: true, defaultProvisioning: { entries: [
            { id: "tool-creation", status: "installed" },
            { id: "extension-authoring", status: "existing-identity" }
        ] } };
    };

    await f.menu.refresh();

    assert.equal(descendants(f.section("tools")).some(node =>
        node.tagName === "button" && node.textContent === "Restore defaults"), false);

    assert.equal(f.button("skills", "Restore defaults").disabled, false);
    assert.equal(f.button("reminders", "Restore defaults").disabled, true);

    await f.button("reminders", "Restore defaults").fire("click");
    assert.deepEqual(f.calls, [["load"]]);

    await f.button("skills", "Restore defaults").fire("click");

    assert.deepEqual(f.calls, [["load"], ["restore", "skills"], ["load"]]);
    assert.match(f.status.textContent, /1 installed, 1 existing preserved/);
    assert.match(f.status.textContent, /Installed: tool-creation/);
    assert.equal(f.status.dataset.state, "success");

    await f.button("reminders", "Reset").fire("click");
    assert.equal(f.button("reminders", "Restore defaults").disabled, false);
});

test("Restoration locks management controls and reports partial outcomes without hiding catalogs", async () => {
    const f = fixture();
    let finish;

    f.api.restoreExtensionDefaults = kind => {
        f.calls.push(["restore", kind]);
        return new Promise(resolve => { finish = resolve; });
    };

    await f.menu.refresh();

    const pending = f.button("skills", "Restore defaults").fire("click");

    assert.equal(f.refresh.disabled, true);
    assert.equal(f.button("skills", "Restore defaults").disabled, true);
    assert.equal(f.button("reminders", "Restore defaults").disabled, true);
    assert.equal(f.button("tools", "Choose folder...").disabled, true);
    assert.equal(f.status.dataset.state, "loading");

    await f.menu.refresh();
    assert.deepEqual(f.calls, [["load"], ["restore", "skills"]]);

    finish({ ok: true, defaultProvisioning: { entries: [
        { id: "tool-creation", status: "installed" },
        { id: "extension-authoring", status: "deferred", message: "Invalid existing manifest." }
    ] } });

    await pending;

    assert.equal(f.refresh.disabled, false);
    assert.equal(f.button("skills", "Restore defaults").disabled, false);
    assert.equal(f.groups.children.length, 3);
    assert.match(f.status.textContent, /1 installed, 0 existing preserved/);
    assert.match(f.status.textContent, /extension-authoring: deferred/);
    assert.match(f.status.textContent, /Invalid existing manifest/);
    assert.equal(f.status.dataset.state, "error");
    assert.deepEqual(f.calls, [["load"], ["restore", "skills"], ["load"]]);
});

test("Restoration never reports a missing outcome or occupied destination as successful installation", async () => {
    const f = fixture();

    f.api.restoreExtensionDefaults = async () => ({ ok: true });

    await f.menu.refresh();
    await f.button("skills", "Restore defaults").fire("click");

    assert.match(f.status.textContent, /Missing default restoration outcomes/);
    assert.equal(f.status.dataset.state, "error");

    f.api.restoreExtensionDefaults = async () => ({ ok: true, defaultProvisioning: { entries: [
        { id: "tool-creation", status: "occupied" },
        { id: "extension-authoring", status: "existing-identity" }
    ] } });

    await f.menu.refresh();
    await f.button("skills", "Restore defaults").fire("click");

    assert.match(f.status.textContent, /0 installed, 1 existing preserved/);
    assert.match(f.status.textContent, /destination occupied; existing files preserved/);
    assert.equal(f.status.dataset.state, "error");
    assert.equal(f.groups.children.length, 3);
});

const KINDS = ["tools", "skills", "reminders"];

class Element {
    constructor(tag) {
        this.tagName = tag;
        this.children = [];
        this.listeners = new Map();
        this.attributes = {};
        this.dataset = {};
        this.style = {};
        this.textContent = "";
        this.disabled = false;
        this.open = false;
    }

    append(...children) {
        this.children.push(...children);
    }

    replaceChildren(...children) {
        this.children = children;
    }

    setAttribute(name, value) {
        this.attributes[name] = value;
    }

    addEventListener(name, callback) {
        this.listeners.set(name, callback);
    }

    fire(name) {
        if (name === "click" && this.disabled) return;
        return this.listeners.get(name)?.();
    }
}

function descendants(node) {
    return [node, ...node.children.flatMap(descendants)];
}

function texts(node) {
    return descendants(node).map(child => child.textContent).join("\n");
}

function snapshot() {
    const defaults = Object.fromEntries(KINDS.map(kind => [kind, `/app/extensions/${kind}`]));
    const overrides = Object.fromEntries(KINDS.map(kind => [kind, null]));
    const catalogs = Object.fromEntries(KINDS.map(kind => [
        kind, { status: "missing", complete: true, entries: [], diagnostics: [] }
    ]));

    return {
        ok: true,
        settings: { defaults, overrides, roots: { ...defaults } },
        catalogs
    };
}

function fixture() {
    const panel = new Element("details");
    const groups = new Element("div");
    const refresh = new Element("button");
    const status = new Element("div");

    const elements = {
        extensionPanel: panel,
        extensionGroups: groups,
        refreshExtensions: refresh,
        extensionStatus: status
    };

    const document = {
        getElementById: id => elements[id],
        createElement: tag => new Element(tag)
    };

    const calls = [];
    let current = snapshot();

    const api = {
        async loadExtensions() {
            calls.push(["load"]);
            if (!current.ok) return current;

            const catalog = current.catalogs.tools;
            return { ...current, toolMenu: current.toolMenu ?? {
                ...catalog, rows: catalog.entries.map(entry => ({
                    ...entry, id: entry.manifest?.id ?? null,
                    definitionStatus: entry.status, state: entry.status,
                    selectionId: null, canReview: false, canEnable: false, canDisable: false
                }))
            } };
        },
        async chooseExtensionRoot(kind) {
            calls.push(["choose", kind]);
            return { ok: true, cancelled: true };
        },
        async createExtensionRoot(kind) {
            calls.push(["create", kind]);
            current.catalogs[kind].status = "ready";
            return { ok: true };
        },
        async resetExtensionRoot(kind) {
            calls.push(["reset", kind]);
            current.settings.overrides[kind] = null;
            current.settings.roots[kind] = current.settings.defaults[kind];
            return { ok: true };
        }
    };

    const menu = createExtensionMenu(document, api);

    function section(kind) {
        return groups.children[KINDS.indexOf(kind)];
    }

    function button(kind, label) {
        const result = descendants(section(kind)).find(node =>
            node.tagName === "button" && node.textContent === label);

        assert.ok(result, `Missing ${kind} button ${label}`);

        return result;
    }

    return {
        panel, groups, refresh, status, api, calls, menu, section, button,
        get current() { return current; },
        set current(value) { current = value; }
    };
}

test("The menu discovers extensions on opening, not during initialization", async () => {
    const f = fixture();

    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.groups.children, []);

    await f.panel.fire("toggle");

    assert.deepEqual(f.calls, []);

    f.panel.open = true;
    await f.panel.fire("toggle");

    assert.deepEqual(f.calls, [["load"]]);
    assert.equal(f.groups.children.length, 3);

    for (const kind of KINDS) {
        assert.match(texts(f.section(kind)), /Folder does not exist/);
        assert.equal(f.button(kind, "Create folder").disabled, false);
        assert.equal(f.button(kind, "Reset").disabled, true);
    }

    assert.equal(f.status.dataset.state, "success");
});

test("Choosing and creating folders invoke the relevant operation and refresh discovery", async () => {
    const f = fixture();

    await f.menu.refresh();
    f.calls.length = 0;

    await f.button("skills", "Choose folder...").fire("click");

    assert.deepEqual(f.calls, [["choose", "skills"], ["load"]]);
    assert.match(f.status.textContent, /Selection cancelled/);

    f.calls.length = 0;

    await f.button("tools", "Create folder").fire("click");

    assert.deepEqual(f.calls, [["create", "tools"], ["load"]]);
    assert.equal(f.button("tools", "Create folder").disabled, true);
    assert.equal(f.button("skills", "Create folder").disabled, false);
    assert.match(texts(f.section("tools")), /No extensions discovered/);
});

test("Reset is available only for custom locations", async () => {
    const f = fixture();

    f.current.settings.overrides.reminders = "/custom/reminders";
    f.current.settings.roots.reminders = "/custom/reminders";

    await f.menu.refresh();

    assert.ok(texts(f.section("reminders")).includes("Custom: /custom/reminders"));
    assert.equal(f.button("reminders", "Reset").disabled, false);
    assert.equal(f.button("tools", "Reset").disabled, true);

    f.calls.length = 0;

    await f.button("reminders", "Reset").fire("click");

    assert.deepEqual(f.calls, [["reset", "reminders"], ["load"]]);
    assert.equal(f.button("reminders", "Reset").disabled, true);
    assert.ok(texts(f.section("reminders")).includes("Default: /app/extensions/reminders"));
});

test("Catalog entries and diagnostics are rendered as ordinary text", async () => {
    const f = fixture();

    f.current.catalogs.tools = {
        status: "ready",
        complete: true,
        diagnostics: [],
        entries: [
            {
                manifest: { id: "example" },
                directory: "/tools/example",
                relativePath: "example",
                status: "metadata-ready",
                diagnostics: []
            },
            {
                manifest: null,
                directory: "/tools/broken",
                relativePath: "broken",
                status: "invalid",
                diagnostics: [{ code: "INVALID_JSON", message: "<script>unexpected</script>" }]
            }
        ]
    };

    await f.menu.refresh();

    const text = texts(f.section("tools"));

    assert.match(text, /2 discovered/);
    assert.match(text, /Metadata valid/);
    assert.match(text, /INVALID_JSON/);
    assert.ok(text.includes("<script>unexpected</script>"));

    assert.equal(descendants(f.groups).some(node => node.tagName === "script"), false);
    assert.equal(f.status.dataset.state, "success");
});

test("Incomplete catalogs display their diagnostics without hiding other roots", async () => {
    const f = fixture();

    f.current.catalogs.tools = {
        status: "incomplete",
        complete: false,
        entries: [],
        diagnostics: [{ code: "ENTRY_LIMIT", message: "Too many entries" }]
    };

    await f.menu.refresh();

    assert.match(texts(f.section("tools")), /Discovery incomplete/);
    assert.match(texts(f.section("tools")), /ENTRY_LIMIT/);
    assert.match(texts(f.section("skills")), /Folder does not exist/);
    assert.equal(f.status.dataset.state, "error");
    assert.equal(f.button("tools", "Choose folder...").disabled, false);
});

test("Overlapping refreshes and location changes are prevented", async () => {
    const f = fixture();

    await f.menu.refresh();

    let finish;

    f.api.chooseExtensionRoot = () => new Promise(resolve => {
        finish = resolve;
    });

    const pending = f.button("tools", "Choose folder...").fire("click");

    assert.equal(f.refresh.disabled, true);
    assert.equal(f.button("skills", "Choose folder...").disabled, true);

    await f.menu.refresh();

    assert.deepEqual(f.calls, [["load"]]);

    finish({ ok: true, cancelled: true });

    await pending;

    assert.equal(f.refresh.disabled, false);
    assert.equal(f.button("skills", "Choose folder...").disabled, false);
    assert.deepEqual(f.calls, [["load"], ["load"]]);
});

test("Failed operations discard stale displays and permit recovery through refresh", async () => {
    const f = fixture();

    await f.menu.refresh();

    f.current = { ok: false, error: "Configuration unavailable." };

    await f.refresh.fire("click");

    assert.deepEqual(f.groups.children, []);
    assert.match(f.status.textContent, /Configuration unavailable/);
    assert.equal(f.status.dataset.state, "error");
    assert.equal(f.refresh.disabled, false);

    f.current = snapshot();

    await f.refresh.fire("click");

    assert.equal(f.groups.children.length, 3);
    assert.equal(f.status.dataset.state, "success");
});

function setToolRow(f, state, selectionId = "current-selection") {
    f.current.catalogs.tools.status = "ready";

    f.current.toolMenu = {
        status: "ready",
        complete: true,
        diagnostics: [],
        rows: [{
            id: "example-tool",
            directory: "/app/extensions/tools/example-tool",
            relativePath: "example-tool",
            definitionStatus: "definition-ready",
            state,
            selectionId,
            canReview: true,
            canEnable: state !== "enabled",
            canDisable: state === "enabled",
            diagnostics: []
        }]
    };
}

test("Menu identifies both installation origins and links Skills to the shared Tools list", async () => {
    const f = fixture();
    setToolRow(f, "untrusted");
    const standalone = f.current.toolMenu.rows[0];
    standalone.origin = { kind: "standalone" };
    const skillDirectory = "/app/extensions/skills/github";
    f.current.catalogs.skills = {
        status: "ready", complete: true, diagnostics: [],
        entries: [{ manifest: { id: "github" }, directory: skillDirectory, relativePath: "github",
            status: "metadata-ready", diagnostics: [] }]
    };
    f.current.toolMenu.rows.push({ ...standalone, id: "repo-info", selectionId: "associated-selection",
        directory: `${skillDirectory}/tools/repo-info`, relativePath: "github/tools/repo-info",
        origin: { kind: "skill", skillId: "github", skillDirectory } });

    await f.menu.refresh();
    assert.match(texts(f.section("tools")), /Source: Standalone Tools/);
    assert.match(texts(f.section("tools")), /Source: Skill github/);
    assert.match(texts(f.section("skills")), /Associated tools: 1/);
    assert.equal(descendants(f.section("skills")).some(node =>
        node.tagName === "button" && ["Review", "Enable", "Disable"].includes(node.textContent)), false);

    f.current.toolMenu.rows.shift();
    f.current.catalogs.tools.status = "missing";
    await f.menu.refresh();
    assert.match(texts(f.section("tools")), /Standalone Tools folder does not exist/);
    assert.equal(f.button("tools", "Create folder").disabled, false);
    assert.match(texts(f.section("skills")), /Associated tools: 1/);
});

test("Tool approval controls use opaque selections and refresh authoritative state", async () => {
    const f = fixture();

    setToolRow(f, "untrusted", "selection-one");

    f.api.enableExtensionTool = async id => {
        f.calls.push(["enable", id]);

        setToolRow(f, "enabled", "selection-two");

        return { ok: true, id: "example-tool", state: "enabled" };
    };

    f.api.disableExtensionTool = async id => {
        f.calls.push(["disable", id]);

        setToolRow(f, "disabled", "selection-three");

        return { ok: true, id: "example-tool", state: "disabled" };
    };

    await f.menu.refresh();

    const enable = f.button("tools", "Enable");

    assert.equal(enable.attributes.role, "switch");
    assert.equal(enable.attributes["aria-checked"], "false");
    assert.match(texts(f.section("tools")), /Untrusted/);

    await enable.fire("click");

    assert.deepEqual(f.calls, [["load"], ["enable", "selection-one"], ["load"]]);

    const disable = f.button("tools", "Disable");

    assert.equal(disable.attributes["aria-checked"], "true");
    assert.match(texts(f.section("tools")), /Approved - fingerprint matches/);
    assert.match(f.status.textContent, /Approval saved/);

    await disable.fire("click");

    assert.deepEqual(f.calls.slice(-2), [["disable", "selection-two"], ["load"]]);
    assert.equal(f.button("tools", "Enable").attributes["aria-checked"], "false");
    assert.match(texts(f.section("tools")), /Disabled - approval cleared/);
});

test("Pending confirmation locks every management control without optimistic approval", async () => {
    const f = fixture();

    setToolRow(f, "untrusted");

    let finish;

    f.api.enableExtensionTool = () => new Promise(resolve => {
        finish = resolve;
    });

    await f.menu.refresh();

    const enable = f.button("tools", "Enable");
    const pending = enable.fire("click");

    assert.equal(enable.attributes["aria-checked"], "false");
    assert.equal(f.refresh.disabled, true);
    assert.equal(f.button("tools", "Review").disabled, true);
    assert.equal(f.button("skills", "Choose folder...").disabled, true);

    await f.menu.refresh();

    assert.deepEqual(f.calls, [["load"]]);

    setToolRow(f, "untrusted", "new-selection");
    finish({ ok: true, id: "example-tool", cancelled: true });

    await pending;

    assert.equal(f.refresh.disabled, false);
    assert.equal(f.button("tools", "Enable").attributes["aria-checked"], "false");
    assert.match(f.status.textContent, /Approval cancelled/);
});

test("Review reports copy success, never optimistically enables, and recovers after failure", async () => {
    const f = fixture();

    setToolRow(f, "changed", "review-selection");

    f.api.reviewExtensionTool = async id => {
        f.calls.push(["review", id]);

        setToolRow(f, "changed", "next-selection");

        return { ok: true, id: "example-tool", copied: true, mode: "security-audit" };
    };

    await f.menu.refresh();
    await f.button("tools", "Review").fire("click");

    assert.deepEqual(f.calls, [["load"], ["review", "review-selection"], ["load"]]);
    assert.match(f.status.textContent, /Review prompt copied \(security-audit\)/);
    assert.match(texts(f.section("tools")), /Changed - approval cleared/);
    assert.equal(f.button("tools", "Enable").attributes["aria-checked"], "false");

    f.api.reviewExtensionTool = async () => ({ ok: false, error: "Clipboard unavailable." });

    await f.button("tools", "Review").fire("click");

    assert.equal(f.groups.children.length, 0);
    assert.equal(f.refresh.disabled, false);
    assert.match(f.status.textContent, /Clipboard unavailable/);

    await f.menu.refresh();

    assert.equal(f.button("tools", "Enable").attributes["aria-checked"], "false");
});

test("Invalid and unavailable rows display diagnostics without approval controls", async () => {
    const f = fixture();

    f.current.catalogs.tools.status = "ready";
    f.current.toolMenu = {
        status: "ready",
        complete: true,
        diagnostics: [],
        rows: [
            {
                id: "broken-tool",
                directory: "/tools/broken",
                relativePath: "broken",
                definitionStatus: "invalid-definition",
                state: "invalid-definition",
                selectionId: null,
                diagnostics: [{ code: "MISSING_FILE", message: "Missing entrypoint." }]
            },
            {
                id: "unavailable-tool",
                directory: "/tools/unavailable",
                relativePath: "unavailable",
                definitionStatus: "definition-ready",
                state: "unavailable",
                selectionId: null,
                error: "Bundle could not be verified.",
                diagnostics: []
            }
        ]
    };

    await f.menu.refresh();

    const section = f.section("tools");

    assert.match(texts(section), /Invalid tool definition/);
    assert.match(texts(section), /MISSING_FILE/);
    assert.match(texts(section), /Unavailable for verification/);
    assert.match(texts(section), /Bundle could not be verified/);

    assert.equal(descendants(section).some(node =>
        node.tagName === "button" && ["Review", "Enable", "Disable"].includes(node.textContent)), false);
});

test("Invalid tools with repair selections expose Review but never approval controls", async () => {
    const f = fixture();

    setToolRow(f, "invalid-definition", "repair-selection");

    Object.assign(f.current.toolMenu.rows[0], {
        id: null,
        relativePath: "broken-tool",
        definitionStatus: "invalid",
        state: "invalid",
        canReview: true,
        canEnable: false,
        canDisable: false
    });

    f.api.reviewExtensionTool = async id => {
        f.calls.push(["review", id]);
        return { ok: true, copied: true, mode: "repair", id: "broken-tool" };
    };

    await f.menu.refresh();

    assert.equal(descendants(f.section("tools")).some(node =>
        node.tagName === "button" && ["Enable", "Disable"].includes(node.textContent)), false);

    await f.button("tools", "Review").fire("click");
    assert.deepEqual(f.calls, [["load"], ["review", "repair-selection"], ["load"]]);
    assert.match(f.status.textContent, /Review prompt copied \(repair\)/);
});