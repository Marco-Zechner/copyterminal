const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const { acquireConfigLock } = require("../config-lock");
const { createSettingsConfig } = require("../settings-config");
const { createGlobalIgnoreConfig } = require("../agent/tools/global-ignore-config");
const { defaults } = require("../ui/menu-settings");

const execute = promisify(execFile);
const project = path.resolve(__dirname, "..");

const workerSource = `
    const { acquireConfigLock } = require("./config-lock");
    const { createSettingsConfig } = require("./settings-config");
    const { createGlobalIgnoreConfig } = require("./agent/tools/global-ignore-config");

    const [action, file, serialized] = process.argv.slice(1);
    const value = JSON.parse(serialized);

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    async function run() {
        if (action === "abandon-lock") {
            acquireConfigLock(file);

            // Simulate process termination without releasing the lock.
            process.stdout.write(JSON.stringify({
                ok: true, pid: process.pid
            }) + "\\n");

            return;
        }

        for (let attempt = 0; attempt < 100; attempt++) {
            try {
                let result;

                if (action === "save-menu") {
                    result = createSettingsConfig(file).save(value.patch);
                } else if (action === "save-ignore") {
                    result = createGlobalIgnoreConfig(file)
                        .save(value.text, value.revision);
                } else {
                    throw new Error("Unknown worker action.");
                }

                process.stdout.write(JSON.stringify({
                    ok: true, result, pid: process.pid
                }) + "\\n");

                return;
            } catch (error) {
                if (error.code === "CONFIG_LOCK_BUSY"
                    && value.retry !== false && attempt < 99) {
                    await sleep(50);
                    continue;
                }

                process.stdout.write(JSON.stringify({
                    ok: false, code: error.code ?? null,
                    error: error.message, pid: process.pid
                }) + "\\n");

                return;
            }
        }
    }

    run().catch(error => {
        process.stderr.write(error.stack + "\\n");
        process.exitCode = 1;
    });
`;

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-config-instances-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    return {
        directory,
        menuFile: path.join(directory, "menu-settings.json"),
        ignoreFile: path.join(directory, "global-ignore.txt")
    };
}

async function worker(action, file, value = {}) {
    const { stdout } = await execute(process.execPath, [
        "-e", workerSource, action, file, JSON.stringify(value)
    ], {
        cwd: project, windowsHide: true,
        timeout: 15000, maxBuffer: 1024 * 1024
    });

    return JSON.parse(stdout.trim());
}

function assertReleased(file) {
    const lockPath = file + ".lock";

    if (fs.existsSync(lockPath)) {
        // An empty directory is harmless under the current lock
        // protocol. A retained owner marker is not.
        assert.deepEqual(fs.readdirSync(lockPath), []);
    }
}

test("Menu settings recover an abandoned lock from another process", {
    timeout: 20000
}, async t => {
    const { menuFile } = fixture(t);
    const service = createSettingsConfig(menuFile);

    service.save({ focusDimming: 40 });

    const abandoned = await worker("abandon-lock", menuFile);

    assert.equal(abandoned.ok, true);
    assert.notEqual(abandoned.pid, process.pid);
    assert.ok(fs.existsSync(menuFile + ".lock"));

    const saved = service.save({ focusGrayscale: 70 });

    assert.equal(saved.focusDimming, 40);
    assert.equal(saved.focusGrayscale, 70);
    assert.deepEqual(service.load(), saved);

    assertReleased(menuFile);
});

test("Global ignore settings recover an abandoned lock without losing revision protection", {
    timeout: 20000
}, async t => {
    const { ignoreFile } = fixture(t);
    const service = createGlobalIgnoreConfig(ignoreFile);

    const initial = service.load();
    const before = service.save("build/\n", initial.revision);

    const abandoned = await worker("abandon-lock", ignoreFile);

    assert.equal(abandoned.ok, true);

    const saved = service.save("build/\ncache/\n", before.revision);

    assert.equal(saved.text, "build/\ncache/\n");

    assert.throws(() => service.save("incorrect overwrite\n", before.revision),
        /changed externally/);

    assert.deepEqual(service.load(), saved);

    assertReleased(ignoreFile);
});

test("An independent settings process cannot steal a live owner's lock", {
    timeout: 20000
}, async t => {
    const { menuFile } = fixture(t);
    const service = createSettingsConfig(menuFile);

    service.save({ focusDimming: 35 });

    const release = acquireConfigLock(menuFile);

    try {
        const before = fs.readFileSync(menuFile, "utf8");

        const blocked = await worker("save-menu", menuFile, {
            patch: { focusGrayscale: 60 },
            retry: false
        });

        assert.equal(blocked.ok, false);
        assert.equal(blocked.code, "CONFIG_LOCK_BUSY");
        assert.equal(fs.readFileSync(menuFile, "utf8"), before);

        const owners = fs.readdirSync(menuFile + ".lock");

        assert.equal(owners.length, 1);
        assert.ok(owners[0].startsWith("owner-" + process.pid + "-"));
    } finally {
        release();
    }

    const saved = await worker("save-menu", menuFile, {
        patch: { focusGrayscale: 60 }
    });

    assert.equal(saved.ok, true);
    assert.equal(service.load().focusDimming, 35);
    assert.equal(service.load().focusGrayscale, 60);

    assertReleased(menuFile);
});

test("Concurrent independent settings patches preserve all unrelated values", {
    timeout: 30000
}, async t => {
    const { menuFile } = fixture(t);
    const service = createSettingsConfig(menuFile);

    service.save({ replaceDiffWhitespace: "hidden" });

    const patches = [
        { focusDimming: 43 },
        { focusGrayscale: 67 },
        { replaceSameSyntax: 125 },
        { replaceDiffContrast: 82 }
    ];

    const results = await Promise.all(patches.map(patch =>
        worker("save-menu", menuFile, { patch })
    ));

    for (const result of results) {
        assert.equal(result.ok, true, result.error);
        assert.notEqual(result.pid, process.pid);
    }

    assert.equal(new Set(results.map(result => result.pid)).size, patches.length);

    const expected = Object.assign({}, defaults, {
        replaceDiffWhitespace: "hidden"
    }, ...patches);

    assert.deepEqual(service.load(), expected);
    assert.deepEqual(JSON.parse(fs.readFileSync(menuFile, "utf8")), expected);

    assertReleased(menuFile);
});

test("Concurrent global ignore edits reject conflicting stale revisions", {
    timeout: 30000
}, async t => {
    const { ignoreFile } = fixture(t);
    const service = createGlobalIgnoreConfig(ignoreFile);

    const initial = service.load();
    const revision = initial.revision;

    const results = await Promise.all([
        worker("save-ignore", ignoreFile, {
            text: "build/\n", revision
        }),
        worker("save-ignore", ignoreFile, {
            text: "cache/\n", revision
        })
    ]);

    const successful = results.filter(result => result.ok);
    const rejected = results.filter(result => !result.ok);

    assert.equal(successful.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].error, /changed externally/);

    assert.deepEqual(service.load(), successful[0].result);

    assertReleased(ignoreFile);
});