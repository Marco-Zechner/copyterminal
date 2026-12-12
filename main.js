const { app, BrowserWindow, dialog, ipcMain, clipboard, ClipboardItem, shell } = require("electron");
const { createFileClipboard } = require("./file-clipboard");
const { readExecutionSnapshot, requestExecutionSkip } = require("./execution-monitor");
const path = require("node:path");
const {
    createInstanceProfile, sweepAbandonedProfiles, launchProfileCleanup
} = require("./instance-profile");

// Persistent preferences are shared; Chromium runtime state is not.
const sharedUserDataDirectory = app.getPath("userData");
const instanceProfile = createInstanceProfile(app.getPath("temp"));

app.setPath("userData", instanceProfile.directory);
app.setPath("sessionData", instanceProfile.directory);

app.once("quit", () => {
    try {
        // Remove Chromium files only after the owning main process exits.
        // If the helper fails, a subsequent startup can recover the profile.
        launchProfileCleanup(instanceProfile, {
            onError: error => console.warn(`Unable to launch instance profile cleanup: ${error.message}`)
        });
    } catch (error) {
        console.warn(`Unable to launch instance profile cleanup: ${error.message}`);
    }
});

// Use native overlay scrollbars without reserving editor space.
const enabledFeatures = app.commandLine.getSwitchValue("enable-features")
    .split(",")
    .filter(feature => feature && !/^OverlayScrollbar(?:[:<]|$)/.test(feature));

enabledFeatures.push("OverlayScrollbar:mode/overlay");
app.commandLine.appendSwitch("enable-features", enabledFeatures.join(","));

const { createGlobalIgnoreConfig } = require("./agent/tools/global-ignore-config");
const { createRunTracker, isReadOnlyAgentRun, configureTrackingStore, getTracking } = require("./agent/modules/text/git-tracking");
const { createRootConfig } = require("./root-config");
const { createAllowedRootsConfig, createRootAuthorization, verifyRoot } = require("./allowed-roots");
const { createRootSession } = require("./root-session");
const { createRootPermissionActions } = require("./root-permission-actions");

configureTrackingStore(path.join(sharedUserDataDirectory, "git-tracking"));
const APP_STARTED_AT = new Date().toLocaleString();

const globalIgnoreConfig = createGlobalIgnoreConfig();
const menuSettingsConfig = require("./settings-config").createSettingsConfig();

const allowedRootsConfig = createAllowedRootsConfig(
    path.join(sharedUserDataDirectory, "allowed-roots.json")
);

const rootAuthorization = createRootAuthorization({
    config: allowedRootsConfig
});

// The execution engine receives no grant or revocation capabilities.
const executionRootAuthorization = Object.freeze({
    resolveSwitch: value => rootAuthorization.resolveSwitch(value),
    list: () => rootAuthorization.list()
});

let rootSession = null;

const modules = {
    shell: require("./shell"),
    agent: require("./agent"),
    hotfix: require("./agent/hotfix")
};

let activeMode = null;
let activeSender = null;
let activeRunTracker = null;
let activeInteraction = null;
let activeFileRun = null;
let finishingRun = false;

const fileClipboard = createFileClipboard({
    clipboard,
    ClipboardItem,
    showItemInFolder: filePath => shell.showItemInFolder(filePath),
    authorize(reference) {
        // The currently selected execution root remains usable without
        // implicitly granting permission to switch back to it later.
        try {
            verifyRoot(rootSession.load().path, reference.root);
            return;
        } catch {
            // Historical roots must still have a current authorization.
        }

        rootAuthorization.resolveSwitch(reference.root);
    },
    assertCopyAllowed(owner) {
        if (!owner || owner.isDestroyed()) {
            throw new Error("The window owning this registration is unavailable.");
        }

        if (activeMode || finishingRun || shutdown.isClosing()) {
            throw new Error("Registered file operations require an idle application.");
        }
    }
});

const { createApplicationShutdown } = require("./application-shutdown");

const shutdown = createApplicationShutdown({
    isActive: () => activeMode !== null,
    stop: () => finishingRun ? { ok: true } : modules[activeMode].stop(),
    quit: () => app.quit(),
    onWarning(message) {
        console.warn(`[Shutdown warning] ${message}`);

        const options = {
            type: "warning",
            title: "CopyTerminal is still stopping",
            message,
            buttons: ["OK"]
        };

        const win = BrowserWindow.getAllWindows()[0];

        const shown = win && !win.isDestroyed()
            ? dialog.showMessageBox(win, options)
            : dialog.showMessageBox(options);

        void shown.catch(error => {
            console.warn(`Unable to display shutdown warning: ${error.message}`);
        });
    }
});

