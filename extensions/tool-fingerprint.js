const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

const { MAX_READ_BYTES, verifyDirectory, readVerifiedFile } = require("./file-reader");
const { MAX_REVIEW_LINE_BYTES, MAX_REVIEW_LINE_TOTAL_BYTES, describeTextLines } = require("./text-line-count");

const FINGERPRINT_VERSION = 1;

const FINGERPRINT_LIMITS = Object.freeze({
    maxEntries: 10000,
    maxDepth: 32,
    maxFileBytes: MAX_READ_BYTES,
    maxTotalBytes: 128 * 1024 * 1024
});

function resolveLimits(overrides = {}) {
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)
        || ![Object.prototype, null].includes(Object.getPrototypeOf(overrides))) {
        throw new Error("Fingerprint limits must be an object.");
    }

    const limits = { ...FINGERPRINT_LIMITS };

    for (const [name, value] of Object.entries(overrides)) {
        if (!Object.hasOwn(FINGERPRINT_LIMITS, name)
            || !Number.isSafeInteger(value) || value < 0
            || value > FINGERPRINT_LIMITS[name]) {
            throw new Error(`Invalid fingerprint limit: ${name}.`);
        }

        limits[name] = value;
    }

    return Object.freeze(limits);
}

function assertPortableName(name) {
    // The verified reader accepts single portable filenames. Reject
    // names that cannot be represented safely by that same contract.
    // U+FFFD is also rejected because it can represent undecodable
    // filesystem bytes rather than an actual Unicode filename.
    if (!name || name === "." || name === ".."
        || /[/\\:\0\uFFFD]/.test(name) || /[. ]$/.test(name)) {
        throw new Error(`Unsupported bundle filename: ${JSON.stringify(name)}.`);
    }
}

function sameState(first, second) {
    return first.dev === second.dev && first.ino === second.ino
        && first.mode === second.mode && first.nlink === second.nlink
        && first.size === second.size
        && first.mtimeNs === second.mtimeNs
        && first.ctimeNs === second.ctimeNs
        && first.birthtimeNs === second.birthtimeNs;
}

function changed(relativePath) {
    return new Error(`Tool bundle changed during fingerprinting: ${relativePath || "(bundle root)"}.`);
}

function comparePaths(a, b) {
    return a.relativePath < b.relativePath ? -1
        : a.relativePath > b.relativePath ? 1 : 0;
}

async function assertUnchanged(location, initial, relativePath) {
    let current;

    try {
        current = await fs.lstat(location, { bigint: true });
    } catch (error) {
        if (error.code === "ENOENT") throw changed(relativePath);

        throw error;
    }

    if (!sameState(initial, current) || current.isSymbolicLink()) {
        throw changed(relativePath);
    }
}

async function inventory(root, limits, check) {
    const records = [];
    let totalBytes = 0;

    check();

    await verifyDirectory(root);

    const rootInfo = await fs.lstat(root, { bigint: true });

    async function visitDirectory(directory, relativeDirectory, depth, initial) {
        check();

        if (depth > limits.maxDepth) {
            throw new Error(`Bundle exceeds its directory depth limit: ${relativeDirectory}.`);
        }

        await verifyDirectory(directory);
        await assertUnchanged(directory, initial, relativeDirectory);

        // Directory iteration avoids materializing an arbitrarily large
        // directory listing before applying the entry limit.
        const handle = await fs.opendir(directory, {
            encoding: "utf8", bufferSize: 32
        });

        for await (const entry of handle) {
            check();

            assertPortableName(entry.name);

            if (records.length >= limits.maxEntries) {
                throw new Error("Bundle exceeds its entry limit.");
            }

            const relativePath = relativeDirectory
                ? `${relativeDirectory}/${entry.name}` : entry.name;

            const location = path.join(directory, entry.name);
            const info = await fs.lstat(location, { bigint: true });

            if (info.isSymbolicLink()) {
                throw new Error(`Symbolic links are not supported in tool bundles: ${relativePath}.`);
            }

            if (info.isDirectory()) {
                records.push({
                    relativePath, location, type: "directory", info
                });

                await visitDirectory(location, relativePath, depth + 1, info);
                continue;
            }

            if (!info.isFile()) {
                throw new Error(`Unsupported filesystem object in tool bundle: ${relativePath}.`);
            }

            if (info.size > BigInt(limits.maxFileBytes)) {
                throw new Error(`Bundle file exceeds its byte limit: ${relativePath}.`);
            }

            const size = Number(info.size);

            totalBytes += size;

            if (totalBytes > limits.maxTotalBytes) {
                throw new Error("Bundle exceeds its total content byte limit.");
            }

            records.push({
                relativePath, location, type: "file", info, size
            });
        }

        check();

        await assertUnchanged(directory, initial, relativeDirectory);
        await verifyDirectory(directory);
    }

    await visitDirectory(root, "", 0, rootInfo);

    records.sort(comparePaths);

    for (let index = 1; index < records.length; index++) {
        if (records[index - 1].relativePath === records[index].relativePath) {
            throw new Error(`Duplicate bundle path: ${records[index].relativePath}.`);
        }
    }

    return { records, totalBytes, rootInfo };
}

