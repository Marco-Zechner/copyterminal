const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const { resolveDirectory } = require("./root-config");
const { withConfigLock } = require("./config-lock");

const MAX_ROOTS = 256;
const MAX_CONFIG_BYTES = 64 * 1024;

function isAbsoluteDirectoryPath(value) {
    if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
        return false;
    }

    const candidate = value.trim();

    if (process.platform !== "win32") {
        return path.isAbsolute(candidate);
    }

    // Reject drive-relative paths, current-drive-relative paths
    // and Windows device namespaces.
    if (/^[\\/]{2}[?.][\\/]/.test(candidate)) return false;

    return /^[a-z]:[\\/]/i.test(candidate)
        || /^[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(candidate);
}

function resolveAbsoluteDirectory(value) {
    if (!isAbsoluteDirectoryPath(value)) {
        throw new Error("An absolute directory path is required.");
    }

    return resolveDirectory(value);
}

function canonicalKey(value) {
    return path.resolve(value);
}

function sameDirectory(first, second) {
    const a = canonicalKey(first);
    const b = canonicalKey(second);

    if (a === b) return true;

    if (process.platform !== "win32" || a.toLowerCase() !== b.toLowerCase()) {
        return false;
    }

    // Windows normally compares paths without considering case.
    // Confirm filesystem identity when canonical spellings differ,
    // because Windows can also host case-sensitive directories.
    try {
        const firstStat = fs.statSync(a, { bigint: true });
        const secondStat = fs.statSync(b, { bigint: true });

        return firstStat.ino !== 0n
            && firstStat.dev === secondStat.dev
            && firstStat.ino === secondStat.ino;
    } catch {
        return false;
    }
}

function containsDirectory(root, candidate) {
    // Both arguments must already be canonical existing directories.
    // Walk directory ancestors rather than comparing string prefixes.
    let current = canonicalKey(candidate);

    while (true) {
        if (sameDirectory(root, current)) return true;

        const parent = path.dirname(current);

        if (parent === current) return false;

        current = parent;
    }
}

function verifyRoot(actual, expected) {
    try {
        const actualRoot = resolveAbsoluteDirectory(actual);
        const expectedRoot = resolveAbsoluteDirectory(expected);

        if (!sameDirectory(actualRoot, expectedRoot)) {
            throw new Error("The canonical directory identities do not match.");
        }

        return actualRoot;
    } catch (error) {
        throw new Error(
            `Root verification failed. Expected: ${String(expected)}. ` +
            `Actual: ${String(actual)}. ${error.message}`,
            { cause: error }
        );
    }
}

