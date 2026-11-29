const SHUTDOWN_TIMEOUT_MS = 15000;

function createApplicationShutdown({
    isActive, stop, quit, onWarning = () => {},
    timeoutMs = SHUTDOWN_TIMEOUT_MS,
    schedule = setTimeout, cancel = clearTimeout
}) {
    let pending = false;
    let approved = false;
    let timer = null;

    function clearTimer() {
        if (timer !== null) {
            cancel(timer);
            timer = null;
        }
    }

    function abandon(message) {
        clearTimer();
        pending = false;

        onWarning(message);
    }

    function settled() {
        if (!pending || isActive()) return false;

        clearTimer();

        pending = false;
        approved = true;

        quit();

        return true;
    }

    function request(event) {
        if (approved) return true;

        if (pending) {
            event.preventDefault();
            return false;
        }

        if (!isActive()) return true;

        event.preventDefault();

        pending = true;

        timer = schedule(() => {
            timer = null;

            if (!pending) return;

            if (!isActive()) {
                settled();
                return;
            }

            abandon(
                "The active execution has not finished stopping. " +
                "CopyTerminal remains open to avoid abandoning an active process. " +
                "Wait for execution to finish before closing again."
            );
        }, timeoutMs);

        try {
            const result = stop();

            if (!pending) return false;

            if (!isActive()) {
                settled();
            } else if (result?.ok === false) {
                abandon(
                    "Execution could not be stopped: " +
                    String(result.error ?? "Unknown cancellation error.") +
                    " CopyTerminal remains open."
                );
            }
        } catch (error) {
            if (pending) {
                if (!isActive()) {
                    settled();
                } else {
                    abandon(
                        "Execution cancellation failed: " +
                        String(error?.message ?? error) +
                        " CopyTerminal remains open."
                    );
                }
            }
        }

        return false;
    }

    return Object.freeze({
        request,
        settled,
        isClosing: () => pending || approved,
        isPending: () => pending
    });
}

module.exports = {
    createApplicationShutdown,
    SHUTDOWN_TIMEOUT_MS
};