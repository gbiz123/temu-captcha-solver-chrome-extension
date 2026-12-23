// Runs the built trusted_mouse.js against the built background.js with a fake chrome API.
// Build first: npm run build && npm test
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8")
const TAB = 7

function setup({ attachError, commandError } = {}) {
	const calls = []
	const store = {}
	const listeners = {}
	const event = name => ({ addListener: fn => { listeners[name] = fn } })
	const chrome = {
		runtime: { onMessage: event("message") },
		alarms: { create() {}, onAlarm: event("alarm") },
		storage: { session: {
			get: async key => key === null ? { ...store } : key in store ? { [key]: store[key] } : {},
			set: async items => { Object.assign(store, items) },
			remove: async key => { delete store[key] },
		} },
		debugger: {
			onDetach: event("detach"),
			attach: async () => {
				if (attachError) throw new Error(attachError)
				calls.push("attach")
			},
			detach: async () => { calls.push("detach") },
			sendCommand: async (_, method, params) => {
				if (commandError) throw new Error(commandError)
				calls.push({ method, ...params })
			},
		},
	}
	vm.runInNewContext(read("background.js"), { chrome })

	const send = (message, sender = { tab: { id: TAB } }) =>
		new Promise(resolve => listeners.message(message, sender, resolve))
	const window = { innerWidth: 800, innerHeight: 600 }
	window.top = window
	const page = { window, setTimeout, chrome: { runtime: { sendMessage: m => send(m) } } }
	const TrustedMouse = vm.runInNewContext(read("trusted_mouse.js") + "\nTrustedMouse", page)
	return { mouse: new TrustedMouse(), calls, store, listeners, send, window, page }
}

const events = calls => calls.filter(c => typeof c === "object")
const element = (rect, defaultView) => ({
	tagName: "DIV",
	ownerDocument: { defaultView },
	getBoundingClientRect: () => rect,
})

test("drag presses, moves with the button held, and releases", async () => {
	const { mouse, calls } = setup()
	await mouse.withTrustedInput(() =>
		mouse.drag({ x: 10, y: 20 }, { x: 30, y: 40 }, { steps: 2 }))
	assert.equal(calls[0], "attach")
	assert.equal(calls.at(-1), "detach")
	assert.deepEqual(events(calls).map(e => [e.type, e.x, e.y, e.button, e.buttons]), [
		["mouseMoved", 10, 20, "none", 0],
		["mousePressed", 10, 20, "left", 1],
		["mouseMoved", 20, 30, "left", 1],
		["mouseMoved", 30, 40, "left", 1],
		["mouseReleased", 30, 40, "left", 0],
	])
})

test("element coordinates include the offset of the iframe", () => {
	const { mouse, window } = setup()
	const frameElement = { ...element({ x: 100, y: 50 }), clientLeft: 2, clientTop: 3 }
	const ele = element({ x: 10, y: 10, width: 20, height: 40 }, { frameElement, parent: window })
	const point = mouse.pointInElement(ele, 0.5, 0.5)
	assert.deepEqual([point.x, point.y], [122, 83])
})

test("unusable elements throw", () => {
	const { mouse, window } = setup()
	assert.throws(() => mouse.pointInElement(
		element({ x: 0, y: 0, width: 0, height: 0 }, window), 0.5, 0.5), /no size/)
	assert.throws(() => mouse.pointInElement(
		element({ x: 0, y: 900, width: 10, height: 10 }, window), 0.5, 0.5), /outside the 800x600/)
	assert.throws(() => mouse.pointInElement(
		element({ x: 0, y: 0, width: 10, height: 10 }, window), undefined, 0.5), /finite/)
	assert.throws(() => mouse.pointInElement(
		element({ x: 0, y: 0, width: 10, height: 10 }, { frameElement: null }), 0.5, 0.5), /cross-origin/)
	assert.throws(() => mouse.pointInElement(
		element({ x: 0, y: 0, width: 10, height: 10 }, null), 0.5, 0.5), /not displayed/)
})

test("bad arguments and out-of-order buttons throw", async () => {
	const { mouse, calls } = setup()
	await mouse.acquire()
	await assert.rejects(mouse.move(NaN, 1), /finite numbers. Got NaN, 1/)
	await assert.rejects(mouse.move(1, 1, { steps: 0 }), /steps must be/)
	await assert.rejects(mouse.move(1, 1, { stepDelayMs: -1 }), /stepDelayMs must be/)
	await assert.rejects(mouse.up(1, 1), /not down/)
	await mouse.down(1, 1)
	await assert.rejects(mouse.down(1, 1), /already down/)
	assert.equal(events(calls).length, 1)
})

test("input without acquire, or after the user closes the bar, throws", async () => {
	const { mouse, listeners } = setup()
	await assert.rejects(mouse.move(1, 1), /not attached to tab 7/)
	await mouse.acquire()
	listeners.detach({ tabId: TAB })
	await assert.rejects(mouse.move(1, 1), /not attached to tab 7/)
	await mouse.release()
})

test("attach and command errors reach the caller", async () => {
	await assert.rejects(
		setup({ attachError: "Another debugger is already attached" }).mouse.acquire(),
		/Another debugger is already attached/)
	const { mouse, calls } = setup({ commandError: "Target closed" })
	await assert.rejects(mouse.withTrustedInput(() => mouse.move(1, 1)), /Target closed/)
	assert.equal(calls.at(-1), "detach")
})

test("the button is released when an action fails while holding it", async () => {
	const { mouse, calls } = setup()
	await assert.rejects(mouse.withTrustedInput(async () => {
		await mouse.down(5, 6)
		throw new Error("api failed")
	}), /api failed/)
	assert.deepEqual(events(calls).map(e => [e.type, e.x, e.y]),
		[["mousePressed", 5, 6], ["mouseReleased", 5, 6]])
	assert.equal(calls.at(-1), "detach")
})

test("a missing reply from the service worker throws", async () => {
	const { mouse, page } = setup()
	page.chrome.runtime.sendMessage = async () => undefined
	await assert.rejects(mouse.acquire(), /unexpected reply undefined/)
})

test("service worker rejects unknown messages and non-tab senders", async () => {
	const { send, listeners } = setup()
	assert.match((await send({ trustedInput: "nope" })).error, /unknown trusted input message/)
	assert.match((await send({ trustedInput: "acquire" }, {})).error, /did not come from a tab/)
	assert.equal(listeners.message({ apiKey: "x" }, {}, assert.fail), false)
})

test("concurrent acquires attach once", async () => {
	const { mouse, calls } = setup()
	await Promise.all([mouse.acquire(), mouse.acquire()])
	assert.deepEqual(calls, ["attach"])
})

test("only idle tabs are detached by the alarm", async () => {
	const { mouse, calls, store, listeners } = setup()
	await mouse.acquire()
	await listeners.alarm({ name: "trusted-input-idle-check" })
	assert.deepEqual(calls, ["attach"])
	store["trustedInputAttached:7"] -= 120_000
	await listeners.alarm({ name: "trusted-input-idle-check" })
	assert.deepEqual(calls, ["attach", "detach"])
})
