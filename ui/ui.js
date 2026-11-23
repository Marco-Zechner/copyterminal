const input = document.getElementById("inputText");
document.querySelectorAll("textarea").forEach(textarea => window.LineEditor.attach(textarea));
        const output = document.getElementById("outputText");
        const beforeOutput = document.getElementById("beforeOutput");
        const afterOutput = document.getElementById("afterOutput");
        const beforeOutputToggle = document.getElementById("beforeOutputToggle");
        const afterOutputToggle = document.getElementById("afterOutputToggle");
        const rootFolder = document.getElementById("rootFolder");
        const runButton = document.getElementById("runButton");
        const stopButton = document.getElementById("stopButton");
        const pasteButton = document.getElementById("pasteButton");
        const copyButton = document.getElementById("copyButton");
        const clearButton = document.getElementById("clearButton");
        const browseButton = document.getElementById("browseButton");
        const shellModeButton = document.getElementById("shellMode");
        const agentModeButton = document.getElementById("agentMode");
        const outputCount = document.getElementById("outputCount");
        const status = document.getElementById("status");
        const appInfoPromise = copyTerminal.getAppInfo().catch(() => ({ version: "unknown", startedAt: "unknown" }));

        let mode = "shell";
        let stopRequested = false;

        function setStatus(message, state = "") {
            status.textContent = message;
            status.dataset.state = state;
        }

        let isRunning = false;
        let runOutputSuffix = "";
        let shellRun = null;

        function finishShellRun({ code, signal }) {
            if (!shellRun) return;

            const run = shellRun;
            shellRun = null;

            const finishedAt = Date.now();
            const duration = ((finishedAt - run.startedAt) / 1000).toFixed(2);

            appendOutput([
                "",
                "========== RUN SUFFIX ==========",
                `Exit code: ${code ?? "n/a"}`,
                `Signal: ${signal ?? "none"}`,
                `Duration: ${duration} seconds`,
                `Run output: ${run.outputChars.toLocaleString()} characters`,
                `Finished: ${new Date(finishedAt).toLocaleString()}`,
                "========== END RUN ==========",
                ""
            ].join("\r\n"));
        }

        function finishRunOutput() {
            if (runOutputSuffix) appendOutput(runOutputSuffix);
            runOutputSuffix = "";
        }

        function setRunning(running) {
            isRunning = running;
            runButton.disabled = running;
            stopButton.disabled = !running;
        }

        function setMode(newMode) {
            mode = newMode;

            shellModeButton.classList.toggle("selected", mode === "shell");
            agentModeButton.classList.toggle("selected", mode === "agent");

            shellModeButton.setAttribute("aria-pressed", mode === "shell");
            agentModeButton.setAttribute("aria-pressed", mode === "agent");
            document.getElementById("shellInputArea").hidden = mode !== "shell";
            document.getElementById("agentInputArea").hidden = mode !== "agent";
        }

        function setupOutputFoldout(header, textarea) {
            const editor = window.LineEditor.getContainer(textarea);
            const toggle = () => {
                editor.hidden = !editor.hidden;
                header.setAttribute("aria-expanded", String(!editor.hidden));
            };

            header.addEventListener("click", toggle);
            header.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggle();
                }
            });
        }

        setupOutputFoldout(beforeOutputToggle, beforeOutput);
        setupOutputFoldout(afterOutputToggle, afterOutput);

        function updateOutputCount() {
            const value = output.value;
            const chars = value.length;
            const lines = value.length ? value.split(/\r\n|\r|\n/).length : 0;

            outputCount.textContent = `${chars.toLocaleString()} chars · ${lines.toLocaleString()} lines`;
        }

        function appendOutput(value) {
            output.value += value;
            window.LineEditor.refresh(output);
            updateOutputCount();
            output.scrollTop = output.scrollHeight;
        }

        copyTerminal.onOutput(value => {
            if (shellRun) shellRun.outputChars += String(value ?? "").length;
            appendOutput(value);
        });

        copyTerminal.onExit(({ code, signal }) => {
            finishShellRun({ code, signal });
            finishRunOutput();
            setRunning(false);

            if (stopRequested) {
                setStatus("Stopped");
            } else if (code === 0) {
                setStatus("Finished · exit 0", "success");
            } else {
                setStatus(`Finished · exit ${code ?? signal ?? "unknown"}`, "error");
            }

            stopRequested = false;
        });

        shellModeButton.addEventListener("click", () => setMode("shell"));
        agentModeButton.addEventListener("click", () => setMode("agent"));

        browseButton.addEventListener("click", async () => {
            try {
                const folder = await copyTerminal.chooseRootFolder();
                if (folder) rootFolder.value = folder;
            } catch {
                setStatus("Folder selection failed", "error");
            }
        });

        pasteButton.addEventListener("click", async () => {
            try {
                const text = await copyTerminal.readClipboard();

                if (!text) {
                    setStatus("Clipboard is empty");
                    return;
                }

                if (mode === "agent") {
                    const result = await window.AgentUI.paste(text);
                    if (!result.ok) {
                        appendOutput(`[Agent input error] ${result.error} at line ${result.line}, column ${result.column}.` + "\r\n");
                        setStatus("Invalid Agent input", "error");
                        return;
                    }

                    setStatus("Pasted and split", "success");
                    return;
                }

                input.focus();
                input.value = text;
                window.LineEditor.refresh(input);
                setStatus("Pasted", "success");
            } catch (error) {
                console.error("Paste failed:", error);
                setStatus(`Paste failed: ${error?.message ?? error}`, "error");
            }
        });

        runButton.addEventListener("click", async () => {
            const script = mode === "agent" ? window.AgentUI.getInput() : input.value;
            const cwd = rootFolder.value.trim();

            if (mode === "shell" ? !script.trim() : !script.length) {
                setStatus("Input is empty", "error");
                return;
            }


            output.value = "";
            window.LineEditor.refresh(output);
            updateOutputCount();

            const appInfo = await appInfoPromise;

            runOutputSuffix = afterOutput.value;
            appendOutput(beforeOutput.value);

            shellRun = null;

            if (mode === "shell") {
                const startedAt = Date.now();
                const workingDirectory = cwd || "C:\\Users\\marco";
                shellRun = { startedAt, outputChars: 0 };

                appendOutput([
                    "========== RUN PREFIX ==========",
                    "Mode: Shell",
                    `app-version: ${appInfo.version}`,
                    `app-process-started: ${appInfo.startedAt}`,
                    `Working directory: ${workingDirectory}`,
                    `Started: ${new Date(startedAt).toLocaleString()}`,
                    "========== RUN OUTPUT ==========",
                    ""
                ].join("\r\n"));
            }

            stopRequested = false;
            setRunning(true);
            setStatus("Running...", "running");

            try {
                const result = await copyTerminal.start(mode, script, cwd);

                if (!result.ok) {
                    appendOutput(`[Error] ${result.error}\r\n`);
                    finishShellRun({ code: null, signal: "start-failed" });
                    finishRunOutput();
                    setRunning(false);
                    setStatus("Ready", "error");
                }
            } catch (error) {
                    appendOutput(`[Error] ${error.message}\r\n`);
                    finishShellRun({ code: null, signal: "start-error" });
                    finishRunOutput();
                    setRunning(false);
                    setStatus("Failed", "error");
            }
        });

        stopButton.addEventListener("click", async () => {
            try {
                stopRequested = true;
                const result = await copyTerminal.stop();

                if (result.ok && isRunning) {
                    setStatus("Stopping...", "running");
                } else {
                    stopRequested = false;
                    setStatus(result.error, "error");
                }
            } catch {
                stopRequested = false;
                setStatus("Stop failed", "error");
            }
        });

        copyButton.addEventListener("click", async () => {
            if (!output.value) {
                setStatus("Output is empty");
                return;
            }

            try {
                await copyTerminal.copy(output.value);
                setStatus("Output copied", "success");
            } catch {
                setStatus("Copy failed", "error");
            }
        });

        clearButton.addEventListener("click", () => {
            input.value = "";
            window.LineEditor.refresh(input);
            window.AgentUI.clear();
            output.value = "";
            window.LineEditor.refresh(output);
            updateOutputCount();
            setStatus("Input and output cleared");
        });







