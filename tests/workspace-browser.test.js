const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const electron = require("electron");

test("actual workspace preserves source across highlighting and execution preparation", { timeout: 180000 }, () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-workspace-test-"));

    try {
        const env = {
            ...process.env,
            COPYTERMINAL_EDITOR_TEST_PROFILE: profile
        };

        delete env.ELECTRON_RUN_AS_NODE;

        const result = spawnSync(electron, [
            path.join(__dirname, "helpers", "workspace-browser.js")
        ], {
            env,
            encoding: "utf8",
            windowsHide: true,
            timeout: 165000,
            maxBuffer: 1024 * 1024
        });

        const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;

        if (result.error) assert.fail(`${result.error.message}\n${output}`);

        assert.equal(result.status, 0, output);
        assert.match(output, /WORKSPACE_BROWSER_TESTS_PASSED=122\b/, output);
        assert.match(output, /PASS: Default extension restoration uses actual IPC, installs missing Skills and preserves existing bundles/, output);
        assert.match(output, /PASS: Agent late Stop preserves authoritative settlement and historical advisory context/, output);

        console.log(output.trim());
    } finally {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
});