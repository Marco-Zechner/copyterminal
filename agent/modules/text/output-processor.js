const { createLineSplitter, DEFAULT_MAX_BUFFERED_CHARS } = require("./line-splitter");
const { createBlankCompressor } = require("./blank-compressor");
const { createPrefixCompressor } = require("./prefix-compressor");
const { createLineLimiter } = require("./line-limiter");
const { createSectionBudget } = require("./section-budget");

const DEFAULT_MAX_BATCH_CHARS = 64 * 1024;

// A group is the indivisible output unit for future compression and
// section-budget processing. IPC batching must not split a group.
function createGroupEmitter({ onText, maxBatchChars = DEFAULT_MAX_BATCH_CHARS } = {}) {
    if (typeof onText !== "function") {
        throw new Error("An output callback is required.");
    }

    if (!Number.isSafeInteger(maxBatchChars) || maxBatchChars < 1) {
        throw new Error("maxBatchChars must be a positive safe integer.");
    }

    let parts = [];
    let chars = 0;

    function flush() {
        if (!chars) return;

        const text = parts.join("");

        parts = [];
        chars = 0;

        onText(text);
    }

    function emitGroup(records) {
        if (!Array.isArray(records) || !records.length) {
            throw new Error("An output group must contain records.");
        }

        for (const record of records) {
            if (!record || !["content", "structural"].includes(record.kind) ||
                typeof record.text !== "string" || typeof record.ending !== "string") {
                throw new Error("Invalid output group record.");
            }
        }

        const text = records.map(record => record.text + record.ending).join("");

        if (!text.length) return;

        if (chars + text.length > maxBatchChars) flush();

        // A group may exceed the preferred IPC batch size. Preserve its
        // atomicity rather than dividing it into unrelated emissions.
        if (text.length >= maxBatchChars) {
            onText(text);
            return;
        }

        parts.push(text);
        chars += text.length;
    }

    function getBufferedChars() {
        return chars;
    }

    return { emitGroup, flush, getBufferedChars };
}

// Human-readable output uses the following transport contract:
//
// text: original, untransformed content for Raw output.
// metadata.processedText: content for Processed output.
// metadata.kind: content or structural.
//
// Either text field may be empty. Diagnostics and execution events
// remain separate and carry no display-output fields.
function createOutputProcessor({
    onOutput,
    maxBufferedChars = DEFAULT_MAX_BUFFERED_CHARS,
    maxBatchChars = DEFAULT_MAX_BATCH_CHARS
} = {}) {
    if (typeof onOutput !== "function") {
        throw new Error("An output callback is required.");
    }

    const emitter = createGroupEmitter({
        maxBatchChars,
        onText(text) {
            onOutput("", {
                stream: "agent",
                kind: "content",
                processedText: text
            });
        }
    });

    let combineLines = false;
    let lineLimiter = null;
    let sectionBudget = null;

    function forwardGroup(group) {
        if (sectionBudget) {
            sectionBudget.writeGroup(group);
        } else {
            emitter.emitGroup(group);
        }
    }

    function limitGroup(group) {
        if (lineLimiter) {
            lineLimiter.writeGroup(group);
        } else {
            forwardGroup(group);
        }
    }

    const prefixCompressor = createPrefixCompressor({
        onGroup: limitGroup
    });

    const blankCompressor = createBlankCompressor({
        onRecord: record => prefixCompressor.write(record)
    });

    // Compression precedes line limiting and section-budget processing.
    // Related compression records remain atomic throughout the pipeline.
    function processFragment(fragment) {
        const record = { kind: "content", ...fragment };

        if (combineLines) {
            blankCompressor.write(record);
        } else {
            limitGroup([record]);
        }
    }

    const splitter = createLineSplitter({
        maxBufferedChars,
        onFragment: processFragment
    });

    function flush() {
        splitter.flush();
        blankCompressor.flush();
        prefixCompressor.flush();
        lineLimiter?.flush();
        emitter.flush();

        // A tool boundary does not release the budget's reserved
        // tail or reset its cumulative accounting.
    }

    function beginSection(settings = {}) {
        endSection();

        combineLines = settings.combineLines === true;

        const maxLineLength = settings.maxLineLength ?? null;
        const maxOutputChars = settings.maxOutputChars ?? null;

        if (maxLineLength !== null || maxOutputChars !== null) {
            sectionBudget = createSectionBudget({
                maxOutputChars,
                onGroup: group => emitter.emitGroup(group)
            });
        }

        if (maxLineLength !== null) {
            lineLimiter = createLineLimiter({
                maxLineLength,
                truncateDirection: settings.truncateDirection ?? "end",
                onGroup: forwardGroup
            });
        }
    }

    function endSection() {
        flush();

        const stats = sectionBudget
            ? sectionBudget.finish(lineLimiter?.getStats())
            : null;

        emitter.flush();

        combineLines = false;
        lineLimiter = null;
        sectionBudget = null;

        return stats;
    }

    function write(text, metadata = {}) {
        if (typeof text !== "string") {
            throw new Error("Output processor input must be text.");
        }

        const info = { stream: "agent", ...metadata };

        // Neither diagnostic JSON nor execution events enters the
        // line-processing pipeline.
        if (info.event || info.stream === "diagnostic") {
            if (text || info.event) onOutput(text, info);
            return;
        }

        if (info.kind === "structural") {
            flush();

            if (!text) return;

            if (sectionBudget) {
                // Structural output is exempt from line truncation,
                // but it still consumes the active section budget.
                onOutput(text, { ...info, processedText: "" });

                forwardGroup([{
                    kind: "structural",
                    text,
                    ending: "",
                    continued: false,
                    final: true
                }]);

                emitter.flush();
            } else {
                onOutput(text, { ...info, processedText: text });
            }

            return;
        }

        if (!text) return;

        // Raw output is emitted exactly once, without transformation.
        onOutput(text, {
            ...info,
            kind: "content",
            processedText: ""
        });

        splitter.write(text);

        // Forward completed lines and fragments promptly. Only the
        // unfinished logical line remains buffered between writes.
        emitter.flush();
    }

    function getBufferedChars() {
        // Conservative upper bound: each pending blank-line ending
        // occupies at most two UTF-16 code units.
        return splitter.getBufferedChars() +
            blankCompressor.getBufferedLines() * 2 +
            prefixCompressor.getBufferedChars() +
            (lineLimiter?.getBufferedChars() ?? 0) +
            (sectionBudget?.getBufferedChars() ?? 0) +
            emitter.getBufferedChars();
    }

    return { write, flush, beginSection, endSection, getBufferedChars };
}

module.exports = {
    createOutputProcessor,
    createGroupEmitter,
    DEFAULT_MAX_BATCH_CHARS
};