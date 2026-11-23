window.AgentToolUI = window.AgentToolUI || {};

window.AgentToolUI.parseArgs = function(raw) {
    const result = {};
    const regex = /([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g;
    let match;

    while ((match = regex.exec(raw)) !== null) {
        result[match[1]] = match[2] ?? match[3] ?? match[4];
    }

    return result;
};
