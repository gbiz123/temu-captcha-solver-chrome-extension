// Runs the built script.js against the images in html/temu_animal_drag.html, with a fake
// page, API and mouse. Build first: npm run build && npm test
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")

const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8")
const SOURCES = [...read("html/temu_animal_drag.html").matchAll(/<img src="(data:image[^"]+)"/g)].map(m => m[1])
const b64 = src => src.split(",")[1]

const image = (name, src) => ({ name, tagName: "IMG", src, getAttribute: () => src, scrollIntoView() {} })

const solution = (dragIconIndex = 2, dragToLocation = { proportionX: 0.8, proportionY: 0.9 }) =>
	({ multiImageDragItems: [{ dragIconIndex, dragToLocation }] })

// Runs one pass of the captcha loop. The page is solved when submit is clicked, unless stuck.
async function solve({ response = solution(), status = 200, sources = SOURCES, stuck = false } = {}) {
	const calls = [], requests = [], errors = []
	let page
	const load = suffix => {
		const [canvas, ...tiles] = sources.map((src, i) => image((i ? "tile" + (i - 1) : "canvas") + suffix, src + suffix))
		page = { canvas: [canvas], tiles, submit: [image("submit", "")], refresh: [image("refresh", "")] }
	}
	load("")
	const find = selector =>
		!page ? []
		: selector.includes("cursor: default") ? page.canvas
		: selector.includes("cursor: move") ? page.tiles
		: selector.includes("wrapper-submit") ? page.submit
		: selector.includes("wrapper-accessibility") ? page.refresh
		: []
	const document = {
		documentElement: {},
		querySelector: selector => find(selector)[0] ?? null,
		querySelectorAll: find,
	}
	class TrustedMouse {
		withTrustedInput(action) { return action() }
		pointInElement(ele, x, y) { return { x: ele.name, y: `${x},${y}` } }
		async drag(start, end) { calls.push(["drag", start.x, end.x, end.y]) }
		async click(name) {
			calls.push(["click", name])
			if (name === "refresh") load("AAAA")
			if (name === "submit" && !stuck) page = null
		}
	}
	const window = {}
	await new Promise(resolve => {
		vm.runInNewContext(read("script.js"), {
			window, document, TrustedMouse, Headers,
			localStorage: { getItem: () => "key" },
			chrome: { runtime: { onMessage: { addListener() {} } } },
			console: { log() {}, dir() {}, debug() {}, error: err => errors.push(err.message) },
			fetch: async (url, options) => {
				if (url.includes("/license/credits"))
					return { json: async () => ({ credits: 1 }) }
				requests.push({ url, body: JSON.parse(options.body) })
				return { status, json: async () => response, text: async () => "bad request" }
			},
			// The loop sleeps 5000 ms after each pass, so stop there
			setTimeout: (fn, ms) => ms === 5000 ? resolve() : setImmediate(fn),
		})
	})
	return { calls, requests, errors }
}

test("sends the canvas and tiles, then drags the chosen tile and submits", async () => {
	const { calls, requests, errors } = await solve()
	assert.deepEqual(errors, [])
	assert.equal(SOURCES.length, 5)
	assert.equal(requests.length, 1)
	assert.match(requests[0].url, /^https:\/\/www\.sadcaptcha\.com\/api\/v1\/temu-animal-drag\?licenseKey=key$/)
	assert.deepEqual(requests[0].body, { canvasB64: b64(SOURCES[0]), tilesB64: SOURCES.slice(1).map(b64) })
	assert.deepEqual(calls, [["drag", "tile2", "canvas", "0.8,0.9"], ["click", "submit"]])
})

test("refreshes when the captcha is still present after submitting", async () => {
	const { calls, errors } = await solve({ stuck: true })
	assert.deepEqual(errors, [])
	assert.deepEqual(calls.map(call => call[1]), ["tile2", "submit", "refresh"])
})

const BAD_RESPONSES = {
	"no items field": [{}, /exactly 1 animal drag item/],
	"empty items": [{ multiImageDragItems: [] }, /exactly 1 animal drag item/],
	"index out of range": [solution(4), /dragIconIndex must be an integer from 0 to 3. Got 4/],
	"missing index": [solution(null), /dragIconIndex must be/],
	"missing location": [solution(0, null), /dragToLocation must have/],
	"location off the canvas": [solution(0, { proportionX: 1.5, proportionY: 0 }), /dragToLocation must have/],
}
for (const [name, [response, message]] of Object.entries(BAD_RESPONSES))
	test(`bad response raises without dragging: ${name}`, async () => {
		const { calls, errors } = await solve({ response })
		assert.equal(errors.length, 1)
		assert.match(errors[0], message)
		assert.deepEqual(calls, [["click", "refresh"]])
	})

test("API errors raise without dragging", async () => {
	const { calls, errors } = await solve({ status: 400 })
	assert.match(errors[0], /API error/)
	assert.deepEqual(calls, [["click", "refresh"]])
})

test("an image that is not a data URL raises before calling the API", async () => {
	const { requests, errors } = await solve({ sources: [SOURCES[0], "https://example.com/tile.png"] })
	assert.match(errors[0], /base64 image data URL. Got https:\/\/example.com/)
	assert.deepEqual(requests, [])
})