function finish(mode, result) {
    if (activeMode !== mode || finishingRun) return;

    const sender = activeSender;
    const runTracker = activeRunTracker;

    finishingRun = true;

    const interactionArchive = activeInteraction?.finish();
    activeInteraction = null;

    const fileRegistration = fileClipboard.finish(activeFileRun);
    activeFileRun = null;

    void (async () => {
        let gitTracking = null;

        try {
            gitTracking = await runTracker?.get();
        } catch (error) {
            gitTracking = { summary: `Git tracking unavailable: ${error.message ?? String(error)}` };
        }

        try {
            if (sender && !sender.isDestroyed()) {
                sender.send("terminal:exit", { ...result, gitTracking, interactionArchive, fileRegistration });
            }
        } catch (error) {
            console.warn(`Unable to deliver execution result: ${error.message}`);
        } finally {
            activeMode = null;
            activeSender = null;
            activeRunTracker = null;
            finishingRun = false;

            shutdown.settled();
        }
    })();
}

function createWindow() {
    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: 700,
        minHeight: 450,
        backgroundColor: "#15171c",
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, "ui", "preload.js"),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    win.on("close", event => {
        // Keep the window available while cancelling an active run.
        // If cancellation cannot complete, the user must retain a
        // visible application rather than an inaccessible background run.
        if (activeMode || shutdown.isClosing()) {
            shutdown.request(event);
        }
    });

    win.loadFile(path.join(__dirname, "ui", "index.html"));
}

