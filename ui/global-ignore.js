(() => {
    const $ = id => document.getElementById(id);

    const panel = $("globalIgnorePanel");
    const editor = $("globalIgnoreInput");
    const dirtyIndicator = $("globalIgnoreDirty");
    const status = $("globalIgnoreStatus");
    const reloadButton = $("globalIgnoreReload");
    const saveButton = $("globalIgnoreSave");

    let savedText = "";
    let revision = null;
    let busy = false;

    function isDirty() {
        return revision !== null && editor.value !== savedText;
    }

    function setStatus(message, kind = "") {
        status.textContent = message;
        status.dataset.state = kind;
    }

    function refreshControls() {
        const dirty = isDirty();

        editor.readOnly = busy || revision === null;
        dirtyIndicator.hidden = !dirty;
        reloadButton.disabled = busy;
        saveButton.disabled = busy || revision === null || !dirty;
    }

    function applyConfiguration(result) {
        if (!result?.ok) {
            throw new Error(result?.error || "Unable to access global ignore configuration.");
        }

        editor.value = result.text;
        savedText = editor.value;
        revision = result.revision;

        window.LineEditor.refresh(editor);
    }

    async function load(confirmDiscard = false) {
        if (busy) return;

        if (confirmDiscard && isDirty() && !window.confirm("Discard unsaved global ignore rules and reload from disk?")) {
            return;
        }

        busy = true;
        refreshControls();
        setStatus("Loading...");

        try {
            applyConfiguration(await window.copyTerminal.loadGlobalIgnore());
            setStatus("Loaded default.gitignore", "success");
        } catch (error) {
            setStatus(`Load failed: ${error.message}`, "error");
        } finally {
            busy = false;
            refreshControls();
        }
    }

    async function save() {
        if (busy || !isDirty()) return;

        const text = editor.value;
        const expectedRevision = revision;

        busy = true;
        refreshControls();
        setStatus("Saving...");

        try {
            applyConfiguration(await window.copyTerminal.saveGlobalIgnore(text, expectedRevision));
            setStatus("Saved · applies to subsequent tree/search calls", "success");
        } catch (error) {
            setStatus(`Save failed: ${error.message}`, "error");
        } finally {
            busy = false;
            refreshControls();
        }
    }

    editor.addEventListener("input", () => {
        refreshControls();

        if (revision !== null) {
            setStatus(isDirty() ? "Unsaved changes" : "No unsaved changes");
        }
    });

    editor.addEventListener("keydown", event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            void save();
        }
    });

    panel.addEventListener("toggle", () => {
        if (panel.open) window.LineEditor.refresh(editor);
    });

    reloadButton.addEventListener("click", () => void load(true));
    saveButton.addEventListener("click", () => void save());

    refreshControls();
    void load();
})();