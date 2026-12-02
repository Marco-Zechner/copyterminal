(() => {
    const $ = id => document.getElementById(id);
    const dialog = $("duplicateExecutionDialog");
    const cancelButton = $("duplicateExecutionCancel");
    const confirmButton = $("duplicateExecutionConfirm");
    const matchesContainer = $("duplicateExecutionMatches");

    let pending = null;
    let approved = false;

    function displayMode(mode) {
        return mode === "hotfix" ? "Hotfix" : mode === "agent" ? "Agent" : "Shell";
    }

    function displayRoot(cwd, mode) {
        if (mode === "hotfix") return "Target: agent-input";

        return typeof cwd === "string" && cwd.length
            ? cwd : "(default working directory)";
    }

    function displayTime(timestamp) {
        const date = new Date(timestamp);

        return Number.isFinite(date.getTime())
            ? date.toLocaleString() : "Unknown time";
    }

    function createElement(tag, className, value) {
        const element = document.createElement(tag);

        element.className = className;

        if (value !== undefined) element.textContent = String(value);

        return element;
    }

    function renderMatches(matches) {
        const rows = matches.map(match => {
            const row = createElement("div", "duplicate-match");
            const heading = createElement("div", "duplicate-match-heading");
            const title = createElement("span", "duplicate-match-title",
                `${displayMode(match.mode)} · ${match.mode === "hotfix" ? "Fix" : "Run"} #${match.id}`);
            const status = createElement("span", "duplicate-match-status", match.status);
            const time = createElement("div", "duplicate-match-time", displayTime(match.startedAt));
            const root = createElement("div", "duplicate-match-root", displayRoot(match.cwd, match.mode));

            row.dataset.historyId = String(match.id);
            status.dataset.state = match.status;
            root.title = root.textContent;

            heading.append(title, status);
            row.append(heading, time, root);

            return row;
        });

        matchesContainer.replaceChildren(...rows);
        matchesContainer.scrollTop = 0;
    }

    function cancel() {
        if (!pending || !dialog.open) return;

        approved = false;
        dialog.close("cancel");
    }

    cancelButton.addEventListener("click", cancel);

    confirmButton.addEventListener("click", () => {
        if (!pending || !dialog.open) return;

        approved = true;
        dialog.close("run-again");
    });

    dialog.addEventListener("cancel", event => {
        event.preventDefault();
        cancel();
    });

    dialog.addEventListener("close", () => {
        if (!pending) return;

        const resolve = pending;
        const confirmed = approved && dialog.returnValue === "run-again";

        pending = null;
        approved = false;

        resolve(confirmed);
    });

    // A click outside the dialog is a cancellation, never an approval.
    dialog.addEventListener("click", event => {
        if (event.target !== dialog) return;

        const rect = dialog.getBoundingClientRect();

        if (event.clientX < rect.left || event.clientX > rect.right
            || event.clientY < rect.top || event.clientY > rect.bottom) {
            cancel();
        }
    });

    function confirm({ mode, cwd, matches }) {
        // Fail closed rather than allowing a second overlapping attempt.
        if (pending || dialog.open) return Promise.resolve(false);

        if (!Array.isArray(matches) || !matches.length) {
            return Promise.resolve(false);
        }

        const count = matches.length;

        const attempts = `${count} ${count === 1 ? "time" : "times"}`;

        $("duplicateExecutionMessage").textContent = mode === "hotfix"
            ? `These exact Hotfix instructions have already been attempted against the same Agent document ${attempts} in retained history.`
            : `This exact ${displayMode(mode)} input has already been executed ${attempts} in retained history.`;

        const hotfix = mode === "hotfix";
        const root = $("duplicateExecutionRoot");

        $("duplicateExecutionTitle").textContent = hotfix
            ? "Duplicate Hotfix" : "Duplicate execution";

        dialog.querySelector(".duplicate-current-root span").textContent = hotfix
            ? "Document target" : "Current root folder";

        dialog.querySelector(".duplicate-history-label").textContent = hotfix
            ? "Matching previous correction attempts" : "Matching previous executions";

        $("duplicateExecutionWarning").textContent = hotfix
            ? "Applying the correction again may change the Agent document. Agent input will not be executed."
            : "Running again may repeat file changes or other side effects.";

        confirmButton.textContent = hotfix ? "Fix again" : "Run again";

        root.textContent = displayRoot(cwd, mode);
        root.title = root.textContent;

        renderMatches(matches);

        return new Promise((resolve, reject) => {
            pending = resolve;
            approved = false;
            dialog.returnValue = "";

            try {
                dialog.showModal();
                cancelButton.focus({ preventScroll: true });
            } catch (error) {
                pending = null;
                approved = false;

                if (dialog.open) dialog.close("cancel");

                reject(error);
            }
        });
    }

    window.DuplicateExecutionDialog = Object.freeze({
        confirm,
        isOpen: () => dialog.open
    });
})();