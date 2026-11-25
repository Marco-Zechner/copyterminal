const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const electron = require("electron");

test("shared editor passes actual Electron browser integration checks", { timeout: 60000 }, () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-editor-test-"));

    try {
        const env = {
            ...process.env,
            COPYTERMINAL_EDITOR_TEST_PROFILE: profile
        };

        delete env.ELECTRON_RUN_AS_NODE;

        const result = spawnSync(electron, [
            path.join(__dirname, "helpers", "line-editor-browser.js")
        ], {
            env,
            encoding: "utf8",
            windowsHide: true,
            timeout: 45000,
            maxBuffer: 1024 * 1024
        });

        const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;

        if (result.error) {
            assert.fail(`${result.error.message}\n${output}`);
        }

        assert.equal(result.status, 0, output);
        assert.match(output, /EDITOR_BROWSER_TESTS_PASSED=10\b/, output);

        for (const line of output.split(/\r?\n/)) {
            if (line.startsWith("PASS:")) test.diagnostic?.(line);
        }

        console.log(output.trim());
    } finally {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
});