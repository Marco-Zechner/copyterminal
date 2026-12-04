const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("Native Linux execution and validation workers operate inside Electron", {
    skip: process.platform !== "linux",
    timeout: 60000
}, () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-linux-electron-backend-"));

    try {
        const electron = require("electron");
        const env = {
            ...process.env,
            COPYTERMINAL_ELECTRON_BACKEND_TEST_PROFILE: profile
        };

        delete env.ELECTRON_RUN_AS_NODE;

        const result = spawnSync(electron, [
            path.join(__dirname, "helpers", "linux-electron-backend.js")
        ], {
            env, encoding: "utf8",
            timeout: 45000,
            maxBuffer: 1024 * 1024
        });

        const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;

        console.log(output);

        assert.ifError(result.error);
        assert.equal(result.signal, null, output);
        assert.equal(result.status, 0, output);
        assert.match(output, /LINUX_ELECTRON_BACKEND_TESTS_PASSED=6/);
    } finally {
        fs.rmSync(profile, { recursive: true, force: true });
    }
});