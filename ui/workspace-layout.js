(() => {
    const $ = id => document.getElementById(id);
    const workspace = $("workspace");
    const RAIL = 40, HANDLE = 6, CENTER_MIN = 90, FOLD = 28, EDITOR_MIN = 60;
    const panels = ["menuPanel", "inputPanel", "outputPanel", "historyShell"].map($);
    const splitters = ["menuSplitter", "mainSplitter", "historySplitter"].map($);
    let widths = null;
    let available = 0;

    function usableWidth() {
        return Math.max(RAIL * panels.length, workspace.clientWidth - HANDLE * splitters.length);
    }

    function resizeWidths() {
        const next = usableWidth();
        if (!widths) {
            const middle = (next - 2 * RAIL) / 2;
            widths = [RAIL, middle, middle, RAIL];
        } else if (next !== available) {
            const extra = Math.max(0, available - 4 * RAIL);
            const nextExtra = next - 4 * RAIL;
            widths = extra > 0
                ? widths.map(width => RAIL + (width - RAIL) / extra * nextExtra)
                : [RAIL, RAIL + nextExtra / 2, RAIL + nextExtra / 2, RAIL];
        }
        available = next;
    }

    function renderWidths() {
        workspace.style.gridTemplateColumns = widths.map(width => `${width}px`).join(` ${HANDLE}px `);
        panels.forEach((panel, i) => {
            panel.dataset.collapsed = String(widths[i] <= RAIL + 0.01);
        });
        splitters.forEach((handle, i) => {
            handle.setAttribute("aria-valuemin", String(RAIL * (i + 1)));
            handle.setAttribute("aria-valuemax", String(Math.round(available - RAIL * (panels.length - i - 1))));
            handle.setAttribute("aria-valuenow", String(Math.round(widths.slice(0, i + 1).reduce((a, b) => a + b, 0))));
        });
    }

    // A splitter grows its adjacent panel by taking space from the other side,
    // continuing past a neighbour once it reaches its 40 px rail.
    function moveBoundary(snapshot, index, delta) {
        const result = snapshot.slice();
        const direction = delta >= 0 ? 1 : -1;
        const receiver = direction > 0 ? index : index + 1;
        let remaining = Math.abs(delta);
        for (let i = receiver + direction; i >= 0 && i < result.length && remaining > 0; i += direction) {
            const taken = Math.min(remaining, Math.max(0, result[i] - RAIL));
            result[i] -= taken;
            result[receiver] += taken;
            remaining -= taken;
        }
        return result;
    }

    function drag(handle, axis, snapshot, onMove) {
        handle.addEventListener("pointerdown", event => {
            if (event.button !== 0) return;
            event.preventDefault();
            const initial = snapshot();
            const start = axis === "x" ? event.clientX : event.clientY;
            handle.setPointerCapture(event.pointerId);
            handle.classList.add("dragging");
            document.body.classList.add(axis === "x" ? "dragging-columns" : "dragging-rows");
            const move = e => {
                if (e.pointerId !== event.pointerId) return;
                onMove(initial, (axis === "x" ? e.clientX : e.clientY) - start);
            };
            const finish = e => {
                if (e.pointerId !== event.pointerId) return;
                handle.removeEventListener("pointermove", move);
                handle.removeEventListener("pointerup", finish);
                handle.removeEventListener("pointercancel", finish);
                handle.removeEventListener("lostpointercapture", finish);
                handle.classList.remove("dragging");
                document.body.classList.remove("dragging-columns", "dragging-rows");
                if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
            };
            handle.addEventListener("pointermove", move);
            handle.addEventListener("pointerup", finish);
            handle.addEventListener("pointercancel", finish);
            handle.addEventListener("lostpointercapture", finish);
        });
    }

    splitters.forEach((handle, index) => {
        handle.tabIndex = 0;
        handle.setAttribute("role", "separator");
        handle.setAttribute("aria-orientation", "vertical");
        handle.setAttribute("aria-label", `Resize ${["Menu and Input", "Input and Output", "Output and History"][index]}`);
        drag(handle, "x", () => widths.slice(), (snapshot, delta) => {
            widths = moveBoundary(snapshot, index, delta);
            renderWidths();
        });
        handle.addEventListener("keydown", event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const delta = event.key === "Home" ? -available : event.key === "End" ? available : (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 50 : 10);
            widths = moveBoundary(widths, index, delta);
            renderWidths();
        });
    });

    function createStack(paneId, topId, topHandleId, bottomId, bottomHandleId, initialHeight) {
        const pane = $(paneId);
        const blocks = [$(topId), $(bottomId)];
        const handles = [$(topHandleId), $(bottomHandleId)];
        const desired = [initialHeight, initialHeight];
        const folded = [true, true];
        const visible = i => !blocks[i].hidden;

        function availableForFixed() {
            const handleSpace = handles.reduce((sum, h, i) => sum + (visible(i) && !folded[i] && !h.hidden ? HANDLE : 0), 0);
            return Math.max(0, pane.clientHeight - CENTER_MIN - handleSpace);
        }

        function render() {
            const active = [0, 1].filter(visible);
            const minimum = i => folded[i] ? FOLD : EDITOR_MIN;
            const target = i => folded[i] ? FOLD : Math.max(EDITOR_MIN, desired[i]);
            const minTotal = active.reduce((sum, i) => sum + minimum(i), 0);
            const extra = active.reduce((sum, i) => sum + target(i) - minimum(i), 0);
            const factor = extra ? Math.min(1, Math.max(0, availableForFixed() - minTotal) / extra) : 0;
            for (const i of [0, 1]) {
                blocks[i].dataset.collapsed = String(folded[i]);
                handles[i].classList.toggle("is-folded", folded[i]);
                blocks[i].style.flexBasis = `${minimum(i) + (target(i) - minimum(i)) * factor}px`;
                blocks[i].querySelector(".stack-block-title").setAttribute("aria-expanded", String(!folded[i]));
            }
        }

        blocks.forEach((block, i) => {
            const title = block.querySelector(".stack-block-title");
            title.setAttribute("role", "button");
            title.tabIndex = 0;
            title.setAttribute("aria-controls", block.querySelector("textarea").id);
            const toggle = () => { folded[i] = !folded[i]; render(); };
            title.addEventListener("click", toggle);
            title.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
            });
            const handle = handles[i];
            const other = 1 - i;
            const adjust = (start, delta) => {
                const otherHeight = visible(other) ? blocks[other].getBoundingClientRect().height : 0;
                const maximum = Math.max(EDITOR_MIN, availableForFixed() - otherHeight);
                desired[i] = Math.max(EDITOR_MIN, Math.min(maximum, start + (i === 0 ? delta : -delta)));
                // Keep the untouched editor at its current size while dragging.
                if (visible(other) && !folded[other]) desired[other] = otherHeight;
                render();
            };
            drag(handle, "y", () => block.getBoundingClientRect().height, adjust);
            handle.tabIndex = 0;
            handle.setAttribute("role", "separator");
            handle.setAttribute("aria-orientation", "horizontal");
            handle.setAttribute("aria-label", `Resize ${title.textContent}`);
            handle.addEventListener("keydown", event => {
                if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
                event.preventDefault();
                adjust(block.getBoundingClientRect().height, (event.key === "ArrowUp" ? -1 : 1) * (event.shiftKey ? 40 : 10));
            });
        });
        function reveal(index) {
            if (!visible(index)) return false;

            folded[index] = false;
            render();

            return true;
        }

        return { render, reveal };
    }

    const inputStack = createStack("inputDocument", "inputPrefixBlock", "inputPrefixSplitter", "inputSuffixBlock", "inputSuffixSplitter", 120);
    const outputStack = createStack("outputDocument", "beforeOutputBlock", "beforeOutputSplitter", "afterOutputBlock", "afterOutputSplitter", 110);

    function refresh() {
        resizeWidths();
        renderWidths();
        inputStack.render();
        outputStack.render();
    }

    function revealHistory(minimumWidth = 300) {
        resizeWidths();

        const requested = Math.max(RAIL, minimumWidth);
        const maximum = Math.max(RAIL, available - RAIL * (panels.length - 1));
        const target = Math.min(requested, maximum);
        const missing = Math.max(0, target - widths[3]);

        if (missing > 0) {
            widths = moveBoundary(widths, 2, -missing);
        }

        renderWidths();

        return widths[3];
    }

    function revealPanel(panelId, minimumWidth = 240) {
        const index = panels.findIndex(panel => panel.id === panelId);

        if (index < 0) return false;

        resizeWidths();

        const requested = Math.max(RAIL, minimumWidth);
        const maximum = Math.max(RAIL, available - RAIL * (panels.length - 1));
        const target = Math.min(requested, maximum);

        // Only enlarge the requested panel. Prefer the side with
        // more available space, rather than collapsing its neighbour.
        const donors = widths.map((width, i) => ({
            index: i,
            distance: Math.abs(i - index),
            spare: Math.max(0, width - RAIL)
        })).filter(item => item.index !== index);

        donors.sort((a, b) => b.spare - a.spare || a.distance - b.distance);

        let missing = Math.max(0, target - widths[index]);

        for (const donor of donors) {
            if (!missing) break;

            const amount = Math.min(missing, donor.spare);

            widths[donor.index] -= amount;
            widths[index] += amount;
            missing -= amount;
        }

        renderWidths();
        inputStack.render();
        outputStack.render();

        return widths[index] > RAIL;
    }

    function revealInputRegion(key) {
        if (!revealPanel("inputPanel")) return false;

        if (key === "prefix") return inputStack.reveal(0);
        if (key === "suffix") return inputStack.reveal(1);

        return key === "raw";
    }

    function revealOutputRegion(key) {
        if (!revealPanel("outputPanel")) return false;

        if (key === "prefix") return outputStack.reveal(0);
        if (key === "suffix") return outputStack.reveal(1);

        return key === "raw";
    }

    window.WorkspaceLayout = {
        refresh, revealHistory, revealPanel, revealInputRegion, revealOutputRegion
    };
    new ResizeObserver(refresh).observe(workspace);

    const documentObserver = new ResizeObserver(() => {
        inputStack.render();
        outputStack.render();
    });

    documentObserver.observe($("inputDocument"));
    documentObserver.observe($("outputDocument"));

    refresh();
})();
