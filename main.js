const { app, BrowserWindow, dialog, ipcMain, clipboard } = require("electron");
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

let terminalProcess = null;
let terminalSender = null;

function sendOutput(value) {
    if (terminalSender && !terminalSender.isDestroyed()) terminalSender.send("terminal:output", value);
}

function finishProcess(child, code, signal) {
    if (terminalProcess !== child) return;

    const sender = terminalSender;
    terminalProcess = null;
    terminalSender = null;

    if (sender && !sender.isDestroyed()) sender.send("terminal:exit", { code, signal });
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
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    win.loadFile(path.join(__dirname, "index.html"));
}

ipcMain.handle("select-root-folder", async () => {
    const result = await dialog.showOpenDialog({
        title: "Select root folder",
        properties: ["openDirectory", "createDirectory"]
    });

    return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("copy-text", (_event, value) => {
    clipboard.writeText(typeof value === "string" ? value : "");
    return { ok: true };
});

ipcMain.handle("read-text", () => clipboard.readText());

ipcMain.handle("terminal:start", (event, request) => {
    if (terminalProcess) return { ok: false, error: "A process is already running." };

    const script = request?.script;
    const cwd = request?.cwd;

    if (typeof script !== "string" || !script.trim()) return { ok: false, error: "Input is empty." };
    if (typeof cwd !== "string" || !cwd.trim()) return { ok: false, error: "Select a root folder first." };

    try {
        if (!fs.statSync(cwd).isDirectory()) return { ok: false, error: "Root folder is not a directory." };
    } catch {
        return { ok: false, error: "Root folder does not exist." };
    }

    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"], {
        cwd,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
    });

    terminalProcess = child;
    terminalSender = event.sender;

    child.stdout.on("data", chunk => sendOutput(chunk.toString("utf8")));
    child.stderr.on("data", chunk => sendOutput(chunk.toString("utf8")));

    child.on("error", error => sendOutput(`\r\n[Process error] ${error.message}\r\n`));
    child.on("close", (code, signal) => finishProcess(child, code, signal));

    child.stdin.on("error", error => {
        if (error.code !== "EPIPE") sendOutput(`\r\n[Input error] ${error.message}\r\n`);
    });

    child.stdin.end(script);

    return { ok: true };
});

ipcMain.handle("terminal:stop", () => {
    if (!terminalProcess) return { ok: false, error: "No process is running." };

    const child = terminalProcess;

    if (child.pid) {
        execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, error => {
            if (error && terminalProcess === child) child.kill();
        });
    } else {
        child.kill();
    }

    return { ok: true };
});

app.on("before-quit", () => {
    if (terminalProcess?.pid) {
        execFile("taskkill.exe", ["/PID", String(terminalProcess.pid), "/T", "/F"], { windowsHide: true }, () => {});
    } else {
        terminalProcess?.kill();
    }
});

app.whenReady().then(() => {
    createWindow();

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
});
