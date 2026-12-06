const { INVOCATION_PREFIX, START_MARKER, END_MARKER, INVALID_MARKER, findInvalidation } = require("./protocol");
const { normalizeSectionConfig } = require("./section-config");
const { normalizeRgArgs } = require("./tools/rg/arguments");
const { isReservedToolId } = require("../extensions/tool-names");
const { normalizeArguments: normalizeManagementArguments } = require("../extensions/management-arguments");
const { validateToolDefinition, normalizeToolInvocation } = require("../extensions/tool-definition");

const RAW_COMMANDS = new Set(["echo", "git", "exec"]);
const FENCED_TOOLS = new Set(["write", "replace", "overwrite-lines", "patch", "pwsh", "bash"]);

function syntaxError(message, index, code, endIndex = index) {
    throw { agentParseError: true, message, index, code, endIndex };
}

function splitLines(source) {
    const lines = [];
    const pattern = /([^\r\n]*)(\r\n|\r|\n|$)/g;

    for (const match of source.matchAll(pattern)) {
        if (!match[0].length) continue;

        const start = match.index;
        const text = match[1];
        const eol = match[2];

        lines.push({
            text, eol, start,
            end: start + text.length,
            next: start + match[0].length
        });
    }

    return lines;
}

function decodedLine(line, transportEscaped) {
    return transportEscaped ? line.text.slice(0, -1) : line.text;
}

function structuralText(text) {
    let value = text.trim();

    if (value.startsWith("\\")) {
        const candidate = value.slice(1);

        if (candidate.startsWith(INVOCATION_PREFIX) ||
            candidate.startsWith("@agent-") ||
            candidate.startsWith("@hotfix-") ||
            candidate.startsWith("```")) {
            value = candidate;
        }
    }

    return value;
}

function marker(text) {
    let value = structuralText(text);

    if (value.endsWith("\\")) value = value.slice(0, -1).trimEnd();

    if (value === START_MARKER) return "start";
    if (value === END_MARKER) return "end";

    return null;
}

function fenceText(text) {
    let value = structuralText(text);

    if (value.endsWith("\\")) value = value.slice(0, -1).trimEnd();

    return value;
}

function openingFence(text) {
    const match = fenceText(text).match(/^(`{3,})([^`]*)$/);

    return match ? match[1].length : 0;
}

