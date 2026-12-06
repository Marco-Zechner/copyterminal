const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { createExtensionConfig } = require("../extensions/config");
const { fingerprintToolBundle } = require("../extensions/tool-fingerprint");
const { createToolTrustStore } = require("../extensions/tool-trust-store");
const { createToolTrustService } = require("../extensions/tool-trust");
const { createToolReviewService, MAX_REVIEW_PROMPT_BYTES } = require("../extensions/tool-review");
const { describeTextLines, MAX_REVIEW_LINE_BYTES } = require("../extensions/text-line-count");
const { definition } = require("./helpers/dynamic-tool-fixtures");

const ID = "example-tool";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-review-"));
    const root = fs.realpathSync.native(temporary);
    const tools = path.join(root, "tools");
    const directory = path.join(tools, ID);
    const data = path.join(root, "data");

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    fs.mkdirSync(directory, { recursive: true });

    function write(relativePath, bytes) {
        const location = path.join(directory, relativePath);

        fs.mkdirSync(path.dirname(location), { recursive: true });
        fs.writeFileSync(location, bytes);

        return location;
    }

    write("extension.json", JSON.stringify({
        version: 1, kind: "tools", id: ID, definition: definition()
    }));

    const implementation = write("index.cjs",
        'throw new Error("REVIEW_MUST_NOT_EXECUTE_OR_COPY_SOURCE");\n');

    write("help.md", "# Example\n\nDocumentation.\n");

    const config = createExtensionConfig(data);
    config.save({ tools });

    const store = createToolTrustStore(data);

    let confirmations = 0;

    const trust = createToolTrustService({
        config, store,
        async confirmApproval() {
            confirmations++;

            return true;
        }
    });

    const review = createToolReviewService({ trust });

    return {
        root, tools, directory, data, implementation, write,
        config, store, trust, review,
        confirmations: () => confirmations
    };
}

test("Physical text line counts preserve LF, CRLF, CR and unterminated final lines", () => {
    for (const [source, expected] of [
        ["", 0],
        ["one", 1],
        ["one\n", 1],
        ["\n", 1],
        ["\n\n", 2],
        ["one\r\ntwo\rthree\nfour", 4],
        ["one\r\ntwo\rthree\n", 3],
        ["\uFEFF", 0],
        ["\uFEFF世界\r\nsecond", 2],
        ["\tindented", 1]
    ]) {
        assert.deepEqual(describeTextLines(Buffer.from(source)), {
            lineCount: expected, lineCountStatus: "text"
        }, JSON.stringify(source));
    }
});

test("Line counts explicitly reject unsupported text and oversized files", () => {
    for (const bytes of [
        Buffer.from([255, 254]),
        Buffer.from([0, 65, 0, 66]),
        Buffer.from([27, 91, 48, 109]),
        Buffer.from([1, 2, 3])
    ]) {
        assert.deepEqual(describeTextLines(bytes), {
            lineCount: null, lineCountStatus: "not-text"
        });
    }

    assert.deepEqual(describeTextLines(Buffer.alloc(MAX_REVIEW_LINE_BYTES + 1, 120)), {
        lineCount: null, lineCountStatus: "file-limit"
    });

    assert.equal(describeTextLines(Buffer.alloc(MAX_REVIEW_LINE_BYTES, 120)).lineCount, 1);
    assert.throws(() => describeTextLines("not bytes"), /requires file bytes/i);
});

test("Optional Review line counts do not alter the canonical fingerprint or default inventory", async t => {
    const f = fixture(t);

    f.write("mixed.txt", "a\r\nb\rc\n");
    f.write("empty.txt", "");
    f.write("binary.bin", Buffer.from([0, 255, 16]));

    const ordinary = await fingerprintToolBundle(f.directory);

    const detailed = await fingerprintToolBundle(f.directory, {
        includeLineCounts: true
    });

    assert.equal(detailed.fingerprint, ordinary.fingerprint);
    assert.equal(detailed.totalBytes, ordinary.totalBytes);
    assert.equal(detailed.version, ordinary.version);

    assert.deepEqual(detailed.entries.map(({ lineCount, lineCountStatus, ...entry }) => entry),
        ordinary.entries);

    assert.ok(ordinary.entries.every(entry => !Object.hasOwn(entry, "lineCount")));

    const entries = new Map(detailed.entries.map(entry => [entry.path, entry]));

    assert.equal(entries.get("mixed.txt").lineCount, 3);
    assert.equal(entries.get("empty.txt").lineCount, 0);
    assert.equal(entries.get("binary.bin").lineCount, null);
    assert.equal(entries.get("binary.bin").lineCountStatus, "not-text");
    assert.ok(detailed.entries.every(Object.isFrozen));
});

test("Aggregate line-count limits preserve the complete fingerprint inventory", async t => {
    const f = fixture(t);

    const contents = Buffer.alloc(MAX_REVIEW_LINE_BYTES, 120);

    for (let index = 0; index < 17; index++) {
        f.write(`data/${String(index).padStart(2, "0")}.txt`, contents);
    }

    f.write("z-large.txt", Buffer.alloc(MAX_REVIEW_LINE_BYTES + 1, 120));

    const ordinary = await fingerprintToolBundle(f.directory);
    const detailed = await fingerprintToolBundle(f.directory, { includeLineCounts: true });

    assert.equal(detailed.fingerprint, ordinary.fingerprint);
    assert.equal(detailed.entries.length, ordinary.entries.length);

    assert.ok(detailed.entries.some(entry => entry.lineCountStatus === "aggregate-limit"));

    const large = detailed.entries.find(entry => entry.path === "z-large.txt");

    assert.equal(large.lineCountStatus, "file-limit");
    assert.equal(large.lineCount, null);

    assert.deepEqual(detailed.entries.map(({ lineCount, lineCountStatus, ...entry }) => entry),
        ordinary.entries);
});

