window.AgentToolUI.pwsh = {
    render(module) {
        return window.AgentScriptUI.render(module, {
            type: "pwsh", language: "powershell", placeholder: "PowerShell script..."
        });
    }
};
