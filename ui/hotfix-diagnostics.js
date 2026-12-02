(() => {
    const MAX_SOURCE_LENGTH = 1024 * 1024;

    async function diagnose(source, parse) {
        if (typeof source !== "string") {
            return { ok: false, error: "Diagnostic input must be text." };
        }

        if (source.length > MAX_SOURCE_LENGTH) {
            return {
                ok: false,
                error: `Live Hotfix validation is limited to ${MAX_SOURCE_LENGTH.toLocaleString()} source characters.`
            };
        }

        if (!source.trim()) {
            return { ok: true, diagnostics: [], omitted: 0 };
        }

        const result = await parse(source);

        if (result?.ok === true) {
            return { ok: true, diagnostics: [], omitted: 0 };
        }

        if (result?.ok !== false ||
            typeof result.error !== "string" ||
            !Number.isSafeInteger(result.startOffset) ||
            !Number.isSafeInteger(result.endOffset) ||
            result.startOffset < 0 ||
            result.endOffset < result.startOffset ||
            result.endOffset > source.length) {
            return {
                ok: false,
                error: "Invalid Hotfix diagnostic response."
            };
        }

        return {
            ok: true,
            diagnostics: [{
                severity: "error",
                code: result.code ?? "HOTFIX_SYNTAX",
                message: result.error,
                start: result.startOffset,
                end: result.endOffset
            }],
            omitted: 0
        };
    }

    const api = Object.freeze({ diagnose, MAX_SOURCE_LENGTH });

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.HotfixDiagnostics = api;
    }
})();