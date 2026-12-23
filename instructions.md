# Add the Temu Animal Drag captcha

Detect the captcha in `html/temu_animal_drag.html`, send its images to
`POST /temu-animal-drag`, drag the tile the API picks onto the question mark, and submit.

All code goes in `script.ts`, plus one new test file. Existing solvers are not changed. The
only edits to existing code are additive: one entry each in the presence list, the enum,
`identifyCaptcha()` and the solver `switch`. No manifest or `tsconfig.json` changes.

The code below was compiled and tested in a scratch copy of the repo. It has not been run
against the live API or a live captcha.

## Check first: the API host

- Every URL in `script.ts` uses `sadpuzzles.com`, which does not resolve (NXDOMAIN on public
  DNS, checked 2026-12-22). The existing solvers cannot reach the API either. The new URL
  therefore uses the documented host, `www.sadcaptcha.com`. You should move the urls to this 
  new domain.
- The fetch runs in a content script on temu.com, so the API must allow that origin (CORS).
  The server validates the licence key even on the preflight, so this needs a real key:

  ```sh
  curl -i -X OPTIONS "https://www.sadcaptcha.com/api/v1/temu-animal-drag?licenseKey=$KEY" \
    -H "Origin: https://www.temu.com" \
    -H "Access-Control-Request-Method: POST" \
    -H "Access-Control-Request-Headers: content-type"
  ```

  Expect a 2xx with `Access-Control-Allow-Origin` and `Access-Control-Allow-Headers`. If they
  are missing, fix the server, or send the request from `background.ts` with
  `host_permissions` for the API host. Host permissions alone do not exempt a content script.

## How the current code works

`solveCaptchaLoop()` drives everything:

1. Wait until something in `CAPTCHA_PRESENCE_INDICATORS` is on the page.
2. `identifyCaptcha()` checks each type's `*_UNIQUE_IDENTIFIERS` and returns a `CaptchaType`.
3. Check credits, then run the matching `solveX()` inside `trustedMouse.withTrustedInput()`.
4. Log any error, wait 5 seconds, and start again.

Each type has a URL constant, selector constants, request/response types, an `xApiCall()`
and a `solveX()`. Animal drag follows the same layout. Use `trustedMouse` and
`trustedClick`, not the older synthetic `mouseDown`/`mouseDrag` functions.

## The captcha

| Part | Selector | Notes |
| --- | --- | --- |
| Canvas | `div[role=dialog] div[role=button][style*='cursor: default'] > img` | 414x400, includes the question mark |
| Tiles | `div[role=dialog] div[role=button][style*='cursor: move'] > img` | four, 72x72, over the top of the canvas |
| Submit | `div[class^=wrapper-submit] div[role=button]` | |
| Refresh | `div[class^=wrapper-accessibility] div[role=button]` | |

- In Chrome, these match exactly 1, 4, 1 and 1 elements in the saved HTML, and no existing
  `*_UNIQUE_IDENTIFIERS` or presence indicator matches it.
- All five images share the class `img-25C1F`, so only the wrapper's `cursor` style tells
  canvas and tiles apart.
- The tiles are **not** in left-to-right order in the DOM (x = 123, 219, 27, 315). Do not
  sort them: `dragIconIndex` refers to the order of `tilesB64`, so send and drag from the same list.

## The API

Request: `{ "canvasB64": string, "tilesB64": string[] }`, base64 without the `data:` prefix.

Response, always one item:

```json
{ "multiImageDragItems": [
  { "dragIconIndex": 2, "dragToLocation": { "proportionX": 0.5, "proportionY": 0.25 } }
] }
```

`dragToLocation` is a proportion of the canvas width and height.

## Changes to `script.ts`

### 1. URL, after `SWAP_TWO_URL`

```ts
	const ANIMAL_DRAG_URL = "https://www.sadcaptcha.com/api/v1/temu-animal-drag?licenseKey="
```

### 2. Selectors, after `TWO_IMAGE_UNIQUE_IDENTIFIERS`