ipcMain.handle("select-root-folder", async () => {
    const result = await dialog.showOpenDialog({
        title: "Select root folder",
        properties: ["openDirectory", "createDirectory"]
    });

    return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("git-tracking:get", async (_event, cwd) => {
    try {
        return { ok: true, tracking: await getTracking(cwd) };
    } catch (error) {
        return { ok: false, error: error.message ?? String(error) };
    }
});

ipcMain.handle("root:load", () => {
    try {
        if (!rootSession) throw new Error("Root settings are not initialized.");

        return {
            ok: true,
            ...rootSession.load()
        };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("root:save", (_event, value) => {
    try {
        if (!rootSession) throw new Error("Root settings are not initialized.");

        if (activeMode || shutdown.isClosing()) {
            throw new Error("Cannot manually select a root during execution or shutdown.");
        }

        return { ok: true, path: rootSession.selectManual(value) };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

const rootPermissionActions = createRootPermissionActions({
    config: allowedRootsConfig,
    authorization: rootAuthorization,
    isClosing: () => shutdown.isClosing(),
    async chooseDirectory() {
        const options = {
            title: "Add permanent allowed root",
            properties: ["openDirectory"]
        };

        const win = BrowserWindow.getFocusedWindow();

        const result = await (win && !win.isDestroyed()
            ? dialog.showOpenDialog(win, options)
            : dialog.showOpenDialog(options));

        return result.canceled ? null : result.filePaths[0];
    }
});

ipcMain.handle("allowed-roots:load", () => {
    try {
        return rootPermissionActions.load();
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("allowed-roots:add-permanent", async () => {
    try {
        return await rootPermissionActions.addPermanent();
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("allowed-roots:remove", (_event, request) => {
    try {
        return rootPermissionActions.remove(request?.scope, request?.directory);
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("copy-text", (_event, value) => fileClipboard.copyText(value));

const { copyGuidePrompt } = require("./guide-prompt");

ipcMain.handle("guide-prompt:copy", async () => {
    try {
        return await copyGuidePrompt({
            version: app.getVersion(),
            runtime: getRuntimeInfo(),
            copyText: fileClipboard.copyText
        });
    } catch (error) {
        return { ok: false, error: error?.message || String(error) };
    }
});

ipcMain.handle("copy-file", async (event, id) => {
    try {
        return await fileClipboard.copyFile(event.sender, id);
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("show-file", async (event, id) => {
    try {
        return await fileClipboard.showFile(event.sender, id);
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("read-text", () => clipboard.readText());
ipcMain.handle("app:info", () => ({
    version: app.getVersion(),
    startedAt: APP_STARTED_AT,
    runtime: getRuntimeInfo()
}));
ipcMain.handle("hotfix:parse", (_event, input) => modules.hotfix.parse(input));
ipcMain.handle("hotfix:extract", (_event, input) => modules.hotfix.extract(input));

const { createShellDiagnosticService } = require("./shell/diagnostics");
const { getRuntimeInfo } = require("./shell/command-runtime");
const { createInteractionRun } = require("./shell/interaction-session");

const shellDiagnostics = createShellDiagnosticService();
ipcMain.handle("diagnostics:shell", (_event, source) => shellDiagnostics.diagnose(source));

const { createApplicationExtensionManagement } = require("./extensions/application-management");
const { createAuthorizedAgentRegistry } = require("./extensions/authorized-agent");
const { createLiveAgentRegistry } = require("./extensions/live-agent");
const { registerAgentRegistryIpc } = require("./extensions/agent-registry-ipc");

function authorizeMainWindow(event) {
    const sender = event.sender;

    if (!sender || sender.isDestroyed()) {
        throw new Error("The requesting window is unavailable.");
    }

    const window = BrowserWindow.fromWebContents(sender);

    if (!window || window.isDestroyed() || window.webContents !== sender
        || !event.senderFrame || event.senderFrame !== sender.mainFrame) {
        throw new Error("This operation requires the application's main window.");
    }

    return { window, frame: event.senderFrame };
}

function assertExtensionIdle() {
    if (activeMode || finishingRun || shutdown.isClosing() || fileClipboard.isBusy()) {
        throw new Error("Extension changes require an idle application.");
    }
}

const extensionManagement = createApplicationExtensionManagement({
    sharedDataDirectory: sharedUserDataDirectory,
    ipcMain, authorizeSender: authorizeMainWindow,
    assertIdle() {
        assertExtensionIdle();
        if (skillIpc.isBusy()) throw new Error("Manual Skills retrieval is in progress.");
    },
    onRegistryChanged() {
        liveAgent.invalidate();

        for (const window of BrowserWindow.getAllWindows()) {
            try {
                if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
                    window.webContents.send("agent:registry-changed");
                }
            } catch (error) {
                // A window can disappear while a management operation
                // settles. Notification failure cannot undo that operation.
                console.warn(`Unable to deliver Agent registry change: ${error.message}`);
            }
        }
    },
    showOpenDialog: (window, options) => dialog.showOpenDialog(window, options),
    showMessageBox: (window, options) => dialog.showMessageBox(window, options),
    copyText: fileClipboard.copyText
});

const extensionConfig = extensionManagement.config;
const { createSkillService } = require("./extensions/skill-service");
const { registerSkillIpc } = require("./extensions/skill-ipc");
const skillIpc = registerSkillIpc(ipcMain, {
    service: createSkillService({ config: extensionConfig }),
    authorizeSender: authorizeMainWindow,
    assertIdle() {
        assertExtensionIdle();
        if (extensionManagement.isBusy()) throw new Error("Extension management is in progress.");
    }
});
const liveAgent = createLiveAgentRegistry({ registry: createAuthorizedAgentRegistry(extensionManagement) });
const agentRegistryIpc = registerAgentRegistryIpc(ipcMain, {
    live: liveAgent, authorizeSender: authorizeMainWindow,
    assertCanPrepare() {
        assertExtensionIdle();
        if (extensionManagement.isBusy()) throw new Error("Extension management is in progress.");
        if (skillIpc.isBusy()) throw new Error("Manual Skills retrieval is in progress.");
    }
});

ipcMain.handle("menu-settings:load", () => {
    try {
        return { ok: true, settings: menuSettingsConfig.load() };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("menu-settings:save", (_event, patch) => {
    try {
        return { ok: true, settings: menuSettingsConfig.save(patch) };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("global-ignore:load", () => {
    try {
        return { ok: true, ...globalIgnoreConfig.load() };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("global-ignore:save", (_event, request) => {
    try {
        return { ok: true, ...globalIgnoreConfig.save(request?.text, request?.revision) };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("hotfix:start", (event, request) => {
    if (shutdown.isClosing()) {
        return { ok: false, error: "CopyTerminal is closing." };
    }

    if (activeMode || finishingRun) {
        return { ok: false, error: "A process is already running." };
    }

    if (extensionManagement.isBusy()) {
        return { ok: false, error: "An extension management operation is still in progress." };
    }
    if (skillIpc.isBusy()) {
        return { ok: false, error: "Manual Skills retrieval is still in progress." };
    }

    if (fileClipboard.isBusy()) {
        return { ok: false, error: "A file or clipboard operation is still in progress." };
    }

    if (typeof request?.input !== "string" ||
        typeof request?.agentSource !== "string") {
        return { ok: false, error: "Hotfix input and Agent source must be text." };
    }

    const sender = event.sender;

    if (sender.isDestroyed()) {
        return { ok: false, error: "The requesting window is unavailable." };
    }

    activeMode = "hotfix";
    activeSender = sender;

    function ownsExecution() {
        return activeMode === "hotfix" && activeSender === sender;
    }

    function releaseRejectedExecution() {
        if (ownsExecution()) {
            activeMode = null;
            activeSender = null;
        }
    }

    try {
        const accepted = modules.hotfix.start({
            input: request.input,
            agentSource: request.agentSource,

            onOutput(value, metadata = {}) {
                if (!ownsExecution() || sender.isDestroyed()) return;

                sender.send("terminal:output", {
                    ...metadata,
                    text: String(value ?? ""),
                    stream: metadata.stream ?? "agent"
                });
            },

            onExit(result) {
                if (!ownsExecution() || finishingRun) return;

                finishingRun = true;

                try {
                    if (!sender.isDestroyed()) {
                        sender.send("terminal:exit", {
                            ...result,
                            mode: "hotfix"
                        });
                    }
                } catch (error) {
                    console.warn(`Unable to deliver Hotfix result: ${error.message}`);
                } finally {
                    activeMode = null;
                    activeSender = null;
                    finishingRun = false;
                    shutdown.settled();
                }
            }
        });

        if (!accepted.ok) releaseRejectedExecution();

        return accepted;
    } catch (error) {
        releaseRejectedExecution();
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("terminal:start", (event, request) => {
    if (shutdown.isClosing()) {
        return { ok: false, error: "CopyTerminal is closing." };
    }

    if (activeMode) return { ok: false, error: "A process is already running." };

    if (extensionManagement.isBusy()) {
        return { ok: false, error: "An extension management operation is still in progress." };
    }
    if (skillIpc.isBusy()) {
        return { ok: false, error: "Manual Skills retrieval is still in progress." };
    }

    if (fileClipboard.isBusy()) {
        return { ok: false, error: "A file or clipboard operation is still in progress." };
    }

    const mode = request?.mode;

    if (request?.nativeInteraction !== undefined && typeof request.nativeInteraction !== "boolean") {
        return { ok: false, error: "Invalid interactive execution option." };
    }

    const nativeInteraction = request?.nativeInteraction !== false;

    if (mode !== "shell" && mode !== "agent") {
        return { ok: false, error: "Unknown terminal execution mode." };
    }

    if (mode === "agent") {
        if (typeof request.input !== "string") return { ok: false, error: "Invalid Agent source." };
    } else {
        if (typeof request.input !== "string" || !request.input.trim()) {
            return { ok: false, error: "Input is empty." };
        }
    }

    let readOnly = false;
    let executionModule = modules[mode];

    if (mode === "agent") {
        try {
            const prepared = agentRegistryIpc.consume(event, request);
            executionModule = prepared.snapshot.service;
            readOnly = !prepared.parsed.modules.some(module => module.dynamicTool === true)
                && isReadOnlyAgentRun(prepared.parsed.modules);
        } catch (error) {
            return { ok: false, error: error.message, code: error.code };
        }
    }

    const runTracker = createRunTracker(request.cwd, { mode, readOnly });

    activeMode = mode;
    activeSender = event.sender;
    activeRunTracker = runTracker;

    try {
        const sender = event.sender;
        const fileRun = fileClipboard.begin(sender);

        activeFileRun = fileRun;

        const interaction = nativeInteraction ? createInteractionRun({
            owner: sender,
            mode,
            cwd: request.cwd,
            publish: snapshot => {
                if (activeInteraction === interaction && activeSender === sender && !sender.isDestroyed()) {
                    sender.send("terminal:interaction", snapshot);
                }
            },
            stop: () => {
                if (activeInteraction !== interaction || activeSender !== sender || finishingRun || shutdown.isClosing()) {
                    return { ok: false, error: "This interactive execution is no longer active." };
                }

                return modules[mode].stop();
            }
        }) : null;

        activeInteraction = interaction;

        const result = executionModule.run({
            input: request.input,
            cwd: request.cwd,
            nativeInteraction,
            onInputReady: interaction?.attach,
            appVersion: app.getVersion(),
            appStartedAt: APP_STARTED_AT,
            runtimeInfo: getRuntimeInfo(),
            getGitTracking: () => runTracker.get(),
            prepareGitTracking: mode === "agent" ? () => runTracker.waitForVisits() : undefined,
            rootAuthorization: mode === "agent" ? executionRootAuthorization : undefined,
            extensionConfig: mode === "agent" ? extensionConfig : undefined,
            onFileRegistered: mode === "agent" ? reference => {
                if (activeFileRun !== fileRun || activeSender !== sender
                    || activeMode !== mode || finishingRun || shutdown.isClosing()
                    || sender.isDestroyed()) {
                    throw new Error("This execution can no longer register files.");
                }

                fileClipboard.register(fileRun, reference);
            } : undefined,
            onOutput: (value, metadata = {}) => {
                if (activeMode !== mode) return;

                if (mode === "agent" && metadata.event === "root-changed") {
                    // This is an internal execution event, not a manual
                    // root selection. Do not persist it or grant permission.
                    rootSession.applySwitch(metadata.root);

                    void runTracker.visit(metadata.root);
                }

                if (activeSender && !activeSender.isDestroyed()) {
                    activeSender.send("terminal:output", { ...metadata, text: String(value ?? ""), stream: metadata?.stream ?? "agent" });
                }
            },
            onExit: result => finish(mode, result)
        });

        if (result?.ok === false) {
            runTracker.cancel();

            if (activeMode === mode) {
                activeMode = null;
                activeInteraction?.finish();
                activeInteraction = null;
                fileClipboard.discard(activeFileRun);
                activeFileRun = null;
                activeSender = null;
                activeRunTracker = null;
            }

            return result;
        }

        runTracker.start();

        return { ok: true };
    } catch (error) {
        runTracker.cancel();

        if (activeMode === mode) {
            activeMode = null;
            activeInteraction?.finish();
            activeInteraction = null;
            fileClipboard.discard(activeFileRun);
            activeFileRun = null;
            activeSender = null;
            activeRunTracker = null;
        }

        return { ok: false, error: error.message };
    }
});

ipcMain.handle("terminal:execution-snapshot", event => {
    return readExecutionSnapshot({
        sender: event.sender,
        activeSender, activeMode, finishingRun,
        modules, activeInteraction
    });
});

ipcMain.handle("terminal:execution-skip", (event, request) => {
    return requestExecutionSkip({
        sender: event.sender,
        activeSender, activeMode, finishingRun,
        closing: shutdown.isClosing(),
        modules, request
    });
});

ipcMain.handle("terminal:interaction-operation", (event, request) => {
    if (!activeMode || !activeInteraction || finishingRun || shutdown.isClosing()) {
        return { ok: false, error: "No interactive process is available." };
    }

    if (event.sender !== activeSender) {
        return { ok: false, error: "This window does not own the active execution." };
    }

    return activeInteraction.operate(event.sender, request);
});

ipcMain.handle("terminal:stop", event => {
    if (!activeMode) return { ok: false, error: "No process is running." };

    if (event.sender !== activeSender) {
        return { ok: false, error: "This window does not own the active execution." };
    }

    if (finishingRun) return { ok: true };

    return modules[activeMode].stop();
});

app.on("before-quit", event => {
    if (shutdown.request(event)) {
        shellDiagnostics.dispose();
    }
});

app.whenReady().then(async () => {
    rootSession = createRootSession({
        rootConfig: createRootConfig(path.join(sharedUserDataDirectory, "root-settings.json")),
        authorization: rootAuthorization,
        startupRoot: process.env.COPYTERMINAL_START_ROOT
    });

    try {
        const { createDefaultProvisioner } = require("./extensions/default-provisioning");
        const provisioner = createDefaultProvisioner({
            sharedDataDirectory: sharedUserDataDirectory,
            config: extensionConfig
        });

        const report = await provisioner.provision();

        for (const entry of report.entries) {
            if (entry.status === "failed" || entry.status === "deferred") {
                console.warn(`Default extension ${entry.id}: ${entry.status}: ${entry.message}`);
            }
        }
    } catch (error) {
        // Provisioning is optional startup maintenance, not a prerequisite
        // for opening the application or using existing extensions.
        console.warn(`Default extension provisioning unavailable: ${error.message}`);
    }

    if (shutdown.isClosing()) return;

    // Profile recovery is independent of window creation and startup.
    void sweepAbandonedProfiles(instanceProfile.root).then(results => {
        for (const result of results) {
            if (result.status === "deferred") {
                console.warn(`Deferred instance profile cleanup (${result.name}): ${result.error}`);
            }
        }
    }).catch(error => {
        console.warn(`Unable to inspect abandoned instance profiles: ${error.message}`);
    });

    createWindow();

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
});
