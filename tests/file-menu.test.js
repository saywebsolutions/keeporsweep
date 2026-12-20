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
async function startApp({ files, folder = '', subfolders = false, excluded = [] }) {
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
	return { app, currentPath, nameLink, menu, key, pointerdown, moveTo, runTimers, requests }
}

function pile() {
	return [
		{ id: 1, path: '/Docs/a.bin', mime: 'application/octet-stream', size: 10, mtime: 0 },
		{ id: 2, path: '/Docs/b.bin', mime: 'application/octet-stream', size: 10, mtime: 0 },
	]
}

for (const [where, destination, expected] of [
	['outside the chosen folder', '/Other', '/Other/'],
	['into a subfolder of the chosen folder', '/Docs/Sub', '/Docs/Sub/'],
	['into the top folder', '/', '/'],
]) {
	test('with a folder chosen, a file moved ' + where + ' stays on the card with its new path', async () => {
		const { currentPath, moveTo } = await startApp({ files: pile(), folder: '/Docs', subfolders: false })
		const before = currentPath()
		assert.match(before, /^\/Docs\/[ab]\.bin$/)
		const moved = expected + before.slice('/Docs/'.length)
		await moveTo(destination)
		assert.strictEqual(currentPath(), moved,
			'the moved file should stay on the card, but the card now shows ' + currentPath())
	})
}

test('with no folder chosen, a moved file stays on the card as before', async () => {
	const { currentPath, moveTo } = await startApp({ files: pile() })
	const before = currentPath()
	await moveTo('/Other')
	assert.strictEqual(currentPath(), '/Other' + before.slice(before.lastIndexOf('/')))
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
