(() => {
    function copyPair(pair) {
        if (typeof pair?.prefix !== "string" || typeof pair?.suffix !== "string") {
            throw new TypeError("Fragment pair must contain prefix and suffix text.");
        }

        return { prefix: pair.prefix, suffix: pair.suffix };
    }

    function equalPairs(a, b) {
        return a.prefix === b.prefix && a.suffix === b.suffix;
    }

    function create() {
        const independent = {
            shell: { prefix: "", suffix: "" },
            agent: { prefix: "", suffix: "" }
        };

        let shared = null;
        let revision = 0;

        function validateMode(mode) {
            if (mode !== "shell" && mode !== "agent") {
                throw new Error(`Invalid fragment mode: ${mode}`);
            }
        }

        function get(mode) {
            validateMode(mode);
            return copyPair(shared ?? independent[mode]);
        }

        function set(mode, pair) {
            validateMode(mode);

            const next = copyPair(pair);
            const previous = shared ?? independent[mode];

            if (equalPairs(previous, next)) return;

            if (shared !== null) shared = next;
            else independent[mode] = next;

            revision++;
        }

        function isShared() {
            return shared !== null;
        }

        function hasConflict() {
            return !equalPairs(independent.shell, independent.agent);
        }

        function setShared(mode, enabled) {
            validateMode(mode);

            if (typeof enabled !== "boolean") {
                throw new TypeError("Sharing setting must be boolean.");
            }

            if (enabled === isShared()) return get(mode);

            revision++;

            if (enabled) {
                // Keep both independent values parked while sharing.
                shared = copyPair(independent[mode]);
            } else {
                const current = copyPair(shared);

                if (hasConflict()) {
                    // Keep the shared value in the active mode and restore
                    // the inactive mode's parked value.
                    independent[mode] = current;
                } else {
                    // No conflicting parked values need restoration.
                    independent.shell = copyPair(current);
                    independent.agent = copyPair(current);
                }

                shared = null;
            }

            return get(mode);
        }

        return {
            get, set, isShared, hasConflict, setShared,
            getRevision: () => revision
        };
    }

    const api = { create };

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.FragmentState = api;
})();