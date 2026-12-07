const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createSkillService } = require("../../extensions/skill-service");
const { registerSkillIpc } = require("../../extensions/skill-ipc");
const attachmentModel = require("../../ui/skill-attachments");

async function verifySkillAttachmentsWorkspace() {
    const results = [];
    const history = window.RunHistory;
    const api = window.copyTerminal;
    const get = id => document.getElementById(id);
    const skills = get("skillAttachmentsButton");
    const dialog = get("skillBrowser");
    const status = get("status");
    const browserStatus = get("skillBrowserStatus");
    const output = get("outputText");

    function assert(condition, message) {
        if (!condition) throw new Error(message);
    }

    function equal(actual, expected, message) {
        assert(actual === expected,
            `${message}\nExpected: ${JSON.stringify(expected)}\nActual: ${JSON.stringify(actual)}`);
    }

    async function until(predicate, message) {
        const deadline = performance.now() + 15000;

        while (!predicate()) {
            assert(performance.now() < deadline,
                `${message}\nWorkspace: ${status.textContent}\nSkills: ${browserStatus.textContent}`);
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    async function createHistory(label, raw, processed, reminderReport) {
        const source = ["@agent-" + "start", `~~:echo ${label}`, "@agent-" + "end"].join("\n");
        const parsed = await api.parseAgentInput(source);
        assert(parsed.ok, parsed.error || "Fixture input did not parse.");

        const id = history.start({
            mode: "agent", input: parsed.modules,
            inputSource: { prefix: "", raw: source, suffix: "" },
            outputSource: { prefix: "", suffix: "" },
            effectiveSource: source, outputView: "processed"
        });

        equal(history.getSkillAttachments(id, "", ""), null, "Running entry exposed attachments.");

        history.appendOutput(raw, "ui", processed);
        history.finish({ code: 0, signal: null, reminderReport });

        return { id, source, raw, processed };
    }

    async function load(entry) {
        const button = document.querySelector(`[data-history-load="${entry.id}"]`);
        assert(button, "Missing fixture History entry.");
        button.click();

        await until(() => status.textContent === "Loaded agent history" && !skills.disabled,
            "History did not restore an attachable execution.");

        equal(output.value, entry.processed, "History changed its original output.");
        equal(window.LineEditor.getValue(get("agentRawInput")), entry.source, "History changed input source.");
    }

    async function open() {
        skills.click();

        await until(() => dialog.open && browserStatus.textContent === "Skills catalog updated.",
            "Skills browser did not load the real catalog.");
    }

    async function close() {
        get("skillBrowserClose").click();
        await until(() => !dialog.open && get("skillBrowserPreviewText").value === "", "Skills browser did not close.");
    }

    async function copy(expected) {
        status.textContent = "Awaiting fixture copy";
        get("copyButton").click();

        await until(() => status.textContent === expected, "Output copy did not settle.");
    }

    async function preview(level, expectedContent) {
        const card = dialog.querySelector('[data-skill-id="github"]');
        assert(card, "Missing GitHub skill in browser.");

        card.querySelector("select").value = String(level);
        card.querySelector('[data-skill-preview="github"]').click();

        await until(() => !get("skillBrowserPreview").hidden
            && browserStatus.textContent.includes("before attaching"),
        "Selected skill preview did not settle.");

        equal(get("skillBrowserPreviewText").value, expectedContent.replace(/\r\n|\r/g, "\n"),
            "Preview returned the wrong document.");
    }

    const first = await createHistory("SKILL_ATTACHMENT_FIRST", "RAW_FIRST\n", "PROCESSED_FIRST\n");
    const second = await createHistory("SKILL_ATTACHMENT_SECOND", "RAW_SECOND\n", "PROCESSED_SECOND\n");

    await load(first);
    await open();

    equal(dialog.querySelectorAll("[data-skill-id]").length, 2, "Unexpected discovery count.");

    get("skillBrowserQuery").value = "git repository";
    get("skillBrowserSearchButton").click();

    await until(() => dialog.querySelectorAll("[data-skill-id]").length === 1,
        "Literal Skills search did not filter the catalog.");

    assert(dialog.querySelector('[data-skill-id="github"]').textContent.includes("skill-reference-probe (metadata-ready)"),
        "Skills listing omitted its associated tool.");
    await preview(0, "Original full instructions.\r\nGrüße 世界\r");
    assert(get("skillBrowserPreviewTools").textContent.includes("skill-reference-probe (metadata-ready)"),
        "Skill preview omitted its associated tool.");

    equal(skills.textContent, "Skills", "Preview implicitly attached the skill.");

    get("skillBrowserAttach").click();

    await until(() => skills.textContent === "Skills (1)", "Attachment count did not update.");

    const retained = history.getSkillAttachments(first.id, first.raw, first.processed);

    equal(retained.length, 1, "Missing History attachment.");
    equal(retained[0].content, "Original full instructions.\r\nGrüße 世界\r", "History normalized the document.");
    equal(retained[0].associatedTools.entries[0].id, "skill-reference-probe", "History omitted associated references.");

    equal(history.getSkillAttachments(first.id, "wrong transcript", first.processed), null,
        "A mismatching transcript exposed attachments.");

    await close();

    equal(output.value, first.processed, "Attachment rewrote processed output.");

    await copy("Output and attached skills copied");

    get("rawOutputMode").click();

    await until(() => output.value === first.raw, "Raw output did not remain intact.");
    await copy("Output and attached skills copied");

    results.push("Manual Skills browser retrieves exact LOD content and attaches context without altering Raw or Processed output");

    await load(second);

    equal(skills.textContent, "Skills", "Attachment leaked into another History entry.");
    await copy("Output copied");

    await load(first);

    equal(skills.textContent, "Skills (1)", "Historical attachment was not restored.");
    await open();

    dialog.querySelector('[data-skill-view="github"]').click();

    equal(get("skillBrowserPreviewText").value, "Original full instructions.\nGrüße 世界\n",
        "Viewing a retained attachment silently loaded newer disk contents.");
    equal(get("skillBrowserAttach").hidden, true, "Viewing retained content exposed an implicit replacement.");
    assert(get("skillBrowserPreviewTools").textContent.includes("Recorded at retrieval: Associated tools: skill-reference-probe"),
        "Historical reference was not clearly retained as historical.");

    await preview(0, "Updated full instructions.");
    equal(get("skillBrowserPreviewTools").textContent, "", "Fresh preview retained a removed tool.");

    get("skillBrowserAttach").click();

    await until(() => history.getSkillAttachments(first.id, first.raw, first.processed)?.[0]?.content
        === "Updated full instructions.", "Explicit reattachment did not replace the version.");

    equal(retained[0].content, "Original full instructions.\r\nGrüße 世界\r", "Reattachment mutated an older snapshot.");
    equal(retained[0].associatedTools.total, 1, "Reattachment mutated retained tool references.");
    equal(history.getSkillAttachments(first.id, first.raw, first.processed)[0].associatedTools.total, 0,
        "Reattachment did not refresh associated-tool references.");

    await close();
    await copy("Output and attached skills copied");

    await open();

    dialog.querySelector('[data-skill-remove="github"]').click();

    await until(() => skills.textContent === "Skills", "Removing the attachment did not update its count.");

    await close();
    await copy("Output copied");

    equal(output.value, first.processed, "Removing context changed original output.");

    const report = {
        entries: [{
            id: "prefer-guarded-file-tools", detector: "native-file-tool",
            priority: 50, cooldownRuns: 3,
            content: "Use guarded file tools when appropriate.",
            bytes: 40,
            sha256: "e8ac3f7ea73dfcafca3e46510bc32c0083c28fd58b2ff6c9463ced5b422c8d0a",
            trigger: {
                ordinal: 1, tool: "bash", operation: "write-text",
                suggestedTools: ["write", "replace"], reason: "A simple literal text write."
            }
        }],
        diagnostics: [], limited: false
    };

    const reminded = await createHistory("REMINDER_CONTEXT", "RAW_REMINDER\n", "PROCESSED_REMINDER\n", report);
    const retainedReport = history.getReminderReport(reminded.id, reminded.raw, reminded.processed);

    equal(retainedReport.entries[0].content, report.entries[0].content, "History omitted contextual guidance.");
    assert(Object.isFrozen(retainedReport.entries[0]), "Reminder History snapshot is mutable.");
    equal(history.getReminderReport(reminded.id, "wrong transcript", reminded.processed), null,
        "Mismatching output exposed contextual reminders.");

    report.entries[0].content = "Modified later.";
    await load(reminded);
    await copy("Output and contextual reminders copied");

    get("rawOutputMode").click();
    await until(() => output.value === reminded.raw, "Reminder attachment changed Raw output.");
    await copy("Output and contextual reminders copied");

    await load(second);
    equal(history.getReminderReport(second.id, second.raw, second.processed), null,
        "Reminder context leaked into another History entry.");
    await copy("Output copied");

    await load(reminded);
    equal(history.getReminderReport(reminded.id, reminded.raw, reminded.processed).entries[0].content,
        "Use guarded file tools when appropriate.", "Historical guidance changed after retrieval.");

    const viewer = get("reminderViewerButton");
    assert(!viewer.hidden && !viewer.disabled, "Historical reminder viewer is unavailable.");
    equal(viewer.textContent, "Reminders (1)", "Incorrect reminder count.");
    viewer.click();
    const reminderDialog = get("reminderViewer");
    assert(reminderDialog?.open, "Reminder viewer did not open.");
    assert(reminderDialog.textContent.includes("Invocation 1"), "Viewer omitted trigger identity.");
    assert(reminderDialog.textContent.includes("Use guarded file tools when appropriate."), "Viewer omitted retained guidance.");
    const checkbox = reminderDialog.querySelector('[data-reminder-include="prefer-guarded-file-tools"]');
    assert(checkbox?.checked, "Reminder was not included by default.");
    checkbox.click();
    equal(viewer.textContent, "Reminders (0/1)", "Suppression count did not update.");
    equal(history.getReminderSelection(reminded.id, reminded.raw, reminded.processed).excludedIds[0],
        "prefer-guarded-file-tools", "History did not retain the suppression.");
    equal(history.getReminderReport(reminded.id, reminded.raw, reminded.processed), retainedReport, "Suppression replaced the original observation.");
    equal(history.setReminderIncluded(reminded.id, "wrong transcript", reminded.processed, "prefer-guarded-file-tools", true),
        false, "Mismatched output changed reminder selection.");
    equal(history.setReminderIncluded(reminded.id, reminded.raw, reminded.processed, "missing-reminder", false),
        false, "Unknown reminder changed the selection.");
    get("reminderViewerClose").click();
    await until(() => !get("reminderViewer"), "Viewer did not close.");
    equal(output.value, reminded.processed, "Suppression modified output.");
    await copy("Output copied");
    get("rawOutputMode").click();
    await until(() => output.value === reminded.raw, "Suppression modified Raw output.");
    await copy("Output copied");

    await load(second);
    assert(viewer.hidden && viewer.disabled, "Reminder viewer leaked into another History entry.");
    await load(reminded);
    equal(viewer.textContent, "Reminders (0/1)", "Historical suppression was lost.");
    viewer.click();
    const restored = get("reminderViewer").querySelector('[data-reminder-include="prefer-guarded-file-tools"]');
    assert(!restored.checked, "Viewer did not restore suppression.");
    restored.click();
    equal(viewer.textContent, "Reminders (1)", "Reinclusion did not update count.");
    get("reminderViewerClose").click();
    await until(() => !get("reminderViewer"), "Viewer did not close after reinclusion.");
    await copy("Output and contextual reminders copied");

    // Exercise the real authorized Menu IPC, not a renderer-only mock.
    const panel = get("extensionPanel");
    const wasOpen = panel.open;
    panel.open = true;
    get("refreshExtensions").click();

    const globalSwitch = () => panel.querySelector('[aria-label="Contextual reminders"]');
    const individualSwitch = () => panel.querySelector('[aria-label="Reminder prefer-guarded-file-tools"]');

    async function waitPolicy(globalEnabled, individuallyEnabled) {
        await until(() => globalSwitch()?.getAttribute("aria-checked") === String(globalEnabled)
            && individualSwitch()?.getAttribute("aria-checked") === String(individuallyEnabled)
            && !globalSwitch().disabled && !individualSwitch().disabled && !get("refreshExtensions").disabled,
        "Reminder Menu policy did not settle.");
    }

    await waitPolicy(true, true);
    globalSwitch().click();
    await waitPolicy(false, true);
    individualSwitch().click();
    await waitPolicy(false, false);
    globalSwitch().click();
    await waitPolicy(true, false);
    individualSwitch().click();
    await waitPolicy(true, true);

    const row = panel.querySelector('[data-reminder-id="prefer-guarded-file-tools"]');
    assert(row.textContent.includes("Cooldown: 3 runs"), "Reminder definition omitted its cooldown.");
    assert(!Array.from(row.querySelectorAll("button")).some(button =>
        ["Review", "Enable", "Disable"].includes(button.textContent)),
    "Reminder exposed executable approval controls.");

    panel.open = wasOpen;
    equal(output.value, reminded.processed, "Changing policy altered historical output.");
    equal(history.getReminderReport(reminded.id, reminded.raw, reminded.processed), retainedReport,
        "Changing policy replaced the historical reminder snapshot.");

    results.push("History isolates skill attachments and preserves retained versions until explicit reattachment or removal");

    return results;
}

async function runSkillAttachmentAcceptance({ ipcMain, window, config, directory, executeDynamicAcceptance, assertIdle }) {
    const skills = path.join(directory, "manual-skills");
    fs.mkdirSync(skills, { recursive: true });

    function bundle(id, description, full) {
        const folder = path.join(skills, id);
        fs.mkdirSync(folder);

        fs.writeFileSync(path.join(folder, "extension.json"), JSON.stringify({
            version: 1, kind: "skills", id, definition: {}
        }));
        fs.writeFileSync(path.join(folder, "LOD2.md"), description);
        fs.writeFileSync(path.join(folder, "LOD1.md"), "Intermediate instructions.");
        fs.writeFileSync(path.join(folder, "LOD0.md"), full);
        fs.writeFileSync(path.join(folder, "index.cjs"), 'throw new Error("UNEXPECTED_SKILL_EXECUTION");');

        return folder;
    }

    const original = "Original full instructions.\r\nGrüße 世界\r";
    const updated = "Updated full instructions.";
    const github = bundle("github", "Git repository workflow.", original);
    const associated = path.join(github, "tools", "skill-reference-probe");
    fs.mkdirSync(associated, { recursive: true });
    fs.writeFileSync(path.join(associated, "extension.json"), JSON.stringify({
        version: 1, kind: "tools", id: "skill-reference-probe",
        definition: { description: "Skill reference probe.", runtime: "node", entrypoint: "index.cjs",
            platforms: ["win32", "linux"], arguments: [], payload: "none" }
    }));
    fs.writeFileSync(path.join(associated, "help.md"), "# Skill reference probe");
    fs.writeFileSync(path.join(associated, "index.cjs"), 'throw new Error("UNEXPECTED_ASSOCIATED_EXECUTION");');
    bundle("testing", "Regression testing workflow.", "Testing instructions.");

    config.save({ skills });

    const reminder = path.join(config.load().roots.reminders, "prefer-guarded-file-tools");
    fs.mkdirSync(reminder, { recursive: true });
    fs.writeFileSync(path.join(reminder, "extension.json"), JSON.stringify({
        version: 1, kind: "reminders", id: "prefer-guarded-file-tools",
        definition: { detector: "native-file-tool", cooldownRuns: 3 }
    }));
    fs.writeFileSync(path.join(reminder, "reminder.md"), "Use guarded file tools when appropriate.");

    const ipc = registerSkillIpc(ipcMain, {
        service: createSkillService({ config }),
        assertIdle,
        authorizeSender(event) {
            assert.equal(event.sender, window.webContents);
            assert.equal(event.senderFrame, window.webContents.mainFrame);
            return { window, frame: event.senderFrame };
        }
    });

    const copies = [];

    ipcMain.removeHandler("copy-text");
    ipcMain.handle("copy-text", (event, text) => {
        assert.equal(event.sender, window.webContents);
        assert.equal(typeof text, "string");
        copies.push(text);

        // Update the installed skill after the original snapshot is
        // attached. Viewing History must never silently fetch this text.
        if (copies.length === 1) {
            fs.writeFileSync(path.join(github, "LOD0.md"), updated);
            fs.rmSync(associated, { recursive: true });
        }

        return { ok: true };
    });

    const results = await executeDynamicAcceptance("Manual Skills attachment acceptance", verifySkillAttachmentsWorkspace);

    function verifyCopy(text, transcript, content) {
        assert.ok(text.startsWith(transcript + attachmentModel.BEGIN));
        assert.ok(text.endsWith(attachmentModel.END));

        const data = JSON.parse(text.slice(
            transcript.length + attachmentModel.BEGIN.length, -attachmentModel.END.length));

        assert.equal(data.kind, "attached-skill-context");
        assert.equal(data.attachments.length, 1);

        const attachment = data.attachments[0];

        assert.equal(attachment.id, "github");
        assert.equal(attachment.lod, 0);
        assert.equal(attachment.content, content);
        assert.equal(attachment.bytes, Buffer.byteLength(content));
        assert.equal(attachment.sha256, createHash("sha256").update(content).digest("hex"));
        const entries = content === original ? [{ id: "skill-reference-probe", status: "metadata-ready" }] : [];
        assert.deepEqual(attachment.associatedTools, { complete: true, total: entries.length, omitted: 0, entries });
    }

    assert.equal(results.length, 2);
    assert.equal(copies.length, 11);
    verifyCopy(copies[0], "PROCESSED_FIRST\n", original);
    verifyCopy(copies[1], "RAW_FIRST\n", original);
    assert.equal(copies[2], "PROCESSED_SECOND\n");
    verifyCopy(copies[3], "PROCESSED_FIRST\n", updated);
    assert.equal(copies[4], "PROCESSED_FIRST\n");
    const reminderModel = require("../../ui/reminder-context");
    for (const [index, transcript] of [[5, "PROCESSED_REMINDER\n"], [6, "RAW_REMINDER\n"]]) {
        const copied = copies[index];
        assert.ok(copied.startsWith(transcript + reminderModel.BEGIN));
        assert.ok(copied.endsWith(reminderModel.END));
        const payload = JSON.parse(copied.slice(transcript.length + reminderModel.BEGIN.length, -reminderModel.END.length));
        assert.equal(payload.kind, "contextual-reminders");
        assert.equal(payload.entries.length, 1);
        assert.equal(payload.entries[0].content, "Use guarded file tools when appropriate.");
        assert.equal(payload.entries[0].trigger.ordinal, 1);
    }
    assert.equal(copies[7], "PROCESSED_SECOND\n");
    assert.equal(copies[8], "PROCESSED_REMINDER\n");
    assert.equal(copies[9], "RAW_REMINDER\n");
    assert.equal(copies[10], copies[5], "Reinclusion did not restore the original copied context.");
    assert.equal(ipc.isBusy(), false);

    const policy = config.reminderPolicy.load();
    assert.equal(policy.enabled, true);
    assert.deepEqual(policy.disabledIds, []);
    assert.ok(policy.revision, "Reminder switches did not persist a policy revision.");
    assert.deepEqual(policy.deliveries, [], "Menu operations must not claim reminder deliveries.");

    return results;
}

module.exports = { runSkillAttachmentAcceptance };