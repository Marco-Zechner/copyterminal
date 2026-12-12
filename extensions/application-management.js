const { createExtensionConfig } = require("./config");
const { createExtensionActions, registerExtensionIpc } = require("./actions");
const { createToolTrustStore } = require("./tool-trust-store");
const { createToolTrustService } = require("./tool-trust");
const { createToolMenuActions } = require("./tool-menu-actions");
const { createToolApprovalConfirmation } = require("./tool-approval-dialog");

// Compose all extension-management services in one place. The main
// process supplies the actual window, dialog and application lifecycle
// capabilities. None of these are supplied by Agent invocations.
function createApplicationExtensionManagement({
    sharedDataDirectory, ipcMain, authorizeSender,
    assertIdle, showOpenDialog, showMessageBox, copyText, onRegistryChanged
}) {
    if (![authorizeSender, assertIdle, showOpenDialog, showMessageBox, copyText]
        .every(value => typeof value === "function")) {
        throw new Error("Extension management requires application-owned services.");
    }

    const config = createExtensionConfig(sharedDataDirectory);
    const store = createToolTrustStore(sharedDataDirectory);
    const { createDefaultProvisioner } = require("./default-provisioning");
    const provisioner = createDefaultProvisioner({ sharedDataDirectory, config });

    let ipc;

    function getOwner() {
        return ipc?.getOwner() ?? null;
    }

    function assertCanChange() {
        assertIdle();

        const owner = getOwner();

        if (!owner || owner.window.isDestroyed() || owner.window.webContents.isDestroyed()
            || owner.window.webContents.mainFrame !== owner.frame) {
            throw new Error("The requesting window is no longer available.");
        }
    }

    const trust = createToolTrustService({
        config, store, assertCanChange,
        confirmApproval: createToolApprovalConfirmation({
            assertCanChange,
            getOwner: () => getOwner()?.window ?? null,
            showMessageBox
        })
    });

    const toolMenu = createToolMenuActions({
        config, store, trust, assertCanChange,
        async copyText(text) {
            const result = await copyText(text);

            if (result?.ok !== true) {
                throw new Error(result?.error || "Clipboard copy failed.");
            }

            return true;
        }
    });

    const actions = createExtensionActions({
        config, assertCanChange, provisionDefaults: provisioner.provision,
        async chooseDirectory(kind, currentRoot) {
            const result = await showOpenDialog(getOwner().window, {
                title: `Select ${kind} extension folder`,
                defaultPath: currentRoot,
                properties: ["openDirectory", "createDirectory"]
            });

            return result.canceled ? null : result.filePaths[0];
        }
    });

    ipc = registerExtensionIpc(ipcMain, actions, { toolMenu, authorizeSender, onRegistryChanged });

    return Object.freeze({
        config, store, trust,
        provisionDefaults: provisioner.provision,
        isBusy: ipc.isBusy
    });
}

module.exports = { createApplicationExtensionManagement };