function assertSameInventory(before, after) {
    if (!sameState(before.rootInfo, after.rootInfo)
        || before.records.length !== after.records.length
        || before.totalBytes !== after.totalBytes) {
        throw changed("");
    }

    for (let index = 0; index < before.records.length; index++) {
        const first = before.records[index];
        const second = after.records[index];

        if (first.relativePath !== second.relativePath
            || first.type !== second.type
            || !sameState(first.info, second.info)) {
            throw changed(first.relativePath);
        }
    }
}

// This is an integrity observation, not an atomic filesystem snapshot.
// Callers must bind approval to the canonical location as well as the
// fingerprint and verify current contents before execution.
//
// This function never imports or executes extension implementation code.
async function fingerprintToolBundle(directory, { limits: overrides, checkpoint, signal, includeLineCounts = false } = {}) {
    if (typeof directory !== "string" || directory.includes("\0")
        || !path.isAbsolute(directory)) {
        throw new Error("Fingerprinting requires an absolute tool directory.");
    }

    if (checkpoint !== undefined && typeof checkpoint !== "function") {
        throw new Error("Fingerprint checkpoint must be a function.");
    }

    const limits = resolveLimits(overrides);

    function check() {
        signal?.throwIfAborted();
        checkpoint?.();
        signal?.throwIfAborted();
    }

    check();

    const requested = path.resolve(directory);

    await verifyDirectory(requested);

    const root = await fs.realpath(requested);

    if (path.relative(requested, root) !== "") {
        throw new Error("Tool bundle directory resolves through an unexpected alias.");
    }

    const before = await inventory(root, limits, check);
    const entries = [];
    let remainingLineBytes = MAX_REVIEW_LINE_TOTAL_BYTES;

    function reviewLineInfo(bytes) {
        if (bytes.length > MAX_REVIEW_LINE_BYTES) return { lineCount: null, lineCountStatus: "file-limit" };
        if (bytes.length > remainingLineBytes) return { lineCount: null, lineCountStatus: "aggregate-limit" };
        remainingLineBytes -= bytes.length;
        return describeTextLines(bytes);
    }
    const hash = createHash("sha256");

    // Versioned and unambiguous canonical encoding. JSON escapes path
    // control characters; each entry is framed by a physical LF.
    hash.update(`copyterminal-tool-bundle-v${FINGERPRINT_VERSION}\n`, "utf8");

    for (const record of before.records) {
        check();

        await assertUnchanged(record.location, record.info, record.relativePath);

        if (record.type === "directory") {
            entries.push(Object.freeze({
                path: record.relativePath, type: "directory"
            }));

            hash.update(JSON.stringify([record.relativePath, "directory"]) + "\n", "utf8");
            continue;
        }

        const bytes = await readVerifiedFile(
            path.dirname(record.location),
            path.basename(record.location),
            Math.min(limits.maxFileBytes, record.size),
            { allowEmpty: true }
        );

        check();

        if (bytes.length !== record.size) throw changed(record.relativePath);

        await assertUnchanged(record.location, record.info, record.relativePath);

        const sha256 = createHash("sha256").update(bytes).digest("hex");

        // Windows does not expose meaningful POSIX executable bits.
        // On Linux, changing executable permissions changes approval
        // identity even if the file content remains unchanged.
        const executableMode = process.platform === "win32"
            ? 0 : Number(record.info.mode & 0o111n);

        entries.push(Object.freeze({
            path: record.relativePath,
            type: "file",
            size: bytes.length,
            sha256,
            executableMode,
            ...(includeLineCounts === true ? reviewLineInfo(bytes) : {})
        }));

        hash.update(JSON.stringify([
            record.relativePath, "file", bytes.length, sha256, executableMode
        ]) + "\n", "utf8");
    }

    // Detect ordinary additions, removals, renames, replacements and
    // metadata changes that occurred anywhere during the first pass.
    const after = await inventory(root, limits, check);

    assertSameInventory(before, after);

    check();

    return Object.freeze({
        version: FINGERPRINT_VERSION,
        directory: root,
        fingerprint: hash.digest("hex"),
        totalBytes: before.totalBytes,
        entries: Object.freeze(entries)
    });
}

module.exports = {
    FINGERPRINT_VERSION,
    FINGERPRINT_LIMITS,
    fingerprintToolBundle
};