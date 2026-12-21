// Run with: node --test tests/ods-view.test.js
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ODS = 'application/vnd.oasis.opendocument.spreadsheet'

// A tiny stand-in for the DOM: enough for the views
function fakeElement(tag) {
	return {
		tagName: tag.toUpperCase(),
		children: [],
		append(...items) { this.children.push(...items) },
		replaceChildren(...items) { this.children = items },
	}
}

// Loads js/script.js without starting the app; fetch answers with reply(url, options)
function load(reply) {
	let source = fs.readFileSync(path.join(__dirname, '..', 'js', 'script.js'), 'utf8')
	const end = source.lastIndexOf('})()')
	source = source.slice(0, end)
		+ '\tglobalThis.__testing = { viewFor, showDocx, showPicture, showText, setUrls: (value) => { urls = value } }\n'
		+ source.slice(end)
	const context = {
		document: {
			readyState: 'loading',
			addEventListener() {},
			createElement: fakeElement,
			head: { dataset: { requesttoken: 'r' } },
		},
		navigator: { userAgent: '' },
		URLSearchParams,
		URL,
		console,
		requests: [],
		fetch: async (url, options) => {
			context.requests.push({ url, options })
			return reply(url, options)
		},
	}
	context.window = context
	context.globalThis = context
	vm.createContext(context)
	vm.runInContext(source, context)
	context.__testing.setUrls({
		dav: '/remote.php/dav/files/alice',
		preview: '/core/preview',
		docx: '/apps/keeporsweep/docx/0',
		pdf: '',
	})
	context.__testing.requests = context.requests
	return context.__testing
}

const json = (body) => ({ ok: true, status: 200, json: async () => body })

async function show(reply, file = { id: 1230, path: '/My docs/a & b #1.ods', mime: ODS, size: 5000 }) {
	const testing = load(reply)
	const view = fakeElement('div')
	await testing.viewFor(file)(view, file)
	return { view, requests: testing.requests }
}

test('an OpenDocument spreadsheet gets the server text view, and other spreadsheets stay as they were', () => {
	const { viewFor, showDocx, showPicture, showText } = load(() => json({}))
	assert.strictEqual(viewFor({ mime: ODS }), showDocx)
	assert.strictEqual(viewFor({ mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), showPicture)
	assert.strictEqual(viewFor({ mime: 'application/vnd.ms-excel' }), showPicture)
	assert.strictEqual(viewFor({ mime: 'text/csv' }), showText)
})

test('the text is fetched from the docx route by file id and shown as it comes', async () => {
	const text = 'Sheet1\nName\t\tTotal\nTom & Jerry <3\t\t42\nSheet 2\né 😀'
	const { view, requests } = await show(() => json({ text, cut: false }))
	assert.strictEqual(requests.length, 1)
	assert.strictEqual(requests[0].url, '/apps/keeporsweep/docx/1230')
	assert.strictEqual(requests[0].options.headers.requesttoken, 'r')
	assert.strictEqual(view.children.length, 1)
	assert.strictEqual(view.children[0].tagName, 'PRE')
	assert.strictEqual(view.children[0].textContent, text)
})

test('a cut text gets the note that it was cut', async () => {
	const { view } = await show(() => json({ text: 'Sheet1\nLong', cut: true }))
	assert.strictEqual(view.children[0].textContent, 'Sheet1\nLong\n\n(First 64 KB shown)')
})

test('a spreadsheet without text says so', async () => {
	const { view } = await show(() => json({ text: '', cut: false }))
	assert.strictEqual(view.children[0].textContent, '(Empty spreadsheet)')
})

test('a spreadsheet that cannot be read falls back to the preview, without an error', async () => {
	for (const reply of [
		() => ({ ok: false, status: 415 }),
		() => ({ ok: false, status: 404 }),
		() => { throw new TypeError('Network down') },
	]) {
		const { view } = await show(reply)
		assert.strictEqual(view.children.length, 1)
		assert.strictEqual(view.children[0].tagName, 'IMG')
		assert.match(view.children[0].src, /^\/core\/preview\?fileId=1230&/)
	}
})
