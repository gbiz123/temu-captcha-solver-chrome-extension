"use strict";
/*
    * Mouse functions whose events the page sees as isTrusted: true.
    *
    * Content script, listed before script.js in manifest.json so that script.ts can use
    * the TrustedMouse class. Needs the background.ts service worker.
    *
    *     const mouse = new TrustedMouse()
    *     await mouse.withTrustedInput(async () => {
    *         await mouse.clickElement(button)
    *     })
    *
    * Coordinates are CSS pixels in the top level viewport. The element functions convert
    * from iframes. Every function throws on failure; none falls back to synthetic events.
*/
class TrustedMouse {
    constructor() {
        this.position = null;
        this.isDown = false;
    }
    /*
        * Attach the debugger, run the action, and always detach afterwards.
    */
    async withTrustedInput(action) {
        await this.acquire();
        try {
            return await action();
        }
        finally {
            await this.release();
        }
    }
    /*
        * Attach the debugger to this tab. Chrome shows a debugging bar until release().
    */
    async acquire() {
        await this.send({ trustedInput: "acquire" });
        this.position = null;
        this.isDown = false;
    }
    /*
        * Detach the debugger, first letting go of the button if it is still held.
    */
    async release() {
        try {
            if (this.isDown)
                await this.up(this.position.x, this.position.y);
        }
        finally {
            this.position = null;
            this.isDown = false;
            await this.send({ trustedInput: "release" });
        }
    }
    /*
        * Move in a straight line from the last position. The first move after acquire()
        * has no known starting point, so it goes directly to the target.
    */
    async move(x, y, options = {}) {
        const steps = options.steps ?? 1;
        const stepDelayMs = options.stepDelayMs ?? 0;
        if (!Number.isInteger(steps) || steps < 1)
            throw new Error(`steps must be a positive integer. Got ${steps}`);
        if (!Number.isFinite(stepDelayMs) || stepDelayMs < 0)
            throw new Error(`stepDelayMs must be a non-negative number. Got ${stepDelayMs}`);
        const start = this.position ?? { x, y };
        for (let i = 1; i <= steps; i++) {
            await this.dispatch("mouseMoved", start.x + (x - start.x) * i / steps, start.y + (y - start.y) * i / steps, { button: this.isDown ? "left" : "none", buttons: this.isDown ? 1 : 0 });
            if (stepDelayMs > 0)
                await this.sleep(stepDelayMs);
        }
    }
    async down(x, y) {
        if (this.isDown)
            throw new Error("cannot press the mouse: it is already down");
        await this.dispatch("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
        this.isDown = true;
    }
    async up(x, y) {
        if (!this.isDown)
            throw new Error("cannot release the mouse: it is not down");
        await this.dispatch("mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1 });
        this.isDown = false;
    }
    /*
        * The browser generates the click event itself from the press and release.
    */
    async click(x, y, holdMs = 50) {
        await this.move(x, y);
        await this.down(x, y);
        await this.sleep(holdMs);
        await this.up(x, y);
    }
    async drag(start, end, options = { steps: 20, stepDelayMs: 10 }) {
        await this.move(start.x, start.y);
        await this.down(start.x, start.y);
        await this.move(end.x, end.y, options);
        await this.up(end.x, end.y);
    }
    async clickElement(element) {
        await this.clickProportional(element, 0.5, 0.5);
    }
    async clickProportional(element, proportionX, proportionY) {
        const point = this.pointInElement(element, proportionX, proportionY);
        await this.click(point.x, point.y);
    }
    /*
        * Top level viewport coordinates of a point in an element, given as proportions of
        * its width and height. Throws if a mouse event there could not reach the element.
    */
    pointInElement(element, proportionX, proportionY) {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0)
            throw new Error(`<${element.tagName}> has no size, so it cannot receive mouse input`);
        const offset = this.frameOffset(element);
        const x = offset.x + rect.x + proportionX * rect.width;
        const y = offset.y + rect.y + proportionY * rect.height;
        this.assertFinite(x, y);
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight)
            throw new Error(`point ${x}, ${y} in <${element.tagName}> is outside the `
                + `${window.innerWidth}x${window.innerHeight} viewport`);
        return { x, y };
    }
    /*
        * Position of the element's document within the top level viewport.
    */
    frameOffset(element) {
        const offset = { x: 0, y: 0 };
        let frameWindow = element.ownerDocument.defaultView;
        if (frameWindow === null)
            throw new Error(`<${element.tagName}> is in a document that is not displayed`);
        while (frameWindow !== window.top) {
            const frame = frameWindow.frameElement;
            if (frame === null)
                throw new Error("cannot locate an iframe whose parent is cross-origin");
            const rect = frame.getBoundingClientRect();
            offset.x += rect.x + frame.clientLeft;
            offset.y += rect.y + frame.clientTop;
            frameWindow = frameWindow.parent;
        }
        return offset;
    }
    async dispatch(type, x, y, params) {
        this.assertFinite(x, y);
        await this.send({
            trustedInput: "mouse",
            params: { type, x, y, pointerType: "mouse", ...params }
        });
        this.position = { x, y };
    }
    async send(message) {
        const reply = await chrome.runtime.sendMessage(message);
        if (reply?.ok !== true)
            throw new Error(`trusted input "${message.trustedInput}" failed: `
                + (reply?.error ?? `unexpected reply ${JSON.stringify(reply)}`));
    }
    assertFinite(x, y) {
        if (!Number.isFinite(x) || !Number.isFinite(y))
            throw new Error(`mouse coordinates must be finite numbers. Got ${x}, ${y}`);
    }
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}
//# sourceMappingURL=trusted_mouse.js.map