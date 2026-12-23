"use strict";
/*
    * Service worker that sends trusted mouse input on behalf of content scripts.
    * chrome.debugger is only available here, so trusted_mouse.ts sends messages to
    * this worker, which forwards them to the tab as Input.dispatchMouseEvent.
    *
    * Every failure is reported to the caller as { ok: false, error }.
*/
const DEBUGGER_PROTOCOL_VERSION = "1.3";
const ATTACHED_KEY_PREFIX = "trustedInputAttached:";
const IDLE_ALARM = "trusted-input-idle-check";
const IDLE_DETACH_MS = 120000;
// Attached tabs are kept in session storage as { key: last used timestamp }, because
// the worker can be shut down and restarted while the debugger stays attached.
function attachedKey(tabId) {
    return ATTACHED_KEY_PREFIX + tabId;
}
async function isAttached(tabId) {
    const key = attachedKey(tabId);
    return key in await chrome.storage.session.get(key);
}
async function markUsed(tabId) {
    await chrome.storage.session.set({ [attachedKey(tabId)]: Date.now() });
}
async function markDetached(tabId) {
    await chrome.storage.session.remove(attachedKey(tabId));
}
// Operations on one tab run strictly in order, so attach, input and detach cannot interleave.
const tabQueues = new Map();
function runInTabQueue(tabId, operation) {
    const previous = tabQueues.get(tabId) ?? Promise.resolve();
    // Run whether or not the previous operation failed; its own caller got that error.
    const current = previous.then(operation, operation);
    tabQueues.set(tabId, current);
    const cleanUp = () => {
        if (tabQueues.get(tabId) === current)
            tabQueues.delete(tabId);
    };
    current.then(cleanUp, cleanUp);
    return current;
}
async function acquire(tabId) {
    if (!await isAttached(tabId))
        await chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION);
    await markUsed(tabId);
}
// Does nothing if the debugger is already gone, e.g. the user closed the debugging bar.
async function release(tabId) {
    if (!await isAttached(tabId))
        return;
    await chrome.debugger.detach({ tabId });
    await markDetached(tabId);
}
async function dispatchMouse(tabId, params) {
    if (!await isAttached(tabId))
        throw new Error(`debugger is not attached to tab ${tabId}: it was never acquired, `
            + "was released, or the user closed the debugging bar");
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", params);
    await markUsed(tabId);
}
async function handleTrustedInput(message, tabId) {
    switch (message.trustedInput) {
        case "acquire":
            return await acquire(tabId);
        case "release":
            return await release(tabId);
        case "mouse":
            return await dispatchMouse(tabId, message.params);
        default:
            throw new Error("unknown trusted input message: " + JSON.stringify(message));
    }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.trustedInput === undefined)
        return false; // not a trusted input message
    const tabId = sender.tab?.id;
    if (tabId === undefined) {
        sendResponse({ ok: false, error: "trusted input message did not come from a tab" });
        return false;
    }
    runInTabQueue(tabId, () => handleTrustedInput(message, tabId)).then(() => sendResponse({ ok: true }), err => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true; // reply is sent asynchronously
});
chrome.debugger.onDetach.addListener(source => {
    const tabId = source.tabId;
    if (tabId !== undefined)
        runInTabQueue(tabId, () => markDetached(tabId));
});
// A page that navigates away mid-solve never calls release, so detach idle tabs.
async function detachIdleTabs() {
    const stored = await chrome.storage.session.get(null);
    const tabIds = Object.keys(stored)
        .filter(key => key.startsWith(ATTACHED_KEY_PREFIX))
        .map(key => Number(key.slice(ATTACHED_KEY_PREFIX.length)));
    await Promise.all(tabIds.map(tabId => runInTabQueue(tabId, async () => {
        const key = attachedKey(tabId);
        const lastUsed = (await chrome.storage.session.get(key))[key];
        if (lastUsed !== undefined && Date.now() - lastUsed >= IDLE_DETACH_MS)
            await release(tabId);
    })));
}
chrome.alarms.create(IDLE_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === IDLE_ALARM)
        return detachIdleTabs();
});
//# sourceMappingURL=background.js.map