test("Untrusted Review includes a complete tree, identity, security guidance and exact line counts", async t => {
    const f = fixture(t);

    f.write(".hidden", "hidden text");
    f.write("helpers/mixed.txt", "one\r\ntwo\nthree");
    f.write("helpers/empty.txt", "");
    f.write("helpers/binary.bin", Buffer.from([0, 255]));
    fs.mkdirSync(path.join(f.directory, "helpers", "empty-directory"));

    const result = await f.review.prepare(ID);
    const { prompt, observation } = result;

    assert.equal(result.mode, "security-audit");
    assert.equal(observation.status, "untrusted");

    assert.ok(prompt.includes(JSON.stringify(f.directory)));
    assert.ok(prompt.includes(JSON.stringify(f.tools)));
    assert.ok(prompt.includes(observation.approval.fingerprint));
    assert.match(prompt, /Perform a security audit/);
    assert.match(prompt, /Only the user can explicitly enable/);
    assert.match(prompt, /never bypass a denied root/);

    assert.match(prompt, /FILE "\.hidden" \(11 bytes; lines: 1;/);
    assert.match(prompt, /DIR "helpers"\//);
    assert.match(prompt, /  FILE "mixed\.txt" \(14 bytes; lines: 3;/);
    assert.match(prompt, /  FILE "empty\.txt" \(0 bytes; lines: 0;/);
    assert.match(prompt, /  FILE "binary\.bin" \(2 bytes; lines: unavailable/);
    assert.match(prompt, /  DIR "empty-directory"\//);

    for (const entry of observation.bundle.entries) {
        if (entry.type === "file") assert.ok(prompt.includes(entry.sha256));
    }

    assert.doesNotMatch(prompt, /REVIEW_MUST_NOT_EXECUTE_OR_COPY_SOURCE/);
    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations(), 0);

    assert.ok(Object.isFrozen(result));
    assert.ok(Buffer.byteLength(prompt) <= MAX_REVIEW_PROMPT_BYTES);
});

test("An unchanged trusted tool receives an improvement review without changing approval", async t => {
    const f = fixture(t);

    const enabled = await f.trust.enable(ID);
    const before = f.store.get(ID);

    const first = await f.review.prepare(ID);
    const second = await f.review.prepare(ID);

    assert.equal(first.mode, "improvement");
    assert.equal(second.mode, "improvement");

    assert.equal(first.prompt, second.prompt);
    assert.match(first.prompt, /ordinary code review focused on correctness/);
    assert.doesNotMatch(first.prompt, /Perform a security audit before recommending/);

    assert.deepEqual(f.store.get(ID), before);
    assert.deepEqual(first.observation.record, enabled.record);
    assert.equal(f.confirmations(), 1);
});

test("Review of a changed tool detects and persists invalidation before generating a security audit", async t => {
    const f = fixture(t);

    const original = await f.trust.enable(ID);
    const originalBytes = fs.readFileSync(f.implementation);

    fs.appendFileSync(f.implementation, "\n// Changed implementation.");

    const result = await f.review.prepare(ID);

    assert.equal(result.mode, "security-audit");
    assert.equal(result.observation.status, "changed");
    assert.notEqual(result.observation.approval.fingerprint, original.record.fingerprint);
    assert.equal(f.store.get(ID).fingerprint, null);
    assert.equal(f.store.get(ID).state, "changed");

    fs.writeFileSync(f.implementation, originalBytes);

    const restored = await f.review.prepare(ID);

    assert.equal(restored.mode, "security-audit");
    assert.equal(restored.observation.status, "changed");
    assert.equal(restored.observation.approval.fingerprint, original.record.fingerprint);
    assert.equal(f.confirmations(), 1);
});

test("Review of a manually disabled tool never restores its approval", async t => {
    const f = fixture(t);

    const enabled = await f.trust.enable(ID);

    const disabled = f.trust.disable(ID, {
        expectedRevision: enabled.record.revision
    });

    const result = await f.review.prepare(ID);

    assert.equal(result.mode, "security-audit");
    assert.equal(result.observation.status, "disabled");
    assert.deepEqual(f.store.get(ID), disabled);
    assert.equal(f.confirmations(), 1);
});

test("Review observations can bind explicit approval but cannot silently approve changed content", async t => {
    const f = fixture(t);

    const first = await f.review.prepare(ID);

    fs.appendFileSync(f.implementation, "\n// Modified after Review.");

    await assert.rejects(f.trust.enable(ID, {
        review: first.observation
    }), /reviewed tool version/i);

    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations(), 0);

    const second = await f.review.prepare(ID);

    const approved = await f.trust.enable(ID, {
        review: second.observation
    });

    assert.equal(approved.record.fingerprint, second.observation.approval.fingerprint);
    assert.equal(f.confirmations(), 1);
});

test("Unavailable tools and cancelled Review requests do not publish partial prompts or approvals", async t => {
    const f = fixture(t);

    const controller = new AbortController();
    controller.abort(new Error("Review cancelled."));

    await assert.rejects(f.review.prepare(ID, {
        signal: controller.signal
    }), /review cancelled/i);

    await assert.rejects(f.review.prepare("missing-tool"), /no unique, definition-ready/i);

    fs.unlinkSync(f.implementation);

    await assert.rejects(f.review.prepare(ID), /no unique, definition-ready/i);

    assert.equal(f.store.get(ID), null);
    assert.equal(f.confirmations(), 0);
});