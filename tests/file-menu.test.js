// Run with: node --test tests/file-menu.test.js
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ORIGIN = 'https://cloud.example.com'
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'

// A small stand-in for the DOM: enough to start the app and deal cards
function fakeElement(tag) {
	const element = {
		tagName: String(tag).toUpperCase(),
		children: [],
		parent: null,
		listeners: {},
		attributes: {},
		style: {},
		dataset: {},
		selected: {},
		textContent: '',
		classList: { add() {}, remove() {}, contains() { return false } },
		append(...items) {
			for (const item of items) {
				if (item && typeof item === 'object') {
					item.parent = this
				}
				this.children.push(item)
			}
		},
		prepend(...items) {
			for (const item of items) {
				if (item && typeof item === 'object') {
					item.parent = this
				}
			}
			this.children.unshift(...items)
		},
		replaceChildren(...items) { this.children = []; this.append(...items) },
		remove() {
			this.removed = true
			if (this.parent) {
				this.parent.children = this.parent.children.filter((child) => child !== this)
				this.parent = null
			}
		},
		addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) },
		setAttribute(name, value) { this.attributes[name] = String(value) },
		querySelector(selector) { return (this.selected[selector] ||= fakeElement('div')) },
		querySelectorAll() { return [] },
		closest() { return null },
		contains(other) {
			for (let node = other; node; node = node.parent) {
				if (node === this) return true
			}
			return false
		},
		cloneNode() { return fakeElement(tag) },
		get firstChild() { return this.children[0] },
		focus() {},
		blur() {},
		dispatch(type, properties) {
			const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...properties }
			;(this.listeners[type] || []).forEach((listener) => listener(event))
			return !event.defaultPrevented
		},
		click() { this.clicked = this.dispatch('click') },
	}
	return element
}

// Starts js/script.js on a fake page with the given files and chosen folder
async function startApp({ files, folder = '', subfolders = false, excluded = [], moveStatus = 201, deleteStatus = 204 }) {
	const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'script.js'), 'utf8')
	const app = fakeElement('div')
	app.dataset = {
		files: '/apps/keeporsweep/api/files',
		dav: '/remote.php/dav/files/alice',
		preview: '/core/preview',
		open: '/apps/files/',
		iphone: '',
		pdf: '',
		trash: '/remote.php/dav/trashbin/alice',
	}
	const stack = app.querySelector('.stack')
	const template = fakeElement('template')
	template.content = { firstElementChild: fakeElement('div') }
	const docListeners = {}
	const requests = []
	const page = { address: '' }
	let picked = null
	const server = { deleteStatus }
	const context = {
		document: {
			readyState: 'loading',
			head: { dataset: { requesttoken: 't' } },
			body: fakeElement('body'),
			activeElement: null,
			addEventListener(type, listener) { (docListeners[type] ||= []).push(listener) },
			createElement: fakeElement,
			getElementById: (id) => id === 'keeporsweep' ? app : template,
		},
		navigator: { userAgent: DESKTOP },
		location: { origin: ORIGIN, pathname: '/apps/keeporsweep/', search: '', hash: '' },
		history: { state: null, replaceState(state, title, url) { page.address = url } },
		OC: {
			dialogs: {
				FILEPICKER_TYPE_MOVE: 2,
				filepicker(title, callback) { picked = callback },
			},
		},
		async fetch(url, options = {}) {
			requests.push({ url, options })
			if (url === app.dataset.files) {
				return {
					ok: true,
					status: 200,
					json: async () => ({ icons: {}, excluded, folder, subfolders, hasPlantKey: false, files }),
				}
			}
			if (options.method === 'MOVE') {
				if (moveStatus === 'offline') {
					throw new TypeError('Failed to fetch')
				}
				return { ok: moveStatus < 300, status: moveStatus, text: async () => '' }
			}
			if (options.method === 'DELETE') {
				return { ok: server.deleteStatus < 300, status: server.deleteStatus, text: async () => '' }
			}
			return { ok: true, status: 201, json: async () => ({}), text: async () => '' }
		},
		URLSearchParams,
		URL,
		Intl,
		Date,
		console,
		innerWidth: 800,
		innerHeight: 600,
		timers: [],
		setTimeout(callback) { context.timers.push(callback); return context.timers.length },
		clearTimeout(id) { if (id) context.timers[id - 1] = null },
		confirm: () => true,
		addEventListener() {},
	}
	context.window = context
	context.globalThis = context
	vm.createContext(context)
	vm.runInContext(source, context)
	await Promise.all((docListeners.DOMContentLoaded || []).map((start) => start()))

	const currentPath = () => decodeURIComponent(page.address.slice(1))
	// The cards are prepended: the one on top is the last
	const currentCard = () => stack.children[stack.children.length - 1]
	const nameLink = () => {
		const line = currentCard().querySelector('.path')
		const link = line.children[line.children.length - 1]
		assert.strictEqual(link.className, 'name')
		return link
	}
	const menu = () => app.children.find((child) => child && child.className === 'menu')
	const key = (name, target = context.document.body) => {
		const event = { key: name, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
		;(docListeners.keydown || []).forEach((listener) => listener(event))
		return event
	}
	const pointerdown = (target, properties = {}) => {
		const event = { type: 'pointerdown', target, ...properties }
		;(docListeners.pointerdown || []).forEach((listener) => listener(event))
	}
	const moveTo = async (destination) => {
		nameLink().dispatch('contextmenu', { clientX: 10, clientY: 20 })
		menu().children[1].dispatch('click')
		assert.ok(picked, 'the folder picker should open')
		picked(destination)
		// let the MOVE request settle
		for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
	}
	const runTimers = () => context.timers.splice(0).forEach((callback) => callback && callback())
	const settle = async () => {
		for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
	}
	const button = (name) => app.querySelector('.' + name)
	return { app, currentPath, nameLink, menu, key, pointerdown, moveTo, runTimers, requests, settle, button, server }
}

