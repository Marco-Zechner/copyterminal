(() => {
    function create({ wrapper, textarea, gutter, numbers }) {
        const { getDecorationRuns, getDiagnosticRows } = window.DiagnosticProjection;

        wrapper.classList.add("diagnostics-enabled");

        // The gutter now contains interactive diagnostic markers.
        // Keep only the ordinary line numbers hidden from accessibility.
        gutter.removeAttribute("aria-hidden");
        numbers.setAttribute("aria-hidden", "true");

        const rail = document.createElement("div");
        rail.className = "line-editor-diagnostic-rail";
        gutter.append(rail);

        const layer = document.createElement("div");
        layer.className = "line-editor-diagnostic-layer";
        layer.setAttribute("aria-hidden", "true");
        layer.hidden = true;

        const content = document.createElement("pre");
        content.className = "line-editor-diagnostic-content";
        layer.append(content);

        wrapper.append(layer);

        let expectedText = null;
        let signature = "";
        let currentDiagnostics = [];

        function syncScroll() {
            rail.style.transform = `translateY(${-textarea.scrollTop}px)`;
            content.style.transform =
                `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`;
        }

        function clear() {
            if (expectedText === null && layer.hidden) return;

            expectedText = null;
            signature = "";
            currentDiagnostics = [];

            layer.hidden = true;
            content.replaceChildren();
            rail.replaceChildren();
        }

        function update() {
            if (expectedText !== null && textarea.value !== expectedText) {
                clear();
            }

            syncScroll();
        }

        function paint(text, diagnostics) {
            const fragment = document.createDocumentFragment();

            for (const run of getDecorationRuns(text, diagnostics)) {
                if (!run.severity) {
                    fragment.append(document.createTextNode(run.text));
                    continue;
                }

                const span = document.createElement("span");

                span.className = run.point
                    ? "diagnostic-point"
                    : "diagnostic-range";

                span.dataset.severity = run.severity;
                span.textContent = run.text;

                fragment.append(span);
            }

            content.replaceChildren(fragment);

            const buttons = [];

            for (const row of getDiagnosticRows(text, diagnostics)) {
                const button = document.createElement("button");

                button.type = "button";
                button.className = "diagnostic-gutter-marker";
                button.dataset.severity = row.severity;
                button.dataset.row = String(row.row);
                button.style.top = `${12 + row.row * 21}px`;

                const ordered = [...row.diagnostics].sort((a, b) =>
                    Number(b.severity === "error") - Number(a.severity === "error"));

                const details = ordered.map(item =>
                    `${item.severity === "error" ? "Error" : "Warning"}: ${item.message}`
                ).join("\n");

                button.title = details;
                button.setAttribute("aria-label", details);

                button.addEventListener("click", () => {
                    if (expectedText !== textarea.value) {
                        clear();
                        return;
                    }

                    const first = ordered[0];

                    textarea.focus({ preventScroll: true });
                    textarea.setSelectionRange(first.start, first.end);
                });

                buttons.push(button);
            }

            rail.replaceChildren(...buttons);

            layer.hidden = false;
            syncScroll();
        }

        function setDiagnostics(text, diagnostics = []) {
            if (typeof text !== "string" || text !== textarea.value
                || !Array.isArray(diagnostics) || !diagnostics.length) {
                clear();
                return;
            }

            const nextSignature = JSON.stringify(diagnostics);

            if (expectedText === text && signature === nextSignature) return;

            expectedText = text;
            signature = nextSignature;
            currentDiagnostics = diagnostics;

            paint(expectedText, currentDiagnostics);
        }

        return Object.freeze({ setDiagnostics, syncScroll, update, clear });
    }

    window.DiagnosticDecoration = Object.freeze({ create });
})();