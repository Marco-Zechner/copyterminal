(() => {
    const { projectSources } =
        typeof module !== "undefined" && module.exports
            ? require("./highlight-projection")
            : window.HighlightProjection;

    function copyParts(parts) {
        const result = {
            prefix: parts?.prefix,
            raw: parts?.raw,
            suffix: parts?.suffix
        };

        for (const [key, value] of Object.entries(result)) {
            if (typeof value !== "string") {
                throw new TypeError(`Invalid Agent source region: ${key}`);
            }
        }

        return result;
    }

    function equalParts(first, second) {
        return first.prefix === second.prefix &&
            first.raw === second.raw &&
            first.suffix === second.suffix;
    }

    function rejected(error) {
        return { ok: false, changed: false, error };
    }

    function planPublication(originalParts, proposedSource) {
        const parts = copyParts(originalParts);

        if (typeof proposedSource !== "string") {
            throw new TypeError("Proposed Agent source must be text.");
        }

        const original = projectSources(parts);

        if (original.source === proposedSource) {
            return {
                ok: true,
                changed: false,
                parts,
                source: original.source
            };
        }

        const { prefix, suffix } = parts;

        if (!proposedSource.startsWith(prefix) ||
            !proposedSource.endsWith(suffix) ||
            proposedSource.length < prefix.length + suffix.length) {
            return rejected(
                "Correction modifies Agent prefix or suffix content. Move the affected source into Raw and retry. Shared fragments were not modified."
            );
        }

        const middleEnd = proposedSource.length - suffix.length;
        const middle = proposedSource.slice(prefix.length, middleEnd);

        // A logical newline between nonempty regions can be supplied
        // either by the raw editor or by source composition. Consider
        // both representations, then verify the complete resulting source.
        const candidates = new Map();

        for (const removeLeading of [false, true]) {
            if (removeLeading && !middle.startsWith("\n")) continue;

            for (const removeTrailing of [false, true]) {
                if (removeTrailing && !middle.endsWith("\n")) continue;

                const start = removeLeading ? 1 : 0;
                const end = middle.length - (removeTrailing ? 1 : 0);

                if (end < start) continue;

                const raw = middle.slice(start, end);
                const next = { ...parts, raw };
                const projection = projectSources(next);

                if (projection.source !== proposedSource) continue;

                // Prefer retaining the previous virtual separator
                // arrangement instead of transferring separators into Raw.
                const boundaryChanges =
                    Number(projection.regions.raw.separatorBefore !==
                        original.regions.raw.separatorBefore) +
                    Number(projection.regions.suffix.separatorBefore !==
                        original.regions.suffix.separatorBefore);

                candidates.set(raw, { parts: next, boundaryChanges });
            }
        }

        if (!candidates.size) {
            return rejected(
                "Correction cannot be represented exactly with the existing Agent fragments. Move the affected source into Raw and retry."
            );
        }

        const ordered = [...candidates.values()].sort((a, b) =>
            a.boundaryChanges - b.boundaryChanges
        );

        const best = ordered[0];

        if (ordered.length > 1 &&
            ordered[1].boundaryChanges === best.boundaryChanges) {
            return rejected(
                "Correction has an ambiguous editor boundary representation. Adjust the Agent fragments and retry."
            );
        }

        return {
            ok: true,
            changed: true,
            parts: best.parts,
            source: proposedSource
        };
    }

    function createCoordinator({
        getParts,
        captureRevision,
        matchesRevision,
        applyRaw
    }) {
        for (const callback of [
            getParts, captureRevision, matchesRevision, applyRaw
        ]) {
            if (typeof callback !== "function") {
                throw new TypeError("Missing Hotfix publication callback.");
            }
        }

        const captures = new WeakSet();

        function capture() {
            const parts = Object.freeze(copyParts(getParts()));
            const revision = captureRevision();

            const captured = Object.freeze({
                parts,
                source: projectSources(parts).source,
                revision
            });

            captures.add(captured);

            return captured;
        }

        function matchesCapture(captured) {
            if (!captures.has(captured)) return false;

            if (!matchesRevision(captured.revision)) return false;

            const current = copyParts(getParts());

            return equalParts(current, captured.parts);
        }

        function publish(captured, proposedSource) {
            if (!matchesCapture(captured)) {
                return rejected(
                    "Agent document or fragment arrangement changed during Hotfix. Document was not modified."
                );
            }

            const planned = planPublication(captured.parts, proposedSource);

            if (!planned.ok || !planned.changed) return planned;

            // Revalidate immediately before the single synchronous
            // editor publication. No asynchronous work is allowed here.
            if (!matchesCapture(captured)) {
                return rejected(
                    "Agent document changed before Hotfix publication. Document was not modified."
                );
            }

            const applied = applyRaw(planned.parts.raw, captured.revision);

            if (!applied || typeof applied.ok !== "boolean") {
                throw new Error("Invalid Agent editor publication result.");
            }

            if (!applied.ok) {
                return rejected(applied.error ?? "Agent editor rejected publication.");
            }

            if (!applied.changed) {
                throw new Error("Expected an actual Agent editor modification.");
            }

            return planned;
        }

        return Object.freeze({ capture, matchesCapture, publish });
    }

    const api = { planPublication, createCoordinator };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.HotfixPublication = api;
    }
})();