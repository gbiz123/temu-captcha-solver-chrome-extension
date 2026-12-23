// Runs the built script.js against a fake arced slide captcha. The refresh must be tried
// before solving, and a failed refresh must be logged without preventing the solve.
// Build first: npm run build && npm test
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const SCRIPT = fs.readFileSync(path.join(__dirname, "..", "script.js"), "utf8")
const BEFORE = "data:image/png;base64,BEFORE"
const AFTER = "data:image/png;base64,AFTER"

const element = (name, src) => ({
	name,
	getAttribute: attribute => attribute === "src" ? src() : "",
	scrollIntoView() {},
	getBoundingClientRect: () => ({ x: 0, y: 0, width: 400, height: 400 }),
})

// Runs one pass of the captcha loop. srcAt gives the puzzle src by ms since refresh was clicked.
async function solve({ srcAt = () => AFTER, hasRefresh = true, clickError = null } = {}) {
	const requests = [], errors = [], clicks = []
	let waited = null
	const puzzle = element("puzzle", () => waited === null ? BEFORE : srcAt(waited))
	const piece = element("piece", () => "data:image/png;base64,PIECE")
	const refresh = element("refresh", () => null)
	const other = element("other", () => null)
	const document = {
		documentElement: {},
		querySelector: selector =>
			selector.startsWith("#slider > img") ? puzzle
			: selector.endsWith("> div > img") ? piece
			: selector === "div[role=button] > svg" ? (hasRefresh ? refresh : null)
			: selector.startsWith("#img-button") || selector.startsWith("#slide-button") ? other
			: null,
	}
	class TrustedMouse {
		withTrustedInput(action) { return action() }
		pointInElement(ele) { this.target = ele.name; return { x: 200, y: 200 } }
		async move() {}
		async down() {}
		async up() {}
		async click() {
			if (clickError) throw new Error(clickError)
			clicks.push(this.target)
			waited = 0
		}
	}
	await new Promise(resolve => {
		vm.runInNewContext(SCRIPT, {
			window: { innerWidth: 1000, innerHeight: 1000 }, document, TrustedMouse, Headers,
			localStorage: { getItem: () => "key" },
			chrome: { runtime: { onMessage: { addListener() {} } } },
			console: { log() {}, dir() {}, debug() {}, error: err => errors.push(err.message) },
			fetch: async (url, options) => {
				if (url.includes("/license/credits"))
					return { json: async () => ({ credits: 1 }) }
				requests.push({ body: JSON.parse(options.body), waited })
				return { status: 200, json: async () => ({ pixelsFromSliderOrigin: 10 }) }
			},
			// The loop sleeps 5000 ms after each pass, so stop there
			setTimeout: (fn, ms) => {
				if (ms === 5000) return resolve()
				if (waited !== null) waited += ms
				setImmediate(fn)
			},
		})
	})
	return { requests, errors, clicks }
}

test("refreshes first, then solves the new image", async () => {
	const { requests, errors, clicks } = await solve()
	assert.deepEqual(errors, [])
	assert.deepEqual(clicks, ["refresh"])
	assert.equal(requests.length, 1)
	assert.equal(requests[0].body.puzzle_image_b64, "AFTER")
})

test("keeps waiting while the image is unchanged or unloaded", async () => {
	const { requests, errors } = await solve({ srcAt: ms => ms < 1000 ? BEFORE : ms < 4000 ? null : AFTER })
	assert.deepEqual(errors, [])
	assert.equal(requests[0].body.puzzle_image_b64, "AFTER")
})

const FAILURES = {
	"image never changes": [{ srcAt: () => BEFORE }, /did not change within 5 seconds/],
	"no refresh button": [{ hasRefresh: false }, /no arced slide refresh button/],
	"click fails": [{ clickError: "click failed" }, /click failed/],
}
for (const [name, [options, message]] of Object.entries(FAILURES))
	test(`failed refresh is logged and the current captcha is solved: ${name}`, async () => {
		const { requests, errors } = await solve(options)
		assert.equal(errors.length, 1)
		assert.match(errors[0], message)
		assert.equal(requests.length, 1)
		assert.equal(requests[0].body.puzzle_image_b64, "BEFORE")
	})
