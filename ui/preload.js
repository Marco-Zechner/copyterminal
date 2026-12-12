const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("copyTerminal", {
    platform: process.platform,
    chooseRootFolder: () => ipcRenderer.invoke("select-root-folder"),
    loadRootFolder: () => ipcRenderer.invoke("root:load"),
    saveRootFolder: value => ipcRenderer.invoke("root:save", value),
    loadAllowedRoots: () => ipcRenderer.invoke("allowed-roots:load"),
    addPermanentAllowedRoot: () => ipcRenderer.invoke("allowed-roots:add-permanent"),
    removeAllowedRoot: (scope, directory) => ipcRenderer.invoke("allowed-roots:remove", { scope, directory }),
    getGitTracking: cwd => ipcRenderer.invoke("git-tracking:get", cwd),
    getAppInfo: () => ipcRenderer.invoke("app:info"),
    loadExtensions: () => ipcRenderer.invoke("extensions:load"),
    chooseExtensionRoot: kind => ipcRenderer.invoke("extensions:choose-root", kind),
    resetExtensionRoot: kind => ipcRenderer.invoke("extensions:reset-root", kind),
    createExtensionRoot: kind => ipcRenderer.invoke("extensions:create-root", kind),
    restoreExtensionDefaults: kind => ipcRenderer.invoke("extensions:restore-defaults", kind),
    reviewExtensionTool: selectionId => ipcRenderer.invoke("extensions:review-tool", selectionId),
    enableExtensionTool: selectionId => ipcRenderer.invoke("extensions:enable-tool", selectionId),
    disableExtensionTool: selectionId => ipcRenderer.invoke("extensions:disable-tool", selectionId),
    setReminderPolicy: request => ipcRenderer.invoke("extensions:set-reminder-policy", request),
    listSkills: request => ipcRenderer.invoke("skills:list", request),
    searchSkills: request => ipcRenderer.invoke("skills:search", request),
    getSkill: request => ipcRenderer.invoke("skills:get", request),
    loadMenuSettings: () => ipcRenderer.invoke("menu-settings:load"),
    saveMenuSettings: patch => ipcRenderer.invoke("menu-settings:save", patch),
    start: (mode, input, cwd, nativeInteraction = true, preparationId) => ipcRenderer.invoke("terminal:start", { mode, input, cwd, nativeInteraction, ...(mode === "agent" ? { preparationId } : {}) }),
    stop: () => ipcRenderer.invoke("terminal:stop"),
    getExecutionSnapshot: () => ipcRenderer.invoke("terminal:execution-snapshot"),
    requestExecutionSkip: request => ipcRenderer.invoke("terminal:execution-skip", request),
    sendInteractionInput: (id, value, echo = false) => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "send", value, echo }),
    endInteractionInput: id => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "end" }),
    stopInteraction: id => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "stop" }),
    terminateInteraction: id => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "terminate" }),
    viewInteraction: id => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "view" }),
    getInteractionDeadline: id => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "deadline-state" }),
    pauseInteractionDeadline: id => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "pause-deadline" }),
    resumeInteractionDeadline: id => ipcRenderer.invoke("terminal:interaction-operation", { id, action: "resume-deadline" }),
    copy: text => ipcRenderer.invoke("copy-text", text),
    copyGuidePrompt: () => ipcRenderer.invoke("guide-prompt:copy"),
    copyFile: id => ipcRenderer.invoke("copy-file", id),
    showFile: id => ipcRenderer.invoke("show-file", id),
    readClipboard: () => ipcRenderer.invoke("read-text"),
    parseAgentInput: input => ipcRenderer.invoke("agent:parse", input),
    prepareAgentInput: input => ipcRenderer.invoke("agent:prepare", input),
    parseHotfixInput: input => ipcRenderer.invoke("hotfix:parse", input),
    extractHotfixInput: input => ipcRenderer.invoke("hotfix:extract", input),
    startHotfix: (input, agentSource) => ipcRenderer.invoke("hotfix:start", { input, agentSource }),
    diagnoseAgent: source => ipcRenderer.invoke("diagnostics:agent", source),
    diagnoseShell: source => ipcRenderer.invoke("diagnostics:shell", source),
    loadGlobalIgnore: () => ipcRenderer.invoke("global-ignore:load"),
    saveGlobalIgnore: (text, revision) => ipcRenderer.invoke("global-ignore:save", { text, revision }),

    onAgentRegistryChanged: callback => {
        const listener = () => callback();
        ipcRenderer.on("agent:registry-changed", listener);
        return () => ipcRenderer.removeListener("agent:registry-changed", listener);
    },

    onOutput: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on("terminal:output", listener);
        return () => ipcRenderer.removeListener("terminal:output", listener);
    },

    onInteraction: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on("terminal:interaction", listener);
        return () => ipcRenderer.removeListener("terminal:interaction", listener);
    },

    onExit: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on("terminal:exit", listener);
        return () => ipcRenderer.removeListener("terminal:exit", listener);
    }
});

window.addEventListener("DOMContentLoaded", async () => {
    try {
        const result = await ipcRenderer.invoke("root:load");

        if (!result.ok) throw new Error(result.error);

        const rootFolder = document.getElementById("rootFolder");

        if (rootFolder) {
            rootFolder.value = result.path;
            rootFolder.dataset.rootSource = result.source;
            rootFolder.dataset.rootDirty = "false";

            rootFolder.dispatchEvent(new Event("copyterminal-root-changed"));
        }

        if (result.warning) {
            const status = document.getElementById("status");
            if (status) status.textContent = result.warning;
        }
    } catch (error) {
        const status = document.getElementById("status");
        if (status) status.textContent = `Root initialization failed: ${error.message}`;
    }
});
