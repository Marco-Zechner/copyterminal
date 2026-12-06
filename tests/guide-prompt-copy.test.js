const test = require("node:test");
const assert = require("node:assert/strict");

const { buildGuidePrompt, copyGuidePrompt } = require("../guide-prompt");

const metadata = Object.freeze({
    version: "9.8.7",
    runtime: Object.freeze({
        ok: true, platform: "linux", name: "bash", version: "5.3.9"
    })
});

test("Guide Prompt copies the entire generated guide exactly once", async () => {
    const copied = [];

    const result = await copyGuidePrompt({
        ...metadata,
        async copyText(text) {
            copied.push(text);
            return { ok: true };
        }
    });

    assert.deepEqual(result, { ok: true });
    assert.deepEqual(copied, [buildGuidePrompt(metadata)]);
    assert.ok(copied[0].length > 8000);
});

test("Guide Prompt waits for the clipboard operation before returning success", async () => {
    let finishCopy;
    let settled = false;

    const pending = copyGuidePrompt({
        ...metadata,
        copyText() {
            return new Promise(resolve => {
                finishCopy = resolve;
            });
        }
    }).then(result => {
        settled = true;
        return result;
    });

    await Promise.resolve();

    assert.equal(typeof finishCopy, "function");
    assert.equal(settled, false);

    finishCopy({ ok: true });

    assert.deepEqual(await pending, { ok: true });
    assert.equal(settled, true);
});

test("Guide Prompt preserves clipboard failures without claiming success", async () => {
    for (const copyText of [
        async () => { throw new Error("Clipboard operation is already in progress."); },
        async () => ({ ok: false, error: "Clipboard operation is already in progress." })
    ]) {
        const result = await copyGuidePrompt({ ...metadata, copyText });

        assert.deepEqual(result, {
            ok: false,
            error: "Clipboard operation is already in progress."
        });
    }
});

test("Guide Prompt requires an explicit successful clipboard result", async () => {
    for (const response of [undefined, null, false, {}, { ok: "true" }]) {
        const result = await copyGuidePrompt({
            ...metadata, copyText: async () => response
        });

        assert.equal(result.ok, false);
        assert.match(result.error, /did not report success/);
    }
});

test("Invalid guide metadata never reaches the clipboard service", async () => {
    let calls = 0;

    const result = await copyGuidePrompt({
        ...metadata,
        version: "",
        copyText() {
            calls++;
            return { ok: true };
        }
    });

    assert.equal(result.ok, false);
    assert.match(result.error, /application version/);
    assert.equal(calls, 0);

    const missingService = await copyGuidePrompt(metadata);

    assert.equal(missingService.ok, false);
    assert.match(missingService.error, /clipboard service/);
});