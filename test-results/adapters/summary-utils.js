function parseCount(value) {
    if (!/^\d+$/.test(String(value))) return null;

    const count = Number(value);

    return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function parseDuration(value) {
    const source = String(value).trim();

    if (!source || source.startsWith("<")) return null;

    const units = {
        ms: 1,
        s: 1000,
        m: 60000,
        h: 3600000
    };

    let remaining = source;
    let duration = 0;
    const seen = new Set();

    while (remaining.length) {
        const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)(?![a-z])/i.exec(remaining);

        if (!match) return null;

        const unit = match[2].toLowerCase();

        if (seen.has(unit)) return null;

        seen.add(unit);

        duration += Number(match[1]) * units[unit];
        remaining = remaining.slice(match[0].length).trimStart();
    }

    return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

function terminationFrom(context = {}) {
    if (context.interrupted || context.signal === "stopped") return "interrupted";
    if (context.signal) return "signal";
    if (context.exitCode !== undefined && context.exitCode !== null && context.exitCode !== 0) {
        return "nonzero-exit";
    }

    return null;
}

function createSummaryEmitter(emit) {
    let lastSignature = null;

    return {
        publish(result) {
            const signature = JSON.stringify(result);

            if (signature === lastSignature) return;

            lastSignature = signature;
            emit(result);
        },

        boundary() {
            lastSignature = null;
        }
    };
}

module.exports = {
    parseCount, parseDuration, terminationFrom, createSummaryEmitter
};