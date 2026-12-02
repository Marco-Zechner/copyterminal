function createInteractionOutput(onOutput) {
    if (typeof onOutput !== "function") {
        throw new TypeError("Interaction output requires an output callback.");
    }

    let partialLine = false;

    function observe(text) {
        if (typeof text !== "string" || !text.length) return;

        // Ignore complete ANSI styling sequences when determining whether
        // the program has left an unfinished output line.
        const visible = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");

        if (visible.length) {
            partialLine = !/[\r\n]$/.test(visible);
        }
    }

    function lineSubmitted(recordedInput) {
        const recordingEnabled = typeof recordedInput === "string" &&
            recordedInput.length > 0 && /[\r\n]$/.test(recordedInput);

        // Recorded input is useful even if the program printed no prompt.
        // Unrecorded input only supplies a missing line boundary.
        if (!recordingEnabled && !partialLine) return;

        partialLine = false;

        // Preserve the actual process output in Raw. Only Processed output
        // receives the explicitly recorded input or synthetic newline.
        onOutput("", {
            stream: "processed",
            kind: "content",
            inputSubmission: true,
            processedText: recordingEnabled ? recordedInput : "\r\n"
        });
    }

    function exitSeparator() {
        // This newline belongs to the structural exit marker, not to
        // the child process transcript or submitted input.
        return partialLine ? "\r\n" : "";
    }

    return Object.freeze({ observe, lineSubmitted, exitSeparator });
}

module.exports = { createInteractionOutput };