function pile() {
	return [
		{ id: 1, path: '/Docs/a.bin', mime: 'application/octet-stream', size: 10, mtime: 0 },
		{ id: 2, path: '/Docs/b.bin', mime: 'application/octet-stream', size: 10, mtime: 0 },
	]
}

// The MOVE request sent for the file at the given path
function moveRequest(requests, from) {
	return requests.find(({ url, options }) => options.method === 'MOVE'
		&& url === '/remote.php/dav/files/alice' + from)
}

for (const [where, destination, expected] of [
	['outside the chosen folder', '/Other', '/Other/'],
	['into a subfolder of the chosen folder', '/Docs/Sub', '/Docs/Sub/'],
	['into the top folder', '/', '/'],
]) {
	test('with a folder chosen, a file moved ' + where + ' is kept and the next file comes up', async () => {
		const { currentPath, moveTo, requests, button } = await startApp({ files: pile(), folder: '/Docs', subfolders: false })
		const before = currentPath()
		assert.match(before, /^\/Docs\/[ab]\.bin$/)
		const moved = expected + before.slice('/Docs/'.length)
		await moveTo(destination)
		const request = moveRequest(requests, before)
		assert.ok(request, 'a MOVE request should be sent for ' + before)
		assert.strictEqual(request.options.headers.Destination, 'https://cloud.example.com/remote.php/dav/files/alice' + moved)
		assert.notStrictEqual(currentPath(), before, 'the next file should come up')
		assert.notStrictEqual(currentPath(), moved)
		assert.match(currentPath(), /^\/Docs\/[ab]\.bin$/)
		assert.strictEqual(button('undo').textContent, 'Undo Keep')
	})
}

test('with no folder chosen, a moved file is kept and the next file comes up', async () => {
	const { currentPath, moveTo, requests, button } = await startApp({ files: pile() })
	const before = currentPath()
	await moveTo('/Other')
	assert.ok(moveRequest(requests, before))
	assert.match(currentPath(), /^\/Docs\/[ab]\.bin$/)
	assert.notStrictEqual(currentPath(), before)
	assert.strictEqual(button('undo').textContent, 'Undo Keep')
})

test('undo after a move brings the file back at its new path without moving it back', async () => {
	const { currentPath, moveTo, requests, button, settle } = await startApp({ files: pile() })
	const before = currentPath()
	const moved = '/Other' + before.slice(before.lastIndexOf('/'))
	await moveTo('/Other')
	const moves = requests.filter(({ options }) => options.method === 'MOVE').length
	button('undo').click()
	await settle()
	assert.strictEqual(currentPath(), moved)
	assert.strictEqual(requests.filter(({ options }) => options.method === 'MOVE').length, moves,
		'undo should not move the file back')
	assert.strictEqual(button('undo').textContent, 'Undo')

	// Sweep works on the new path
	button('sweep').click()
	await settle()
	assert.ok(requests.some(({ url, options }) => options.method === 'DELETE'
		&& url === '/remote.php/dav/files/alice' + moved), 'sweep should delete the file at its new path')
})

test('keep works on a moved file brought back by undo, and it does not come up again', async () => {
	const { app, currentPath, moveTo, button, settle } = await startApp({ files: pile() })
	const before = currentPath()
	const moved = '/Other' + before.slice(before.lastIndexOf('/'))
	await moveTo('/Other')
	const other = currentPath()
	button('undo').click()
	await settle()
	assert.strictEqual(currentPath(), moved)
	button('keep').click()
	assert.strictEqual(currentPath(), other)
	button('keep').click()
	assert.strictEqual(app.querySelector('.message').hidden, false,
		'no file should be left, the moved one should not come up again, but the card shows ' + currentPath())
	assert.match(app.querySelector('.message').textContent, /^That’s all!/)
})

