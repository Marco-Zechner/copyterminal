window.AgentToolUI.bash = {
    render(module) {
        return window.AgentScriptUI.render(module, {
            type: "bash", language: "bash", placeholder: "Bash script..."
        });
    }
};