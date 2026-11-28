#!/usr/bin/env node

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const electronPath = require("electron");
const appPath = path.resolve(__dirname);
const root = process.cwd();

const logDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-launch-"));
const logPath = path.join(logDirectory, "electron.log");

const env = { ...process.env, COPYTERMINAL_START_ROOT: root, ELECTRON_ENABLE_LOGGING: "1" };
delete env.ELECTRON_RUN_AS_NODE;

function launch() {
    let descriptor;
    let child;

    try {
        descriptor = fs.openSync(logPath, "a");

        child = spawn(electronPath, [appPath], {
            cwd: root, env, detached: true,
            stdio: ["ignore", descriptor, descriptor], windowsHide: false
        });
    } catch (error) {
        process.stderr.write(`Failed to start CopyTerminal: ${error.message}\n`);
        process.exitCode = 1;
        return;
    } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
    }

    child.once("error", error => {
        process.stderr.write(`Failed to start CopyTerminal: ${error.message}\nLog: ${logPath}\n`);
        process.exitCode = 1;
    });

    child.once("spawn", () => {
        process.stdout.write(`CopyTerminal process launched (PID ${child.pid})\nRoot: ${root}\nLog: ${logPath}\n`);
        child.unref();
    });
}

launch();