for (const [what, options, destination] of [
	['cancelling the picker', {}, null],
	['a name clash', { moveStatus: 412 }, '/Other'],
	['a failed move', { moveStatus: 500 }, '/Other'],
	['a move that cannot reach the server', { moveStatus: 'offline' }, '/Other'],
]) {
	test('after ' + what + ' the file stays on the card and nothing is kept', async () => {
		const { app, currentPath, moveTo, button } = await startApp({ files: pile(), ...options })
		const before = currentPath()
		await moveTo(destination)
		assert.strictEqual(currentPath(), before)
		assert.strictEqual(button('undo').textContent, 'Undo')
		assert.strictEqual(button('undo').disabled, true)
		if (destination) {
			const error = app.querySelector('.error')
			assert.notStrictEqual(error.querySelector('.error-text').textContent, '', 'the problem should be shown')
			assert.strictEqual(error.hidden, false)
			error.querySelector('.dismiss').click()
			assert.strictEqual(error.hidden, true, 'the × should hide the problem')
			assert.strictEqual(error.querySelector('.error-text').textContent, '')
		}
	})
}

test('a file moved into an excluded folder leaves the pile with nothing to undo', async () => {
	const { currentPath, moveTo, button } = await startApp({ files: pile(), excluded: ['/Private'] })
	const before = currentPath()
	await moveTo('/Private')
	assert.match(currentPath(), /^\/Docs\/[ab]\.bin$/)
	assert.notStrictEqual(currentPath(), before)
	assert.strictEqual(button('undo').textContent, 'Undo')
})

test('Tab closes the menu on the file name', async () => {
	const { nameLink, menu, key } = await startApp({ files: pile() })
	nameLink().dispatch('contextmenu', { clientX: 10, clientY: 20 })
	const open = menu()
	assert.ok(open)
	key('Tab', open.children[0])
	assert.strictEqual(open.removed, true, 'Tab should close the menu')
	assert.strictEqual(menu(), undefined)
})

test('after a long press brings up the menu and a tap outside closes it, a mouse click on the name opens the file', async () => {
	const { app, nameLink, menu, pointerdown, runTimers } = await startApp({ files: pile() })
	const link = nameLink()
	link.dispatch('touchstart', { touches: [{ clientX: 10, clientY: 20 }] })
	runTimers()
	const open = menu()
	assert.ok(open, 'the long press should bring up the menu')
	// The finger lifts without a click following, then a tap outside the menu closes it
	pointerdown(app, { pointerType: 'touch' })
	assert.strictEqual(open.removed, true)
	// A plain mouse click on the name
	pointerdown(link, { pointerType: 'mouse' })
	link.dispatch('pointerdown', { pointerType: 'mouse' })
	assert.strictEqual(link.dispatch('click', { pointerType: 'mouse' }), true,
		'the click should open the file, but it was blocked')
})

test('a failed sweep shows its message with a ×, which hides it; the next error shows again, a success clears it', async () => {
	const files = [...pile(), { id: 3, path: '/Docs/c.bin', mime: 'application/octet-stream', size: 10, mtime: 0 }]
	const { app, currentPath, button, settle, server } = await startApp({ files, deleteStatus: 500 })
	const error = app.querySelector('.error')
	const text = error.querySelector('.error-text')
	const dismiss = error.querySelector('.dismiss')
	const page = fs.readFileSync(path.join(__dirname, '..', 'templates', 'index.php'), 'utf8')
	assert.match(page, /<p class="error" hidden><span class="error-text" role="alert"><\/span><button type="button" class="dismiss" aria-label="Dismiss">×<\/button><\/p>/,
		'the error line starts hidden; only its text is the alert, so "Dismiss" is not read with it')

	const first = currentPath()
	button('sweep').click()
	await settle()
	assert.strictEqual(text.textContent, 'Could not sweep ' + first + '. It is still in your files.')
	assert.strictEqual(error.hidden, false)
	const shown = currentPath()
	dismiss.click()
	assert.strictEqual(error.hidden, true)
	assert.strictEqual(text.textContent, '')
	assert.strictEqual(currentPath(), shown, 'the × should not keep or sweep the open file')

	const second = currentPath()
	button('sweep').click()
	await settle()
	assert.strictEqual(text.textContent, 'Could not sweep ' + second + '. It is still in your files.')
	assert.strictEqual(error.hidden, false, 'a new error should show again after a dismissed one')

	server.deleteStatus = 204
	button('sweep').click()
	await settle()
	assert.strictEqual(text.textContent, '')
	assert.strictEqual(error.hidden, true, 'a later success should clear the message')
})
