(() => {
    function createSkillBrowser(document, api, { model, getTarget, setAttachments }) {
        const stylesheet = document.createElement("link");
        stylesheet.rel = "stylesheet";
        stylesheet.href = "skill-browser.css";
        document.head.append(stylesheet);

        function element(tag, id = "", text = "") {
            const node = document.createElement(tag);
            if (id) node.id = id;
            node.textContent = text;
            return node;
        }

        function button(label, action, id = "") {
            const node = element("button", id, label);
            node.type = "button";
            node.addEventListener("click", action);
            return node;
        }

        const dialog = element("dialog", "skillBrowser");
        dialog.setAttribute("aria-labelledby", "skillBrowserTitle");

        const title = element("h2", "skillBrowserTitle", "Skills");
        const description = element("p", "", "Attach local guidance to this completed execution. Original output remains unchanged. Copy includes attached context.");
        const status = element("div", "skillBrowserStatus");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");

        const body = element("fieldset", "skillBrowserBody");
        const attached = element("div", "skillBrowserAttached");
        const rows = element("div", "skillBrowserRows");
        const searchForm = element("form", "skillBrowserSearch");
        const query = element("input", "skillBrowserQuery");
        query.type = "search";
        query.placeholder = "Search skill IDs and descriptions...";
        query.maxLength = 256;
        query.setAttribute("aria-label", "Search skills");

        const search = element("button", "skillBrowserSearchButton", "Search");
        search.type = "submit";
        searchForm.append(query, search);

        const paging = element("div", "skillBrowserPaging");
        const pageLabel = element("span", "skillBrowserPageLabel");
        const previous = button("Previous", () => void load(appliedQuery, Math.max(0, page.offset - page.limit)), "skillBrowserPrevious");
        const next = button("Next", () => void load(appliedQuery, page.nextOffset), "skillBrowserNext");
        previous.disabled = next.disabled = true;
        paging.append(pageLabel, previous, next);

        const preview = element("section", "skillBrowserPreview");
        const previewTitle = element("h3", "skillBrowserPreviewTitle");
        const previewTools = element("p", "skillBrowserPreviewTools");
        const previewText = element("textarea", "skillBrowserPreviewText");
        previewText.readOnly = true;
        previewText.spellcheck = false;
        previewText.wrap = "soft";
        previewText.setAttribute("aria-label", "Selected skill document");

        const attach = button("Attach", attachSelected, "skillBrowserAttach");
        preview.append(previewTitle, previewTools, previewText, attach);
        preview.hidden = true;

        const close = button("Close", () => dialog.close(), "skillBrowserClose");

        body.append(element("h3", "", "Attached to this output"), attached,
            element("h3", "", "Discover skills"), searchForm, rows, paging, preview);
        dialog.append(title, description, body, status, close);
        document.body.append(dialog);

        let session = null;
        let busy = false;
        let page = null;
        let appliedQuery = "";
        let selected = null;

        function setStatus(message, state = "ready") {
            status.textContent = message;
            status.dataset.state = state;
        }

        function requireTarget(expected = session) {
            const target = getTarget();
            if (!dialog.open || !expected || session !== expected || !target || target.id !== expected.id) {
                throw new Error("The displayed execution changed. Reopen Skills.");
            }
            return target;
        }

        function describeAssociatedTools(value) {
            if (!value) return "";
            if (!value.complete) return "Associated-tool discovery incomplete; check the Extensions Menu.";
            if (!value.total) return "";

            const labels = value.entries.map(entry => `${entry.id ?? "Invalid candidate"} (${entry.status})`);
            if (value.omitted) labels.push(`${value.omitted} more`);
            return `Associated tools: ${labels.join(", ")}. Discovery only; verify approval and availability separately.`;
        }

        function clearPreview() {
            selected = null;
            preview.hidden = true;
            previewText.value = "";
            previewTitle.textContent = "";
            previewTools.textContent = "";
        }

        function presentDocument(document, retained = false) {
            const target = requireTarget();
            selected = model.snapshot([document])[0];
            const replacing = target.attachments.some(item => item.id === selected.id);

            previewTitle.textContent = `${selected.id} · LOD${selected.lod}${retained ? " · Attached version" : ""}`;
            const toolSummary = describeAssociatedTools(selected.associatedTools);
            previewTools.textContent = (retained && toolSummary ? "Recorded at retrieval: " : "") + toolSummary;
            previewText.value = selected.content;
            previewText.setSelectionRange(0, 0);
            previewText.scrollTop = previewText.scrollLeft = 0;
            attach.hidden = retained;
            attach.textContent = `${replacing ? "Replace" : "Attach"} ${selected.id} · LOD${selected.lod}`;
            preview.hidden = false;
        }

        function renderAttachments(target) {
            attached.replaceChildren();

            if (!target.attachments.length) {
                attached.append(element("p", "", "No attached skills."));
                return;
            }

            for (const item of target.attachments) {
                const card = element("div");
                card.className = "skill-browser-attached-row";
                card.dataset.attachedSkill = item.id;

                const label = element("strong", "", `${item.id} · LOD${item.lod}`);
                label.title = `SHA-256: ${item.sha256}`;
                const view = button("View", () => {
                    try {
                        requireTarget();
                        presentDocument(item, true);
                    } catch (error) {
                        setStatus(error.message, "error");
                    }
                });
                view.dataset.skillView = item.id;

                const remove = button("Remove", () => {
                    try {
                        const current = requireTarget();
                        setAttachments(current.id, model.remove(current.attachments, item.id));
                        if (selected?.id === item.id) clearPreview();
                        renderAttachments(requireTarget());
                        setStatus(`Removed ${item.id}.`);
                    } catch (error) {
                        setStatus(error.message, "error");
                    }
                });
                remove.dataset.skillRemove = item.id;

                card.append(label, view, remove);
                attached.append(card);
            }
        }

        async function run(operation, publish, message) {
            if (busy) return;

            const captured = session;

            try {
                requireTarget(captured);
                busy = true;
                body.disabled = true;
                setStatus(message, "loading");

                const response = await operation();

                if (!dialog.open || session !== captured) return;

                requireTarget(captured);

                if (response?.ok !== true) {
                    throw new Error(response?.error || "Skills retrieval failed.");
                }

                publish(response.result);
            } catch (error) {
                if (dialog.open && session === captured) setStatus(error.message, "error");
            } finally {
                busy = false;
                body.disabled = false;
            }
        }

        function renderPage(result, searchText) {
            if (!result || !Array.isArray(result.entries)) throw new Error("Invalid Skills catalog response.");

            page = result;
            appliedQuery = searchText;
            rows.replaceChildren();

            if (!result.complete) {
                for (const diagnostic of result.diagnostics ?? []) {
                    rows.append(element("p", "", diagnostic.message));
                }
                setStatus("Skills discovery is incomplete.", "error");
                return;
            }

            if (!result.entries.length) {
                rows.append(element("p", "", result.status === "missing" ? "The configured Skills folder does not exist." : "No matching skills."));
            }

            for (const entry of result.entries) {
                const card = element("article");
                card.className = "skill-browser-card";
                if (entry.id) card.dataset.skillId = entry.id;

                const name = element("strong", "", entry.id ?? entry.relativePath);
                const label = element("span", "", entry.status === "metadata-ready" ? "Available" : entry.status);
                label.className = "skill-browser-state";
                label.dataset.state = entry.status;
                const text = element("p", "", entry.description ?? entry.error ?? "");
                card.append(name, label, text);
                const toolSummary = describeAssociatedTools(entry.associatedTools);
                if (toolSummary) card.append(element("p", "", toolSummary));

                for (const diagnostic of entry.diagnostics ?? []) {
                    const warning = element("p", "", diagnostic.message);
                    warning.className = "skill-browser-warning";
                    card.append(warning);
                }

                if (entry.id && ["metadata-ready", "description-unavailable"].includes(entry.status)) {
                    const controls = element("div");
                    controls.className = "skill-browser-actions";

                    const lod = element("select");
                    lod.setAttribute("aria-label", `Detail level for ${entry.id}`);

                    for (const [value, label] of [[2, "LOD2 · Compact"], [1, "LOD1 · Intermediate"], [0, "LOD0 · Full"]]) {
                        const option = element("option", "", label);
                        option.value = String(value);
                        lod.append(option);
                    }
                    lod.value = "2";

                    const loadDocument = button("Preview", () => {
                        clearPreview();
                        const level = Number(lod.value);
                        void run(() => api.getSkill({ id: entry.id, lod: level }), document => {
                            if (document?.id !== entry.id || document.lod !== level) {
                                throw new Error("Retrieved skill does not match the selected identity.");
                            }
                            presentDocument(document);
                            setStatus("Review the selected document before attaching it.");
                        }, `Retrieving ${entry.id} · LOD${level}...`);
                    });
                    loadDocument.dataset.skillPreview = entry.id;

                    controls.append(lod, loadDocument);
                    card.append(controls);
                }

                rows.append(card);
            }

            pageLabel.textContent = result.entries.length
                ? `${result.offset + 1}–${result.offset + result.entries.length} of ${result.total}`
                : `0 of ${result.total}`;
            previous.disabled = result.offset === 0;
            next.disabled = result.nextOffset === null;

            setStatus(result.unavailable ? `${result.unavailable} unavailable skill candidates excluded from search.` : "Skills catalog updated.");
        }

        async function load(searchText, offset = 0) {
            if (busy) return;
            clearPreview();
            rows.replaceChildren();
            page = null;
            pageLabel.textContent = "";
            previous.disabled = next.disabled = true;

            const request = { offset, limit: 20 };

            await run(() => searchText
                ? api.searchSkills({ ...request, query: searchText })
                : api.listSkills(request),
            result => renderPage(result, searchText), "Discovering skills...");
        }

        function attachSelected() {
            if (busy || !selected || attach.hidden) return;

            try {
                const target = requireTarget();
                const document = selected;
                setAttachments(target.id, model.add(target.attachments, document));
                renderAttachments(requireTarget());
                presentDocument(document, true);
                setStatus(`Attached ${document.id} · LOD${document.lod}. Copy now includes this context.`, "success");
            } catch (error) {
                setStatus(error.message, "error");
            }
        }

        searchForm.addEventListener("submit", event => {
            event.preventDefault();
            void load(query.value.trim());
        });

        dialog.addEventListener("close", () => {
            if (dialog.open) return;
            session = null;
            page = null;
            attached.replaceChildren();
            rows.replaceChildren();
            clearPreview();
        });

        function open() {
            const target = getTarget();

            if (busy || dialog.open || !target) return false;

            session = { id: target.id };
            query.value = "";
            clearPreview();
            dialog.showModal();
            renderAttachments(target);
            query.focus();
            void load("");

            return true;
        }

        return Object.freeze({ open });
    }

    const api = Object.freeze({ createSkillBrowser });

    if (typeof module === "object" && module.exports) module.exports = api;
    else window.SkillBrowser = api;
})();