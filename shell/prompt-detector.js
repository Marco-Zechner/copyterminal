const PROMPT_QUIET_MS = 400;
const MAX_PROMPT_TAIL_CHARS = 2048;

function classifyPrompt(text) {
    if (typeof text !== "string" || !text.length) return null;

    // Recognition only: do not modify the original transcript.
    const normalized = text.slice(-MAX_PROMPT_TAIL_CHARS)
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .trimEnd();

    const lines = normalized.split(/[\r\n]/);
    const line = lines.at(-1)?.trim();

    if (!line || line.length > 240) return null;

    // Common confirmation formats used by pip and other CLI programs.
    if (/[\[(]\s*(?:y(?:es)?\s*\/\s*n(?:o)?|n(?:o)?\s*\/\s*y(?:es)?)\s*[\])]\s*[?:]?\s*$/i.test(line)) {
        return "confirmation";
    }

    // Recognize common requests for credentials separately.
    if (/^(?:(?:enter|type|provide)\s+)?(?:your\s+)?(?:password|passphrase|pin)\b[^!?]*[:>?]$/i.test(line)) {
        return "sensitive-input";
    }

    // Questions are evidence of possible interaction, not proof.
    if (/^(?:what|which|where|who|how|would|do|does|did|can|could|should|are|is|really|continue|proceed|confirm|retry)\b.*\?$/i.test(line)) {
        return "question";
    }

    // Common imperative prompts and simple form-like input labels.
    if (/^(?:enter|type|select|choose|provide|input|press|specify)\b.*[:>?]$/i.test(line)) {
        return "input-label";
    }

    if (/^(?:first|second|third|next)\s+(?:number|value|operand|answer|choice)\b.*[:>?]$/i.test(line)) {
        return "input-label";
    }

    if (/^(?:name|username|user name|email|operator|number|value|answer|choice|option)\b[^!?]*[:>?]$/i.test(line)) {
        return "input-label";
    }

    return null;
}

function createPromptDetector({
    onPrompt,
    quietMs = PROMPT_QUIET_MS,
    setTimer = setTimeout,
    clearTimer = clearTimeout
} = {}) {
    if (typeof onPrompt !== "function") {
        throw new TypeError("Prompt detection requires an onPrompt callback.");
    }

    if (!Number.isFinite(quietMs) || quietMs < 0) {
        throw new TypeError("Invalid prompt quiet interval.");
    }

    let tail = "";
    let timer = null;
    let disposed = false;
    let detected = false;
    let generation = 0;

    function cancelPending() {
        generation++;

        if (timer !== null) {
            clearTimer(timer);
            timer = null;
        }
    }

    function observe(text) {
        if (disposed || detected || typeof text !== "string" || !text.length) return;

        cancelPending();

        tail = (tail + text.slice(-MAX_PROMPT_TAIL_CHARS))
            .slice(-MAX_PROMPT_TAIL_CHARS);

        const reason = classifyPrompt(tail);

        if (!reason) return;

        const expectedGeneration = generation;

        timer = setTimer(() => {
            if (disposed || detected || generation !== expectedGeneration) return;

            timer = null;
            detected = true;
            tail = "";

            onPrompt(reason);
        }, quietMs);
    }

    function reset() {
        cancelPending();
        tail = "";
    }

    function dispose() {
        if (disposed) return;

        disposed = true;
        reset();
    }

    return Object.freeze({ observe, reset, dispose });
}

module.exports = {
    classifyPrompt,
    createPromptDetector,
    PROMPT_QUIET_MS,
    MAX_PROMPT_TAIL_CHARS
};