function createAllowedRootsConfig(file) {
    file = path.resolve(file);

    function readExisting() {
        let stat;

        try {
            stat = fs.lstatSync(file);
        } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
        }

        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error("Allowed roots configuration must be a regular file.");
        }

        if (stat.size > MAX_CONFIG_BYTES) {
            throw new Error("Allowed roots configuration is too large.");
        }

        return fs.readFileSync(file, "utf8");
    }

    function decode(text) {
        if (text === null) return [];

        try {
            const data = JSON.parse(text);

            if (data?.version !== 1 || !Array.isArray(data.roots)
                || data.roots.length > MAX_ROOTS) {
                throw new Error("Unsupported or malformed allowed roots configuration.");
            }

            const roots = [];
            const keys = new Set();

            for (const root of data.roots) {
                if (!isAbsoluteDirectoryPath(root)) {
                    throw new Error("Stored allowed roots must be absolute directory paths.");
                }

                const key = canonicalKey(root);

                if (keys.has(key)) {
                    throw new Error("Duplicate allowed root.");
                }

                keys.add(key);
                roots.push(root);
            }

            return roots;
        } catch (error) {
            throw new Error(`Invalid allowed roots configuration: ${error.message}`, {
                cause: error
            });
        }
    }

    function load() {
        return decode(readExisting());
    }

    function update(transform) {
        fs.mkdirSync(path.dirname(file), { recursive: true });

        return withConfigLock(file, () => {
            const original = readExisting();
            const before = decode(original);
            const roots = transform(before.slice());

            if (roots.length > MAX_ROOTS) {
                throw new Error(`At most ${MAX_ROOTS} permanent roots may be configured.`);
            }

            if (JSON.stringify(before) === JSON.stringify(roots)) {
                return roots.slice();
            }

            const text = JSON.stringify({ version: 1, roots }, null, 2) + "\n";

            if (Buffer.byteLength(text, "utf8") > MAX_CONFIG_BYTES) {
                throw new Error("Allowed roots configuration is too large.");
            }

            const temporary = path.join(path.dirname(file),
                `.${path.basename(file)}.${randomUUID()}.tmp`);

            try {
                fs.writeFileSync(temporary, text, { encoding: "utf8", flag: "wx" });

                if (readExisting() !== original) {
                    throw new Error("Allowed roots changed externally. Retry the operation.");
                }

                fs.renameSync(temporary, file);
            } finally {
                fs.rmSync(temporary, { force: true });
            }

            return roots.slice();
        });
    }

    function add(value) {
        return update(roots => {
            const canonical = resolveAbsoluteDirectory(value);

            if (!roots.some(root => canonicalKey(root) === canonicalKey(canonical))) {
                roots.push(canonical);
            }

            return roots;
        });
    }

    function remove(value) {
        if (!isAbsoluteDirectoryPath(value)) {
            throw new Error("An absolute stored root path is required.");
        }

        // Removal uses the stored path, not realpath. An unavailable
        // directory or a redirected directory must remain revocable.
        const key = canonicalKey(value.trim());

        return update(roots => roots.filter(root => canonicalKey(root) !== key));
    }

    return Object.freeze({ load, add, remove });
}

function createRootAuthorization({ config }) {
    if (!config || typeof config.load !== "function") {
        throw new Error("A permanent allowed roots configuration is required.");
    }

    const temporary = new Map();

    function grantTemporary(value, beforeGrant) {
        const canonical = resolveAbsoluteDirectory(value);
        const key = canonicalKey(canonical);

        if (!temporary.has(key) && temporary.size >= MAX_ROOTS) {
            throw new Error(`At most ${MAX_ROOTS} temporary roots may be granted.`);
        }

        // Complete any required persistence before publishing the grant.
        // A failed save must not create temporary authorization.
        beforeGrant?.(canonical);

        temporary.set(key, canonical);

        return canonical;
    }

    function revokeTemporary(value) {
        if (!isAbsoluteDirectoryPath(value)) {
            throw new Error("An absolute stored root path is required.");
        }

        return temporary.delete(canonicalKey(value.trim()));
    }

    function list() {
        return {
            permanent: config.load().slice(),
            temporary: Array.from(temporary.values())
        };
    }

    function resolveGrant(storedRoot) {
        try {
            const canonical = resolveAbsoluteDirectory(storedRoot);

            // Never silently redirect an existing grant to a different
            // canonical path if a directory is replaced by a junction.
            if (canonicalKey(canonical) !== canonicalKey(storedRoot)) {
                return null;
            }

            return canonical;
        } catch {
            // Missing, inaccessible or redirected grants are inactive.
            // Keep the original entry visible so it can be revoked.
            return null;
        }
    }

    function resolveSwitch(value) {
        const candidate = resolveAbsoluteDirectory(value);

        // Reload permanent grants on every authorization decision.
        // Changes made by other instances are therefore respected.
        const grants = list();

        for (const stored of [...grants.permanent, ...grants.temporary]) {
            const root = resolveGrant(stored);

            if (root && containsDirectory(root, candidate)) {
                return candidate;
            }
        }

        throw new Error(
            `Root switch denied: ${candidate}. ` +
            "Select the directory manually or add an allowed root in the Menu."
        );
    }

    return Object.freeze({
        grantTemporary, revokeTemporary, list, resolveSwitch
    });
}

module.exports = {
    MAX_ROOTS,
    isAbsoluteDirectoryPath,
    resolveAbsoluteDirectory,
    sameDirectory,
    containsDirectory,
    verifyRoot,
    createAllowedRootsConfig,
    createRootAuthorization
};