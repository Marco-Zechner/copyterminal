const { createTestResultDetector } = require("./detector");

function createTestResultCapture(options = {}) {
    let detector = null;
    let error = null;
    let finished = false;
    let finalResult = null;

    function push(text, source = "stdout") {
        if (finished || error || !text) return;

        try {
            detector ??= createTestResultDetector(options);
            detector.push(text, source);
        } catch (failure) {
            error = failure?.message ?? String(failure);
            detector = null;
        }
    }

    function finish(context = {}) {
        if (finished) return finalResult;

        finished = true;

        if (detector && !error) {
            try {
                const detected = detector.finish(context);

                if (detected.results.length || detected.droppedResults) {
                    finalResult = detected;
                }
            } catch (failure) {
                error = failure?.message ?? String(failure);
            }
        }

        detector = null;

        if (error) {
            finalResult = {
                results: [],
                droppedResults: 0,
                error
            };
        }

        return finalResult;
    }

    return Object.freeze({ push, finish });
}

module.exports = { createTestResultCapture };