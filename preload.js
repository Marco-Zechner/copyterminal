const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("copyTerminal", {
    chooseRootFolder: () => ipcRenderer.invoke("select-root-folder"),
    start: (script, cwd) => ipcRenderer.invoke("terminal:start", { script, cwd }),
    stop: () => ipcRenderer.invoke("terminal:stop"),
    copy: text => ipcRenderer.invoke("copy-text", text),
    readClipboard: () => ipcRenderer.invoke("read-text"),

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
