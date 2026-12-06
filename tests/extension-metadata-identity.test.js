const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { discoverExtensionRoot } = require("../extensions/discovery");
const { validateExtensionCandidate } = require("../extensions/metadata");

async function fixture(t) {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "copyterminal-metadata-identity-"));

    t.after(() => fs.rm(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const root = path.join(await fs.realpath(temporary), "extensions");
    const directory = path.join(root, "example");
    const file = path.join(directory, "extension.json");

    await fs.mkdir(directory, { recursive: true });

    await fs.writeFile(file, JSON.stringify({
        version: 1, kind: "tools", id: "example", definition: {}
    }));

    await fs.writeFile(path.join(directory, "help.md"), "# Example");

    const discovery = await discoverExtensionRoot("tools", root);

    assert.equal(discovery.complete, true);
    assert.equal(discovery.candidates.length, 1);

    return { file, candidate: discovery.candidates[0] };
}

function assertChanged(result) {
    assert.equal(result.status, "invalid", JSON.stringify(result));
    assert.equal(result.manifest, null);
    assert.deepEqual(result.documents, []);
    assert.equal(result.diagnostics[0].code, "FILE_CHANGED", JSON.stringify(result));
}

test("Manifest changes between path inspection and opening are rejected", async t => {
    const f = await fixture(t);
    const originalOpen = fs.open.bind(fs);
    let modified = false;

    t.mock.method(fs, "open", async (location, ...args) => {
        if (location === f.file && !modified) {
            modified = true;
            await fs.appendFile(f.file, " ");
        }

        return originalOpen(location, ...args);
    });

    const result = await validateExtensionCandidate(f.candidate);

    assert.equal(modified, true);
    assertChanged(result);
});

test("Manifest changes while reading its open handle are rejected", async t => {
    const f = await fixture(t);
    const originalOpen = fs.open.bind(fs);
    let modified = false;

    t.mock.method(fs, "open", async (location, ...args) => {
        const handle = await originalOpen(location, ...args);

        if (location === f.file) {
            const originalRead = handle.read.bind(handle);

            t.mock.method(handle, "read", async (...readArgs) => {
                const result = await originalRead(...readArgs);

                if (result.bytesRead > 0 && !modified) {
                    modified = true;
                    await fs.appendFile(f.file, " ");
                }

                return result;
            });
        }

        return handle;
    });

    const result = await validateExtensionCandidate(f.candidate);

    assert.equal(modified, true);
    assertChanged(result);
});

test("Manifest changes immediately after closing its handle are rejected", async t => {
    const f = await fixture(t);
    const originalOpen = fs.open.bind(fs);
    let modified = false;

    t.mock.method(fs, "open", async (location, ...args) => {
        const handle = await originalOpen(location, ...args);

        if (location === f.file) {
            const originalClose = handle.close.bind(handle);

            t.mock.method(handle, "close", async () => {
                await originalClose();

                if (!modified) {
                    modified = true;
                    await fs.appendFile(f.file, " ");
                }
            });
        }

        return handle;
    });

    const result = await validateExtensionCandidate(f.candidate);

    assert.equal(modified, true);
    assertChanged(result);
});