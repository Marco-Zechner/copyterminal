const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { revalidateFileReference } = require("./agent/tools/file-reference");

const MAX_RUNS = 5;

function createFileClipboard({
    clipboard, ClipboardItem, authorize, assertCopyAllowed, showItemInFolder,
    validate = revalidateFileReference
}) {
    const runs = [];
    let busy = false;

    function begin(owner) {
        const run = { owner, finished: false, registration: null };

        runs.push(run);

        if (runs.length > MAX_RUNS) runs.shift();

        return run;
    }

    function register(run, reference) {
        if (runs.at(-1) !== run || run.finished) {
            throw new Error("File registration no longer belongs to the active execution.");
        }

        if (!reference || typeof reference.path !== "string"
            || typeof reference.root !== "string"
            || typeof reference.name !== "string"
            || !Number.isSafeInteger(reference.size) || reference.size < 0
            || !reference.identity || typeof reference.sha256 !== "string") {
            throw new Error("Invalid file registration.");
        }

        const metadata = Object.freeze({
            id: randomUUID(),
            name: reference.name,
            path: reference.path,
            size: reference.size,
            sha256: reference.sha256
        });

        run.registration = Object.freeze({ reference, metadata });

        return metadata;
    }

    function finish(run) {
        if (!run || !runs.includes(run) || run.finished) return null;

        run.finished = true;

        return run.registration?.metadata ?? null;
    }

    function discard(run) {
        if (!run || !runs.includes(run)) return;

        run.finished = true;
        run.registration = null;
    }

    async function withOperation(operation) {
        if (busy) {
            throw new Error("Another file or clipboard operation is in progress.");
        }

        busy = true;

        try {
            return await operation();
        } finally {
            busy = false;
        }
    }

    async function withRegisteredFile(owner, id, operation) {
        if (typeof id !== "string" || !id) {
            throw new Error("Invalid file registration identifier.");
        }

        return withOperation(async () => {
            assertCopyAllowed(owner);

            const run = runs.find(entry => entry.owner === owner
                && entry.finished && entry.registration?.metadata.id === id);

            if (!run) {
                throw new Error("This file registration is no longer available.");
            }

            const registration = run.registration;
            const reference = registration.reference;

            function checkpoint() {
                assertCopyAllowed(owner);

                if (!runs.includes(run) || run.registration !== registration) {
                    throw new Error("This file registration is no longer available.");
                }
            }

            authorize(reference);

            await validate(reference, { checkpoint });

            checkpoint();

            // Root permissions may change during asynchronous validation.
            // Recheck immediately before the external file operation.
            authorize(reference);

            checkpoint();

            await operation(reference);

            return { ok: true };
        });
    }

    async function copyFile(owner, id) {
        return withRegisteredFile(owner, id, async reference => {
            if (typeof ClipboardItem !== "function" || typeof clipboard.write !== "function") {
                throw new Error("Native file clipboard transfer is unavailable.");
            }

            const uri = pathToFileURL(reference.path).href;

            await clipboard.write([
                new ClipboardItem({ "text/uri-list": uri + "\r\n" })
            ]);
        });
    }

    async function showFile(owner, id) {
        return withRegisteredFile(owner, id, reference => {
            if (typeof showItemInFolder !== "function") {
                throw new Error("Native file manager reveal is unavailable.");
            }

            return showItemInFolder(reference.path);
        });
    }

    async function copyText(value) {
        return withOperation(async () => {
            await clipboard.writeText(typeof value === "string" ? value : "");
            return { ok: true };
        });
    }

    return Object.freeze({
        begin, register, finish, discard, copyFile, showFile, copyText,
        isBusy: () => busy
    });
}

module.exports = { createFileClipboard, MAX_RUNS };