```ts
	const ANIMAL_DRAG_CANVAS_IMAGE = "div[role=dialog] div[role=button][style*='cursor: default'] > img"
	const ANIMAL_DRAG_TILE_IMAGE = "div[role=dialog] div[role=button][style*='cursor: move'] > img"
	const ANIMAL_DRAG_SUBMIT_BUTTON = "div[class^=wrapper-submit] div[role=button]"
	const ANIMAL_DRAG_REFRESH_BUTTON = "div[class^=wrapper-accessibility] div[role=button]"
	const ANIMAL_DRAG_UNIQUE_IDENTIFIERS = [ANIMAL_DRAG_TILE_IMAGE]
```

### 3. Last entry of `CAPTCHA_PRESENCE_INDICATORS`

```ts
		ANIMAL_DRAG_TILE_IMAGE,
```

### 4. Types, after `SwapTwoRequest`

```ts
	/*
		* Contains the images of the animal drag captcha. The API refers to a tile
		* by its index in tilesB64.
	*/
	type AnimalDragRequest = {
		canvasB64: string
		tilesB64: Array<string>
	}

	type MultiImageDragItem = {
		dragIconIndex: number
		dragToLocation: ProportionalPoint
	}

	type MultiImageDragResponse = {
		multiImageDragItems: Array<MultiImageDragItem>
	}
```

### 5. End of `enum CaptchaType`

```ts
		TWO_IMAGE,
		ANIMAL_DRAG
```

### 6. API call, after `twoImageApiCall()`

```ts
	async function animalDragApiCall(requestBody: AnimalDragRequest): Promise<MultiImageDragItem> {
		let resp = await apiCall(ANIMAL_DRAG_URL, requestBody)
		let data: MultiImageDragResponse = await resp.json()
		return getAnimalDragItem(data, requestBody.tilesB64.length)
	}

	/*
		* Get the only drag item in the response. Throws if it could not be acted on.
	*/
	function getAnimalDragItem(data: MultiImageDragResponse, tileCount: number): MultiImageDragItem {
		let items = data.multiImageDragItems
		if (!Array.isArray(items) || items.length !== 1)
			throw new Error("expected exactly 1 animal drag item. Got " + JSON.stringify(data))
		let index = items[0].dragIconIndex
		if (!Number.isInteger(index) || index < 0 || index >= tileCount)
			throw new Error(`dragIconIndex must be an integer from 0 to ${tileCount - 1}. Got ${index}`)
		let point = items[0].dragToLocation
		for (const proportion of [point?.proportionX, point?.proportionY])
			if (!Number.isFinite(proportion) || proportion < 0 || proportion > 1)
				throw new Error("dragToLocation must have proportions from 0 to 1. Got " + JSON.stringify(point))
		console.log(`drag tile ${index} to ${point.proportionX}, ${point.proportionY}`)
		return items[0]
	}
```

### 7. Last `else if` in `identifyCaptcha()`, after swap two

```ts
			} else if (anySelectorInListPresent(ANIMAL_DRAG_UNIQUE_IDENTIFIERS)) {
				console.log("animal drag detected")
				return CaptchaType.ANIMAL_DRAG
```

### 8. Image helper, after `getBase64StringFromDataURL()`

`getImageSource()` only returns the first match, so it cannot read four tiles.
`getBase64StringFromDataURL()` returns an ordinary URL unchanged, so check the source first.

```ts
	/*
		* Unlike getImageSource, this takes an element, so it can be used on one of
		* several images matching a selector. Throws if the image is not a base64 data URL.
	*/
	function getBase64StringFromImageElement(ele: Element): string {
		let src = ele.getAttribute("src")
		if (!/^data:image\/[^,]+;base64,./.test(src ?? ""))
			throw new Error(`expected <${ele.tagName}> src to be a base64 image data URL. Got ${src?.slice(0, 100)}`)
		return getBase64StringFromDataURL(src)
	}
```

### 9. Solver, after `solveTwoImage()`

