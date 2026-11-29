const { app, BrowserWindow, dialog, ipcMain, clipboard } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

// Persistent preferences are shared; Chromium runtime state is not.
const sharedUserDataDirectory = app.getPath("userData");
const instanceProfileDirectory = fs.mkdtempSync(path.join(app.getPath("temp"), "copyterminal-instance-"));

app.setPath("userData", instanceProfileDirectory);
app.setPath("sessionData", instanceProfileDirectory);

app.once("quit", () => {
    try {
        fs.rmSync(instanceProfileDirectory, { recursive: true, force: true });
    } catch (error) {
        console.warn(`Unable to remove instance profile: ${error.message}`);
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

configureTrackingStore(path.join(sharedUserDataDirectory, "git-tracking"));
const APP_STARTED_AT = new Date().toLocaleString();

const globalIgnoreConfig = createGlobalIgnoreConfig();
const menuSettingsConfig = require("./settings-config").createSettingsConfig();

let rootConfig = null;

const modules = {
    shell: require("./shell"),
    agent: require("./agent")
};

let activeMode = null;
let activeSender = null;
let activeRunTracker = null;

function finish(mode, result) {
    if (activeMode !== mode) return;

    const sender = activeSender;
    const runTracker = activeRunTracker;

    activeMode = null;
    activeSender = null;
    activeRunTracker = null;

    void (async () => {
        let gitTracking = null;

        try {
            gitTracking = await runTracker?.get();
        } catch (error) {
            gitTracking = { summary: `Git tracking unavailable: ${error.message ?? String(error)}` };
        }

        if (sender && !sender.isDestroyed()) {
            sender.send("terminal:exit", { ...result, gitTracking });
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
        if (!rootConfig) throw new Error("Root settings are not initialized.");

        return {
            ok: true,
            ...rootConfig.load(process.env.COPYTERMINAL_START_ROOT)
        };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("root:save", (_event, value) => {
    try {
        if (!rootConfig) throw new Error("Root settings are not initialized.");

        return { ok: true, path: rootConfig.save(value) };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle("copy-text", (_event, value) => {
    clipboard.writeText(typeof value === "string" ? value : "");
    return { ok: true };
});

ipcMain.handle("read-text", () => clipboard.readText());
ipcMain.handle("app:info", () => ({ version: app.getVersion(), startedAt: APP_STARTED_AT }));
ipcMain.handle("agent:parse", (_event, input) => modules.agent.parse(input));

const { diagnoseAgent } = require("./agent/diagnostics");
const { createShellDiagnosticService } = require("./shell/diagnostics");

const shellDiagnostics = createShellDiagnosticService();

ipcMain.handle("diagnostics:shell", (_event, source) => shellDiagnostics.diagnose(source));

app.on("before-quit", () => shellDiagnostics.dispose());

ipcMain.handle("diagnostics:agent", (_event, source) => {
    try {
        return diagnoseAgent(source);
    } catch (error) {
        return { ok: false, error: error.message ?? String(error) };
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

ipcMain.handle("terminal:start", (event, request) => {
    if (activeMode) return { ok: false, error: "A process is already running." };

    const mode = request?.mode;

    if (!Object.prototype.hasOwnProperty.call(modules, mode)) {
        return { ok: false, error: "Unknown execution mode." };
    }

    if (mode === "agent") {
        if (typeof request.input !== "string") return { ok: false, error: "Invalid Agent source." };
    } else {
        if (typeof request.input !== "string" || !request.input.trim()) {
            return { ok: false, error: "Input is empty." };
        }
    }

    let readOnly = false;

    if (mode === "agent") {
        try {
            const parsed = modules.agent.parse(request.input);
            readOnly = parsed.ok && isReadOnlyAgentRun(parsed.modules);
        } catch {
            readOnly = false;
        }
    }

    const runTracker = createRunTracker(request.cwd, { mode, readOnly });

    activeMode = mode;
    activeSender = event.sender;
    activeRunTracker = runTracker;

    try {
        const result = modules[mode].run({
            input: request.input,
            cwd: request.cwd,
            appVersion: app.getVersion(),
            appStartedAt: APP_STARTED_AT,
            getGitTracking: () => runTracker.get(),
            onOutput: (value, metadata = {}) => {
                if (activeMode === mode && activeSender && !activeSender.isDestroyed()) {
                    activeSender.send("terminal:output", { ...metadata, text: String(value ?? ""), stream: metadata?.stream ?? "agent" });
                }
            },
            onExit: result => finish(mode, result)
        });

        if (result?.ok === false) {
            runTracker.cancel();

            if (activeMode === mode) {
                activeMode = null;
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
            activeSender = null;
            activeRunTracker = null;
        }

        return { ok: false, error: error.message };
    }
});

ipcMain.handle("terminal:stop", () => {
    if (!activeMode) return { ok: false, error: "No process is running." };

    return modules[activeMode].stop();
});

app.on("before-quit", () => {
    if (activeMode) modules[activeMode].stop();
});

app.whenReady().then(() => {
    rootConfig = createRootConfig(path.join(sharedUserDataDirectory, "root-settings.json"));

    createWindow();

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
});
