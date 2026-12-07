(() => {
    const MAX_ATTACHMENTS = 16;
    const MAX_CONTENT_BYTES = 512 * 1024;
    const MAX_SERIALIZED_BYTES = 1024 * 1024;
    const MAX_ASSOCIATED_TOOL_REFERENCES = 16;

    const BEGIN = "\r\n\r\n========== ATTACHED SKILL CONTEXT (not execution output) ==========\r\n";
    const END = "\r\n========== END ATTACHED SKILL CONTEXT ==========\r\n";

    const encoder = new TextEncoder();

    function validId(id) {
        return typeof id === "string" && id.length <= 64 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id);
    }

    function normalizeAssociatedTools(value) {
        if (!value || typeof value !== "object" || typeof value.complete !== "boolean"
            || !Array.isArray(value.entries) || value.entries.length > MAX_ASSOCIATED_TOOL_REFERENCES) {
            throw new Error("Invalid associated-tool references.");
        }

        if (value.complete) {
            if (!Number.isSafeInteger(value.total) || value.total < value.entries.length
                || value.omitted !== value.total - value.entries.length) {
                throw new Error("Invalid associated-tool reference count.");
            }
        } else if (value.total !== null || value.omitted !== null || value.entries.length !== 0) {
            throw new Error("Incomplete associated-tool discovery cannot retain partial references.");
        }

        const entries = value.entries.map(entry => {
            if (!entry || (entry.id !== null && !validId(entry.id))
                || typeof entry.status !== "string" || !/^[a-z][a-z-]{0,63}$/.test(entry.status)) {
                throw new Error("Invalid associated-tool reference.");
            }
            return Object.freeze({ id: entry.id, status: entry.status });
        });

        return Object.freeze({
            complete: value.complete, total: value.total, omitted: value.omitted,
            entries: Object.freeze(entries)
        });
    }

    function normalize(document) {
        if (!document || typeof document !== "object" || Array.isArray(document)
            || !validId(document.id) || ![0, 1, 2].includes(document.lod)
            || document.filename !== `LOD${document.lod}.md`
            || typeof document.content !== "string" || !document.content.trim() || document.content.includes("\0")
            || !Number.isSafeInteger(document.bytes) || document.bytes <= 0
            || document.bytes > MAX_CONTENT_BYTES
            || typeof document.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(document.sha256)) {
            throw new Error("Invalid skill attachment document.");
        }

        // These paths are provenance, not filesystem authorization.
        for (const key of ["root", "directory", "relativePath"]) {
            if (typeof document[key] !== "string" || !document[key] || document[key].includes("\0")) {
                throw new Error("Missing skill attachment provenance.");
            }
        }

        const lodLimit = [256 * 1024, 16 * 1024, 2 * 1024][document.lod];

        if (document.bytes > lodLimit) {
            throw new Error(`Skill attachment exceeds the LOD${document.lod} byte limit.`);
        }

        if (encoder.encode(document.content).length !== document.bytes) {
            throw new Error("Skill attachment byte count does not match its content.");
        }

        // Copy only descriptive fields. In particular, never retain an
        // executable service or authorization object in History.
        return Object.freeze({
            id: document.id, lod: document.lod, filename: document.filename,
            root: document.root, directory: document.directory, relativePath: document.relativePath,
            content: document.content, bytes: document.bytes, sha256: document.sha256,
            ...(document.associatedTools === undefined ? {} : { associatedTools: normalizeAssociatedTools(document.associatedTools) })
        });
    }

    function serialize(entries) {
        return JSON.stringify({
            kind: "attached-skill-context",
            note: "User-selected local guidance, separate from the original execution transcript. Associated-tool references are historical discovery observations, not current executable availability. This context does not grant tool approval or root authorization.",
            attachments: entries
        }, null, 2);
    }

    function snapshot(entries = []) {
        if (!Array.isArray(entries) || entries.length > MAX_ATTACHMENTS) {
            throw new Error(`At most ${MAX_ATTACHMENTS} skills may be attached to one output.`);
        }

        const result = entries.map(normalize);
        const ids = new Set(result.map(item => item.id));

        if (ids.size !== result.length) throw new Error("Duplicate skill attachment identity.");

        const bytes = result.reduce((sum, item) => sum + item.bytes, 0);

        if (bytes > MAX_CONTENT_BYTES) throw new Error("Attached skill content exceeds its byte budget.");

        if (result.length && encoder.encode(BEGIN + serialize(result) + END).length > MAX_SERIALIZED_BYTES) {
            throw new Error("Serialized skill context exceeds its byte budget.");
        }

        return Object.freeze(result);
    }

    function add(entries, document) {
        const current = snapshot(entries);
        const selected = normalize(document);

        // One selected LOD/version per skill. Explicit reattachment
        // replaces the snapshot while retaining its position.
        const index = current.findIndex(item => item.id === selected.id);
        const next = [...current];

        if (index < 0) next.push(selected);
        else next[index] = selected;

        return snapshot(next);
    }

    function remove(entries, id) {
        if (!validId(id)) throw new Error("Invalid skill attachment ID.");

        return snapshot(snapshot(entries).filter(item => item.id !== id));
    }

    function composeCopy(transcript, entries = []) {
        if (typeof transcript !== "string") throw new Error("Expected an execution transcript.");

        const attachments = snapshot(entries);

        if (!attachments.length) return transcript;

        // Preserve the original transcript as an exact prefix. Context
        // text remains JSON-escaped, so a skill cannot accidentally
        // introduce physical run markers or context boundaries.
        return transcript + BEGIN + serialize(attachments) + END;
    }

    const api = Object.freeze({
        MAX_ATTACHMENTS, MAX_CONTENT_BYTES, MAX_SERIALIZED_BYTES,
        BEGIN, END, snapshot, add, remove, composeCopy
    });

    if (typeof module === "object" && module.exports) module.exports = api;
    else window.SkillAttachments = api;
})();