```ts
	async function refreshAnimalDrag(): Promise<void> {
		let srcBefore = await getImageSource(ANIMAL_DRAG_CANVAS_IMAGE)
		await trustedClick(await waitForElement(ANIMAL_DRAG_REFRESH_BUTTON))
		for (let i = 0; i < 10; i++) {
			await new Promise(r => setTimeout(r, 500));
			if (await getImageSource(ANIMAL_DRAG_CANVAS_IMAGE) !== srcBefore) {
				console.log("refresh complete")
				return
			}
			console.log("waiting for refresh...")
		}
		throw new Error("clicked and waited for refresh, but refresh never happened")
	}

	async function solveAnimalDrag(): Promise<void> {
		let canvasEle = await waitForElement(ANIMAL_DRAG_CANVAS_IMAGE)
		// The tiles are not in left to right order in the DOM. That is fine, because the
		// solution index refers to the order of this list, which is also the one we drag from.
		let tileEles = Array.from(await waitForAllElements(ANIMAL_DRAG_TILE_IMAGE))
		if (tileEles.length === 0)
			throw new Error("animal drag captcha has no tiles matching " + ANIMAL_DRAG_TILE_IMAGE)
		let solution: MultiImageDragItem
		try {
			solution = await animalDragApiCall({
				canvasB64: getBase64StringFromImageElement(canvasEle),
				tilesB64: tileEles.map(getBase64StringFromImageElement)
			})
		} catch (err) {
			console.log("Error calling animal drag API. refreshing so the captcha loop can retry")
			await refreshAnimalDrag()
			throw err
		}
		let { proportionX, proportionY } = solution.dragToLocation
		// Scroll once, before computing either point, so that the first cannot go stale
		canvasEle.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })
		await trustedMouse.drag(
			trustedMouse.pointInElement(tileEles[solution.dragIconIndex], 0.5, 0.5),
			trustedMouse.pointInElement(canvasEle, proportionX, proportionY)
		)
		await new Promise(r => setTimeout(r, 500));
		await trustedClick(await waitForElement(ANIMAL_DRAG_SUBMIT_BUTTON))
		await new Promise(r => setTimeout(r, 3000));
		if (anySelectorInListPresent(ANIMAL_DRAG_UNIQUE_IDENTIFIERS)) {
			console.log("captcha was still present, refreshing so the captcha loop can retry")
			await refreshAnimalDrag()
		}
	}
```

Deliberate differences from the older solvers:

- After an API error it refreshes and rethrows. `solveTwoImage()` and `solveSemanticShapes()`
  carry on with an undefined response.
- It does not call itself to retry. The loop already does that, and rechecks credits.
- It does not use `trustedDragProportional()`, which takes one element for both points.

### 10. Last case of the `switch` in `solveCaptchaLoop()`

```ts
						case CaptchaType.ANIMAL_DRAG:
							await solveAnimalDrag()
							break
```

## Test: `tests/animal_drag.test.js`

Runs the built `script.js` against the images in the saved HTML, including bad input.

```js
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
```

## Verify

1. `npm run build && npm test`. All 21 tests should pass: 10 new, 11 existing. `tsc` must be
   installed globally, as it is not in `package.json`. Keep the rebuilt `script.js` and
   `script.js.map`, since the extension loads the built file.
2. Send the saved images to the API with a real key. The missing animal is the strawberry, so
   expect `dragIconIndex` 0 in DOM order and a location near (0.81, 0.90).
3. Reload the unpacked extension and solve a live captcha. The saved HTML cannot show:
   - whether the drag moves the tile. If Chrome starts a native image drag instead, the tile
     stays put while a ghost image follows the cursor.
   - whether Submit is needed. If the captcha submits itself on drop, `solveAnimalDrag()`
     would wait for a button that is gone, and that step must be removed.
   - whether Refresh loads a new canvas within 5 seconds.

## Existing bug, not fixed here

`apiCall()` builds its error from `resp.text()` without `await`, so API failures log as
`API error: [object Promise]`. Adding `await` would show the real message for every captcha.
