const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("copyTerminal", {
    chooseRootFolder: () => ipcRenderer.invoke("select-root-folder"),
    getAppInfo: () => ipcRenderer.invoke("app:info"),
    loadMenuSettings: () => ipcRenderer.invoke("menu-settings:load"),
    saveMenuSettings: patch => ipcRenderer.invoke("menu-settings:save", patch),
    start: (mode, input, cwd) => ipcRenderer.invoke("terminal:start", { mode, input, cwd }),
    stop: () => ipcRenderer.invoke("terminal:stop"),
    copy: text => ipcRenderer.invoke("copy-text", text),
    readClipboard: () => ipcRenderer.invoke("read-text"),
    parseAgentInput: input => ipcRenderer.invoke("agent:parse", input),
    loadGlobalIgnore: () => ipcRenderer.invoke("global-ignore:load"),
    saveGlobalIgnore: (text, revision) => ipcRenderer.invoke("global-ignore:save", { text, revision }),

    onOutput: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on("terminal:output", listener);
        return () => ipcRenderer.removeListener("terminal:output", listener);
    },

    onExit: callback => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on("terminal:exit", listener);
        return () => ipcRenderer.removeListener("terminal:exit", listener);
    }
});