function closingFence(text, length) {
    const value = fenceText(text);

    return /^`+$/.test(value) && value.length >= length;
}

// Boundaries inside fenced examples or tool payloads are literal content.
function findBoundary(lines, start, boundaryMarker = marker) {
    let fence = 0;

    for (let i = start; i < lines.length; i++) {
        const text = lines[i].text;

        if (fence) {
            if (closingFence(text, fence)) fence = 0;
            continue;
        }

        const boundary = boundaryMarker(text);

        if (boundary) return { index: i, type: boundary };

        const opening = openingFence(text);

        if (opening) fence = opening;
    }

    return null;
}

function detectTransport(lines, start, end) {
    const startEscaped = lines[start].text.endsWith("\\");
    const endEscaped = lines[end].text.endsWith("\\");

    if (!startEscaped || !endEscaped) return false;

    for (let i = start; i <= end; i++) {
        if (!lines[i].text.endsWith("\\")) {
            syntaxError(
                "Ambiguous escaped-line transport: both boundary markers end with a backslash, but not every line does. Use a consistent transport format or remove the boundary escaping.",
                lines[i].end
            );
        }
    }

    return true;
}

function parseArguments(raw, offset) {
    const result = {};
    let i = 0;

    const skipWhitespace = () => {
        while (i < raw.length && /[ \t]/.test(raw[i])) i++;
    };

    while (i < raw.length) {
        skipWhitespace();

        if (i === raw.length) break;

        const keyStart = i;
        const key = raw.slice(i).match(/^[A-Za-z_][\w-]*/)?.[0];

        if (!key) syntaxError("Expected an argument name.", offset + i);

        i += key.length;

        if (raw[i] !== "=") {
            syntaxError(`Expected '=' after argument '${key}'.`, offset + i);
        }

        if (Object.hasOwn(result, key)) {
            syntaxError(`Duplicate argument '${key}'.`, offset + keyStart, undefined, offset + keyStart + key.length);
        }

        i++;

        if (i === raw.length || /[ \t]/.test(raw[i])) {
            syntaxError(`Missing value for argument '${key}'.`, offset + i);
        }

        let value = "";

        if (raw[i] === '"' || raw[i] === "'") {
            const quote = raw[i++];
            const valueStart = i - 1;
            let closed = false;

            while (i < raw.length) {
                const char = raw[i++];

                if (char === quote) {
                    closed = true;
                    break;
                }

                if (char === "\\" && i < raw.length &&
                    (raw[i] === quote || raw[i] === "\\")) {
                    value += raw[i++];
                } else {
                    value += char;
                }
            }

            if (!closed) {
                syntaxError(`Unterminated quoted value for '${key}'.`, offset + valueStart, undefined, offset + raw.length);
            }
        } else {
            const valueStart = i;

            while (i < raw.length && !/[ \t]/.test(raw[i])) {
                if (/["'`]/.test(raw[i])) {
                    syntaxError(`Unexpected quotation mark in argument '${key}'.`, offset + i, undefined, offset + i + 1);
                }

                i++;
            }

            value = raw.slice(valueStart, i);
        }

        if (i < raw.length && !/[ \t]/.test(raw[i])) {
            syntaxError("Arguments must be separated by whitespace.", offset + i);
        }

        // Define an ordinary own property without invoking inherited setters.
        Object.defineProperty(result, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true
        });
    }

    return result;
}

