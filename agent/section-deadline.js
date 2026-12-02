const { performance } = require("node:perf_hooks");

const MAX_SECTION_PAUSE_MS = 15 * 60 * 1000;

function createSectionDeadline(timeout, {
    now = () => performance.now(),
    maxPauseMs = MAX_SECTION_PAUSE_MS
} = {}) {
    if (timeout !== null && (!Number.isSafeInteger(timeout) || timeout < 1)) {
        throw new TypeError("Invalid section timeout.");
    }

    if (!Number.isSafeInteger(maxPauseMs) || maxPauseMs < 0) {
        throw new TypeError("Invalid section pause allowance.");
    }

    const finite = timeout !== null;

    let deadline = finite ? now() + timeout : Infinity;
    let allowance = finite ? maxPauseMs : 0;
    let pausedAt = null;

    function update(time) {
        if (pausedAt !== null && time - pausedAt >= allowance) {
            deadline += allowance;
            allowance = 0;
            pausedAt = null;
        }
    }

    function snapshotAt(time) {
        update(time);

        const paused = pausedAt !== null;
        const elapsed = paused ? time - pausedAt : 0;

        return {
            finite,
            paused,
            remainingMs: Math.max(0, deadline + elapsed - time),
            pauseRemainingMs: Math.max(0, allowance - elapsed)
        };
    }

    function snapshot() {
        return snapshotAt(now());
    }

    function pause() {
        const time = now();
        const state = snapshotAt(time);

        if (!finite || state.paused || state.remainingMs <= 0 ||
            state.pauseRemainingMs <= 0) {
            return false;
        }

        pausedAt = time;

        return true;
    }

    function resume() {
        const time = now();

        update(time);

        if (pausedAt === null) return false;

        const elapsed = time - pausedAt;

        deadline += elapsed;
        allowance -= elapsed;
        pausedAt = null;

        return true;
    }

    function remainingTime() {
        return snapshot().remainingMs;
    }

    function nextCheckDelay() {
        const state = snapshot();

        return state.paused ? state.pauseRemainingMs : state.remainingMs;
    }

    return Object.freeze({
        snapshot,
        pause,
        resume,
        remainingTime,
        nextCheckDelay,

        get deadline() {
            const time = now();

            update(time);

            return deadline + (pausedAt === null ? 0 : time - pausedAt);
        }
    });
}

module.exports = { createSectionDeadline, MAX_SECTION_PAUSE_MS };