(() => {
    const $ = id => document.getElementById(id);

    const panel = $("allowedRootsPanel");
    const permanentList = $("permanentAllowedRoots");
    const temporaryList = $("temporaryAllowedRoots");
    const addButton = $("addPermanentAllowedRoot");
    const reloadButton = $("reloadAllowedRoots");
    const status = $("allowedRootsStatus");
    const rootInput = $("rootFolder");

    let busy = false;
    let loaded = false;
    let refreshRequested = false;

    function setStatus(message, kind = "") {
        status.textContent = message;
        status.dataset.state = kind;
    }

    function refreshControls() {
        addButton.disabled = busy || !loaded;
        reloadButton.disabled = busy;

        for (const button of panel.querySelectorAll(".allowed-roots-remove")) {
            button.disabled = busy || !loaded;
        }
    }

    function renderList(container, roots, scope) {
        const elements = [];

        for (const directory of roots) {
            const row = document.createElement("div");
            row.className = "allowed-roots-entry";
            row.setAttribute("role", "listitem");

            const label = document.createElement("span");
            label.className = "allowed-roots-path";
            label.textContent = directory;
            label.title = directory;

            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "allowed-roots-remove danger";
            remove.textContent = "Remove";
            remove.title = `Revoke ${scope} authorization: ${directory}`;
            remove.setAttribute("aria-label", remove.title);

            remove.addEventListener("click", () => {
                void perform(
                    () => window.copyTerminal.removeAllowedRoot(scope, directory),
                    "Permission revoked."
                );
            });

            row.append(label, remove);
            elements.push(row);
        }

        if (!elements.length) {
            const empty = document.createElement("div");
            empty.className = "allowed-roots-empty";
            empty.textContent = "No authorized directories.";
            elements.push(empty);
        }

        container.replaceChildren(...elements);
    }

    function apply(result) {
        if (!result?.ok) {
            throw new Error(result?.error || "Unable to access allowed roots.");
        }

        for (const roots of [result.permanent, result.temporary]) {
            if (!Array.isArray(roots) || roots.some(root => typeof root !== "string")) {
                throw new Error("Invalid allowed roots response.");
            }
        }

        renderList(permanentList, result.permanent, "permanent");
        renderList(temporaryList, result.temporary, "temporary");

        loaded = true;
    }

    async function perform(action, message) {
        if (busy) return;

        busy = true;
        refreshControls();
        setStatus("Updating permissions...");

        try {
            const result = await action();

            apply(result);

            setStatus(result.cancelled ? "Selection cancelled." : message,
                result.cancelled ? "" : "success");
        } catch (error) {
            // Do not present possibly stale permissions as authoritative.
            loaded = false;
            permanentList.replaceChildren();
            temporaryList.replaceChildren();

            setStatus(`Permission operation failed: ${error.message}. Reload to retry.`, "error");
        } finally {
            busy = false;
            refreshControls();

            if (refreshRequested) {
                refreshRequested = false;

                if (panel.open) void reload();
            }
        }
    }

    function reload() {
        if (busy) {
            refreshRequested = true;
            return;
        }

        return perform(
            () => window.copyTerminal.loadAllowedRoots(),
            "Permissions loaded."
        );
    }

    addButton.addEventListener("click", () => {
        void perform(
            () => window.copyTerminal.addPermanentAllowedRoot(),
            "Permanent root authorized."
        );
    });

    reloadButton.addEventListener("click", () => void reload());

    panel.addEventListener("toggle", () => {
        if (panel.open) void reload();
    });

    window.addEventListener("focus", () => {
        if (panel.open && !busy) void reload();
    });

    rootInput.addEventListener("copyterminal-root-changed", () => {
        if (panel.open) void reload();
    });

    refreshControls();
})();