function parseHeader(line, transportEscaped, toolNames) {
    const text = decodedLine(line, transportEscaped);
    const leading = text.match(/^[ \t]*/)[0].length;

    let cursor = leading;

    if (text[cursor] === "\\" &&
        text.startsWith(INVOCATION_PREFIX, cursor + 1)) {
        cursor++;
    }

    if (!text.startsWith(INVOCATION_PREFIX, cursor)) {
        const legacy = text.slice(leading).match(/^:([A-Za-z][\w-]*)(?:[ \t]|$)/);

        if (legacy && (toolNames.has(legacy[1].toLowerCase()) || legacy[1].toLowerCase() === "section")) {
            syntaxError(`Legacy invocation syntax is not supported. Use ${INVOCATION_PREFIX}${legacy[1]}.`, line.start + leading);
        }

        return null;
    }

    const invocationStart = cursor;
    cursor += INVOCATION_PREFIX.length;

    const name = text.slice(cursor).match(/^[A-Za-z][\w-]*/)?.[0];

    if (!name) syntaxError("Expected a tool or directive name.", line.start + cursor);

    const type = name.toLowerCase();

    cursor += name.length;

    if (cursor < text.length && !/[ \t]/.test(text[cursor])) {
        syntaxError("Expected whitespace after invocation name.", line.start + cursor);
    }

    if (type !== "section" && !toolNames.has(type)) {
        syntaxError(`Unknown Agent invocation: ${INVOCATION_PREFIX}${name}.`,
            line.start + invocationStart, undefined, line.start + cursor);
    }

    while (/[ \t]/.test(text[cursor] || "") && cursor < text.length) cursor++;

    let raw = text.slice(cursor).trimEnd();
    let offset = line.start + cursor;

    // Raw commands are not key/value arguments and retain literal backslashes.
    if (RAW_COMMANDS.has(type)) {
        if (type === "exec") {
            const command = text.slice(cursor);

            if (!command.trim()) {
                syntaxError("Exec requires a command.", line.start + cursor);
            }

            return { type, args: {}, value: command };
        }

        return { type, args: {}, value: raw };
    }

    // A continuation slash is structural only when separated by whitespace
    // or directly following a closing quote/backtick. Unquoted paths retain
    // their trailing backslash.
    if (!transportEscaped) {
        raw = raw.replace(/(?:[ \t]+\\|(?<=["'`])\\)$/, "").trimEnd();
    }

    if (type === "verify-root" || type === "switch-root") {
        // Root tools use one positional double-quoted directory path.
        // Unlike key/value arguments, backslashes remain literal,
        // including UNC prefixes and trailing directory separators.
        const match = /^"([^"\0]+)"$/.exec(raw);

        if (!match || !match[1].trim()) {
            syntaxError(
                `${type} requires exactly one double-quoted absolute directory path.`,
                offset, "AGENT_ROOT_ARGUMENT", offset + raw.length
            );
        }

        return { type, args: { path: match[1] }, value: raw };
    }

    if (type === "allowed-roots") {
        if (raw.length) {
            syntaxError(
                "allowed-roots accepts no arguments.",
                offset, "AGENT_ROOT_ARGUMENT", offset + raw.length
            );
        }

        return { type, args: {}, value: "" };
    }

    if (raw.startsWith("`")) {
        if (raw.length < 2 || !raw.endsWith("`")) {
            syntaxError("Missing closing inline-code backtick.", offset, undefined, offset + raw.length);
        }

        raw = raw.slice(1, -1);
        offset++;
    }

    const args = parseArguments(raw, offset);

    if (type === "rg") {
        try {
            normalizeRgArgs(args);
        } catch (error) {
            syntaxError(error.message, offset, "AGENT_RG_ARGUMENT", offset + raw.length);
        }
    }

    if (type === "extensions") {
        try {
            normalizeManagementArguments(args);
        } catch (error) {
            syntaxError(error.message, offset, "AGENT_EXTENSION_ARGUMENT", offset + raw.length);
        }
    }

    if (type === "copy-file" && (Object.keys(args).length !== 1
        || typeof args.path !== "string" || !args.path.trim())) {
        syntaxError("copy-file requires exactly one nonempty path argument.",
            offset, undefined, offset + raw.length);
    }

    if (type === "section") {
        try {
            normalizeSectionConfig(args);
        } catch (error) {
            syntaxError(error.message, offset, undefined, offset + raw.length);
        }
    }

    if ((type === "pwsh" || type === "bash") && Object.keys(args).length) {
        syntaxError(`${type} accepts a fenced script, not header arguments.`, offset, undefined, offset + raw.length);
    }

    return { type, args, value: raw };
}

function parseFence(lines, index, end, transportEscaped, endOffset) {
    while (index < end && !decodedLine(lines[index], transportEscaped).trim()) index++;

    const opening = index < end ? openingFence(decodedLine(lines[index], transportEscaped)) : 0;

    if (!opening) {
        syntaxError("Missing or malformed opening code fence.", lines[index]?.start ?? endOffset);
    }

    const openingIndex = index++;
    const content = [];

    while (index < end) {
        const line = lines[index];
        const text = decodedLine(line, transportEscaped);

        if (closingFence(text, opening)) {
            return {
                value: content.join("").replace(/(?:\r\n|\r|\n)$/, ""),
                nextIndex: index + 1
            };
        }

        content.push(text + line.eol);
        index++;
    }

    syntaxError(`Missing closing code fence of at least ${opening} backticks.`,
        lines[openingIndex].start, undefined, lines[openingIndex].end);
}

function parseBody(source, lines, first, end, transportEscaped, toolNames, boundaryMarker, label, dynamicDefinitions) {
    const modules = [];
    let unknownStart = null;

    function flushUnknown(index) {
        if (unknownStart === null) return;

        const sourceStart = lines[unknownStart].start;
        const sourceEnd = lines[index]?.start ?? source.length;
        const raw = source.slice(sourceStart, sourceEnd);

        if (raw.trim()) {
            modules.push({
                type: "unknown",
                value: raw,
                sourceStart,
                sourceEnd,
                transportEscaped
            });
        }

        unknownStart = null;
    }

    for (let i = first; i < end;) {
        const line = lines[i];
        const text = decodedLine(line, transportEscaped);

        if (boundaryMarker(text)) {
            syntaxError(`Unexpected ${label} boundary marker.`, line.start);
        }

        // Standalone fenced examples are non-executable unknown content.
        if (openingFence(text)) {
            if (unknownStart === null) unknownStart = i;

            const block = parseFence(lines, i, end, transportEscaped, source.length);

            i = block.nextIndex;
            continue;
        }

        if (fenceText(text).startsWith("```")) {
            syntaxError("Malformed code fence.", line.start, undefined, line.end);
        }

        const header = parseHeader(line, transportEscaped, toolNames);

        if (!header) {
            if (text.trim() && unknownStart === null) unknownStart = i;
            i++;
            continue;
        }

        flushUnknown(i);

        const module = {
            ...header,
            sourceStart: line.start,
            transportEscaped
        };

        i++;

        const dynamicDefinition = dynamicDefinitions?.get(module.type);

        if (module.type === "help" && dynamicDefinitions?.size) {
            module.dynamicHelpNames = [...dynamicDefinitions.keys()].sort();
        }

        if (dynamicDefinition) {
            module.dynamicTool = true;
            module.payloadMode = dynamicDefinition.payload;
            module.dynamicDefinition = dynamicDefinition;

            let payload;

            if (dynamicDefinition.payload === "text") {
                const block = parseFence(lines, i, end, transportEscaped, source.length);

                i = block.nextIndex;
                payload = block.value;
                module.value = payload;
            }

            // Do not accidentally interpret an extra invocation payload
            // as an unrelated standalone fenced example.
            let following = i;

            while (following < end && !decodedLine(lines[following], transportEscaped).trim()) {
                following++;
            }

            if (following < end && openingFence(decodedLine(lines[following], transportEscaped))) {
                const message = dynamicDefinition.payload === "none"
                    ? `Dynamic tool ${module.type} does not accept a fenced payload.`
                    : `Dynamic tool ${module.type} accepts exactly one fenced payload.`;

                syntaxError(message, lines[following].start, "AGENT_DYNAMIC_PAYLOAD", lines[following].end);
            }

            try {
                normalizeToolInvocation(dynamicDefinition, module.args, payload);
            } catch (error) {
                syntaxError(error.message, line.start, "AGENT_DYNAMIC_ARGUMENT", line.end);
            }
        } else if (FENCED_TOOLS.has(module.type)) {
            const block = parseFence(lines, i, end, transportEscaped, source.length);

            i = block.nextIndex;

            if (module.type === "replace") {
                const next = parseFence(lines, i, end, transportEscaped, source.length);

                i = next.nextIndex;
                module.oldContent = block.value;
                module.newContent = next.value;

                delete module.value;
            } else if (module.type === "overwrite-lines" && module.args.expectedRange === "true") {
                const next = parseFence(lines, i, end, transportEscaped, source.length);

                i = next.nextIndex;
                module.expectedContent = block.value;
                module.value = next.value;
            } else {
                module.value = block.value;

                if (module.type === "write" || module.type === "patch") {
                    module.validCodeBlock = true;
                }
            }
        }

        module.sourceEnd = lines[i - 1].end;

        modules.push(module);
    }

    flushUnknown(end);

    return modules;
}

const HOTFIX_START = "@hotfix-" + "start";
const HOTFIX_END = "@hotfix-" + "end";

function hotfixMarker(text) {
    let value = structuralText(text);

    if (value.endsWith("\\")) value = value.slice(0, -1).trimEnd();

    if (value === HOTFIX_START) return "start";
    if (value === HOTFIX_END) return "end";

    return null;
}

function extractHotfix(source) {
    if (typeof source !== "string") {
        return { ok: false, error: "Input must be text." };
    }

    const lines = splitLines(source);
    const boundaries = [];
    let fence = 0;
    let openingIndex = -1;
    let hiddenHotfix = false;

    for (let i = 0; i < lines.length; i++) {
        const text = lines[i].text;

        if (fence) {
            if (closingFence(text, fence)) {
                fence = 0;
                openingIndex = -1;
                hiddenHotfix = false;
            } else if (hotfixMarker(text)) {
                hiddenHotfix = true;
            }

            continue;
        }

        const agent = marker(text);
        const hotfix = hotfixMarker(text);

        if (agent || hotfix) {
            boundaries.push({
                kind: agent ? "agent" : "hotfix",
                type: agent || hotfix,
                index: i
            });
            continue;
        }

        const opening = openingFence(text);

        if (opening) {
            fence = opening;
            openingIndex = i;
        }
    }

    function fail(message, index = lines.length) {
        const startOffset = lines[index]?.start ?? source.length;
        const endOffset = lines[index]?.end ?? startOffset;

        return {
            ok: false,
            code: "HOTFIX_EXTRACTION",
            error: message,
            line: index + 1,
            column: 1,
            startOffset,
            endOffset,
            cleanedInput: source
        };
    }

    const hotfixBoundaries = boundaries.filter(item => item.kind === "hotfix");

    if (!hotfixBoundaries.length) {
        if (fence && hiddenHotfix) {
            return fail("Unclosed code fence makes Hotfix extraction ambiguous. Repair the input or use Hotfix mode manually.", openingIndex);
        }

        return { ok: true, kind: "none" };
    }

    if (fence) {
        return fail("Unclosed code fence prevents safe Hotfix extraction.", openingIndex);
    }

    const signature = boundaries.map(item => `${item.kind}:${item.type}`).join(",");

    const standalone = signature === "hotfix:start,hotfix:end";
    const combined = signature === "agent:start,agent:end,hotfix:start,hotfix:end";

    if (!standalone && !combined) {
        return fail(
            "Expected one complete Hotfix envelope, optionally following one complete Agent envelope. Overlapping, duplicate or incomplete boundaries are not allowed.",
            hotfixBoundaries[0].index
        );
    }

    const opening = lines[hotfixBoundaries[0].index];
    const closing = lines[hotfixBoundaries[1].index];

    if (source.slice(closing.next).trim()) {
        return fail("Unexpected content after the Hotfix closing marker.", hotfixBoundaries[1].index + 1);
    }

    if (standalone) {
        if (source.slice(0, opening.start).trim()) {
            return fail("Unexpected content before the standalone Hotfix opening marker.", 0);
        }

        return {
            ok: true,
            kind: "standalone",
            hotfixSource: source
        };
    }

    return {
        ok: true,
        kind: "combined",
        agentSource: source.slice(0, opening.start),
        hotfixSource: source.slice(opening.start)
    };
}

function parseEnvelope(source, toolNames, { startMarker, endMarker, boundaryMarker, label, checkInvalidation, dynamicDefinitions = null }) {
    if (typeof source !== "string") {
        return { ok: false, error: "Invalid input.", line: 1, column: 1 };
    }

    try {
        const invalidation = checkInvalidation ? findInvalidation(source) : null;

        if (invalidation !== null) {
            syntaxError(`Agent batch explicitly invalidated by ${INVALID_MARKER}. No tools executed.`,
                invalidation, "AGENT_INVALIDATED", invalidation + INVALID_MARKER.length);
        }

        if (checkInvalidation) {
            const extraction = extractHotfix(source);

            if (!extraction.ok) {
                syntaxError(extraction.error, extraction.startOffset,
                    extraction.code, extraction.endOffset);
            }

            if (extraction.kind !== "none") {
                syntaxError("Hotfix instructions must be handled in Hotfix mode. No Agent tools executed.",
                    0, "AGENT_HOTFIX_PRESENT", source.length);
            }
        }

        const lines = splitLines(source);
        const start = findBoundary(lines, 0, boundaryMarker);

        if (!start) syntaxError(`Missing ${startMarker} marker.`, source.length);

        if (start.type !== "start") {
            syntaxError(`${endMarker} appears before ${startMarker}.`, lines[start.index].start);
        }

        const end = findBoundary(lines, start.index + 1, boundaryMarker);

        if (end?.type === "start") {
            syntaxError(`Duplicate ${startMarker} marker.`, lines[end.index].start);
        }

        // Parse the body even when a closing marker was not found so malformed
        // payload fences receive a useful diagnostic instead of a generic error.
        const transportEscaped = end
            ? detectTransport(lines, start.index, end.index)
            : false;

        const body = parseBody(source, lines, start.index + 1, end?.index ?? lines.length, transportEscaped, toolNames, boundaryMarker, label, dynamicDefinitions);

        if (!end) {
            syntaxError(`Missing ${endMarker} marker.`, source.length);
        }

        const extra = findBoundary(lines, end.index + 1, boundaryMarker);

        if (extra) {
            syntaxError(`Duplicate ${label} boundary marker.`, lines[extra.index].start);
        }

        const firstOffset = lines[start.index].next;
        const lastOffset = lines[end.index].start;

        return {
            ok: true,
            modules: [
                {
                    type: "text",
                    value: source.slice(0, firstOffset),
                    sourceStart: 0,
                    sourceEnd: firstOffset
                },
                ...body,
                {
                    type: "text",
                    value: source.slice(lastOffset),
                    sourceStart: lastOffset,
                    sourceEnd: source.length
                }
            ],
            cleanedInput: source
        };
    } catch (error) {
        if (!error.agentParseError) throw error;

        const startOffset = Math.max(0, Math.min(source.length, error.index));
        const endOffset = Math.max(startOffset, Math.min(source.length, error.endIndex ?? startOffset));
        const prefix = source.slice(0, startOffset).split(/\r\n|\r|\n/);

        return {
            ok: false,
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            line: prefix.length,
            column: Array.from(prefix.at(-1)).length + 1,
            startOffset,
            endOffset,
            cleanedInput: source
        };
    }
}

function prepareDynamicDefinitions(toolNames, definitions) {
    if (!(definitions instanceof Map)) {
        throw new TypeError("Dynamic tool definitions must be supplied as a Map.");
    }

    const names = new Set(toolNames);
    const schemas = new Map();

    for (const [name, definition] of definitions) {
        if (typeof name !== "string" || name.length > 64
            || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)) {
            throw new Error("Invalid dynamic tool invocation name.");
        }

        if (names.has(name) || isReservedToolId(name)) {
            throw new Error(`Conflicting or reserved dynamic tool name: ${name}`);
        }

        schemas.set(name, validateToolDefinition(definition));
        names.add(name);
    }

    return { names, schemas };
}

function parse(source, toolNames, definitions = new Map()) {
    const { names, schemas } = prepareDynamicDefinitions(toolNames, definitions);

    return parseEnvelope(source, names, {
        startMarker: START_MARKER, endMarker: END_MARKER,
        boundaryMarker: marker, label: "Agent", checkInvalidation: true,
        dynamicDefinitions: schemas
    });
}

const HOTFIX_TOOLS = new Set([
    "read", "search", "replace", "overwrite-lines", "patch", "echo", "help"
]);

function parseHotfix(source) {
    return parseEnvelope(source, HOTFIX_TOOLS, {
        startMarker: HOTFIX_START, endMarker: HOTFIX_END,
        boundaryMarker: hotfixMarker, label: "Hotfix", checkInvalidation: false
    });
}

module.exports = { parse, parseHotfix, extractHotfix };