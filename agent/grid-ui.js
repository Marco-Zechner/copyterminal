(() => {
    const CELL_WIDTH = 134;
    const CELL_GAP = 6;

    function columnCount(width) {
        return Math.max(1, Math.floor((width + CELL_GAP) / (CELL_WIDTH + CELL_GAP)));
    }

    function navigationTarget(index, key, columns, count) {
        if (count < 1) return -1;

        let next;

        switch (key) {
            case "ArrowLeft": next = index - 1; break;
            case "ArrowRight": next = index + 1; break;
            case "ArrowUp": next = index - columns; break;
            case "ArrowDown": next = index + columns; break;
            case "Home": next = 0; break;
            case "End": next = count - 1; break;
            default: return null;
        }

        return Math.max(0, Math.min(count - 1, next));
    }

    function createElement(tag, className, text) {
        const element = document.createElement(tag);

        element.className = className;

        if (text !== undefined) element.textContent = text;

        return element;
    }

    function create({ records, initialSelection = 0, initialShare = 43, getForm, onSelection, onShare }) {
        const root = createElement("div", "agent-grid-layout");
        const viewport = createElement("div", "agent-grid-viewport");
        const sequence = createElement("div", "agent-grid-sequence");
        const editor = createElement("div", "agent-grid-editor");
        const editorHeader = createElement("div", "agent-grid-editor-heading");
        const editorBody = createElement("div", "agent-grid-editor-body");

        const divider = createElement("div", "agent-grid-divider splitter splitter-horizontal");

        divider.tabIndex = 0;
        divider.title = "Resize Grid and module editor";
        divider.setAttribute("role", "separator");
        divider.setAttribute("aria-orientation", "horizontal");
        divider.setAttribute("aria-label", divider.title);
        divider.setAttribute("aria-valuemin", "15");
        divider.setAttribute("aria-valuemax", "85");

        viewport.append(sequence);
        editor.append(editorHeader, editorBody);
        root.append(viewport, divider, editor);

        sequence.setAttribute("role", "group");
        sequence.setAttribute("aria-label", "Agent module sequence");

        let selected = -1;
        let columns = 0;
        let expandedContent = null;
        let originalHidden = false;
        let disposed = false;
        let share = 43;
        let drag = null;

        function setShare(value) {
            if (disposed || !Number.isFinite(value)) return;

            share = Math.max(15, Math.min(85, value));

            root.style.setProperty("--agent-grid-top", `${share}fr`);
            root.style.setProperty("--agent-grid-bottom", `${100 - share}fr`);

            divider.setAttribute("aria-valuenow", String(Math.round(share)));

            onShare?.(share);
        }

        setShare(initialShare);

        divider.addEventListener("keydown", event => {
            const step = event.shiftKey ? 10 : 5;
            let next;

            switch (event.key) {
                case "ArrowUp": next = share - step; break;
                case "ArrowDown": next = share + step; break;
                case "Home": next = 15; break;
                case "End": next = 85; break;
                default: return;
            }

            event.preventDefault();
            setShare(next);
        });

        divider.addEventListener("pointerdown", event => {
            if (event.button !== 0 || drag) return;

            const available = root.clientHeight - divider.offsetHeight;

            if (available <= 0) return;

            event.preventDefault();

            drag = {
                pointerId: event.pointerId,
                startY: event.clientY,
                share,
                available
            };

            divider.setPointerCapture(event.pointerId);
            divider.classList.add("dragging");
        });

        divider.addEventListener("pointermove", event => {
            if (!drag || drag.pointerId !== event.pointerId) return;

            setShare(drag.share + (event.clientY - drag.startY) / drag.available * 100);
        });

        function finishDrag(event) {
            if (!drag || drag.pointerId !== event.pointerId) return;

            const { pointerId } = drag;

            drag = null;

            divider.classList.remove("dragging");

            if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId);
        }

        for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
            divider.addEventListener(event, finishDrag);
        }

        const cells = records.map((record, index) => {
            const type = record.original.type;
            const cell = createElement("div", "agent-grid-cell");
            const button = createElement("button", "agent-grid-block");
            const position = createElement("span", "agent-grid-position", String(index + 1));
            const label = createElement("span", "agent-grid-type", type);
            const arrow = createElement("span", "agent-grid-arrow", "→");

            button.type = "button";
            button.dataset.moduleIndex = String(index);
            button.dataset.moduleType = type;
            button.dataset.selected = "false";
            button.tabIndex = -1;
            button.title = `Module ${index + 1} of ${records.length}: ${type}`;
            button.setAttribute("aria-pressed", "false");
            arrow.setAttribute("aria-hidden", "true");

            button.append(position, label);
            cell.append(button, arrow);
            sequence.append(cell);

            button.addEventListener("click", () => select(index));

            button.addEventListener("keydown", event => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

                const next = navigationTarget(index, event.key, columns, records.length);

                if (next === null || next < 0) return;

                event.preventDefault();
                select(next, true);
            });

            return { cell, button, arrow };
        });

        function restorePreviousForm() {
            // Hidden containers may report a zero scroll offset. Do not
            // overwrite a remembered position while the input is hidden.
            if (selected >= 0 && editorBody.clientHeight !== 0) {
                records[selected].gridScrollTop = editorBody.scrollTop;
                records[selected].gridScrollLeft = editorBody.scrollLeft;
            }

            if (expandedContent) {
                expandedContent.hidden = originalHidden;
            }

            expandedContent = null;
        }

        function restoreEditorScroll(index) {
            const restore = () => {
                if (disposed || selected !== index) return;

                const record = records[index];

                editorBody.scrollTop = record.gridScrollTop ?? 0;
                editorBody.scrollLeft = record.gridScrollLeft ?? 0;
            };

            // Initial selection can happen before the Grid is attached.
            // Wait for layout only when immediate restoration is impossible.
            if (editorBody.clientHeight === 0 && typeof window.requestAnimationFrame === "function") {
                window.requestAnimationFrame(restore);
            } else {
                restore();
            }
        }

        function updateSelection(index, active) {
            const button = cells[index]?.button;

            if (!button) return;

            button.dataset.selected = String(active);
            button.setAttribute("aria-pressed", String(active));
            button.tabIndex = active ? 0 : -1;
        }

        function select(index, focus = false) {
            if (disposed || !Number.isInteger(index) || index < 0 || index >= records.length) {
                return false;
            }

            if (index !== selected) {
                const form = getForm(records[index]);

                restorePreviousForm();
                updateSelection(selected, false);

                selected = index;

                updateSelection(selected, true);

                expandedContent = form.querySelector(".agent-module-content");

                if (expandedContent) {
                    originalHidden = expandedContent.hidden;
                    expandedContent.hidden = false;
                }

                editorHeader.textContent = `Module ${index + 1} / ${records.length} · ${records[index].original.type}`;

                editorBody.replaceChildren(form);
                restoreEditorScroll(index);

                onSelection?.(selected);
            }

            if (focus) {
                const button = cells[index].button;

                button.focus({ preventScroll: true });
                button.scrollIntoView({ block: "nearest", inline: "nearest" });
            }

            return true;
        }

        function resize() {
            if (disposed) return;

            const nextColumns = columnCount(viewport.clientWidth);

            if (nextColumns === columns) return;

            columns = nextColumns;
            sequence.style.setProperty("--agent-grid-columns", String(columns));

            for (let index = 0; index < cells.length; index++) {
                const { arrow } = cells[index];
                const last = index === cells.length - 1;
                const continuation = !last && (index + 1) % columns === 0;

                arrow.hidden = last;
                arrow.textContent = continuation ? "↴" : "→";
                arrow.dataset.continuation = String(continuation);
                arrow.title = continuation ? "Continue on the next row" : "";
            }
        }

        const observer = typeof window.ResizeObserver === "function"
            ? new window.ResizeObserver(resize) : null;

        observer?.observe(viewport);

        if (records.length) {
            select(Math.max(0, Math.min(records.length - 1, initialSelection)));
        } else {
            editorHeader.textContent = "No module selected";
        }

        resize();

        function destroy() {
            if (disposed) return;

            if (drag) finishDrag({ pointerId: drag.pointerId });

            disposed = true;
            observer?.disconnect();
            restorePreviousForm();
        }

        return Object.freeze({
            element: root, select, resize, destroy,
            getSelection: () => selected,
            getColumns: () => columns,
            getShare: () => share
        });
    }

    window.AgentGridUI = Object.freeze({ create, columnCount, navigationTarget });
})();