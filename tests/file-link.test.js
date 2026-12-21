// Run with: node --test tests/file-link.test.js
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ORIGIN = 'https://cloud.example.com'

// A tiny stand-in for the DOM: enough for building the path line of a card
function fakeElement(tag) {
	return {
		tagName: tag.toUpperCase(),
		children: [],
		attributes: {},
		listeners: {},
		style: {},
		append(...items) { this.children.push(...items) },
		addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) },
		setAttribute(name, value) { this.attributes[name] = String(value) },
		get firstChild() { return this.children[0] },
		focus() {},
		remove() { this.removed = true },
		// Returns whether the default action, such as following the link, still happens
		dispatch(type, properties) {
			const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...properties }
			;(this.listeners[type] || []).forEach((listener) => listener(event))
			return !event.defaultPrevented
		},
		click() { this.clicked = this.dispatch('click') },
	}
}

// Loads js/script.js without starting the app and hands back its showPath()
function loadShowPath(userAgent) {
	let source = fs.readFileSync(path.join(__dirname, '..', 'js', 'script.js'), 'utf8')
	const end = source.lastIndexOf('})()')
	source = source.slice(0, end)
		+ '\tglobalThis.__testing = { showPath, davUrl, movedPath, setUrls: (value) => { urls = value }, setApp: (value) => { app = value } }\n'
		+ source.slice(end)
	const context = {
		document: {
			readyState: 'loading',
			addEventListener() {},
			createElement: fakeElement,
		},
		navigator: { userAgent },
		location: new URL(ORIGIN + '/apps/keeporsweep/'),
		URLSearchParams,
		URL,
		console,
		innerWidth: 800,
		innerHeight: 600,
		// Timers run only when a test says so
		timers: [],
		setTimeout(callback) { context.timers.push(callback); return context.timers.length },
		clearTimeout(id) { if (id) context.timers[id - 1] = null },
	}
	context.window = context
	context.globalThis = context
	vm.createContext(context)
	vm.runInContext(source, context)
	// As PageController.php fills them in for a user called "alice"
	context.__testing.setUrls({
		files: '/apps/keeporsweep/api/files',
		dav: '/remote.php/dav/files/alice',
		preview: '/core/preview',
		open: '/apps/files/',
		iphone: 'nextcloud://open-file?user=alice&link=' + encodeURIComponent(ORIGIN + '/index.php/f/'),
		pdf: '',
		trash: '/remote.php/dav/trashbin/alice',
	})
	context.__testing.runTimers = () => context.timers.splice(0).forEach((callback) => callback && callback())
	context.__testing.context = context
	context.__testing.app = fakeElement('div')
	context.__testing.setApp(context.__testing.app)
	return context.__testing
}

function nameLink(showPath, file) {
	const line = fakeElement('div')
	showPath(line, file)
	const link = line.children[line.children.length - 1]
	assert.strictEqual(link.className, 'name')
	return link
}

// Files opens a file either from its permalink /index.php/f/<id>,
// or from /apps/files/files/<id>?dir=<parent>&openfile=true
function assertOpensFile(href, file, parent) {
	const url = new URL(href, ORIGIN + '/apps/keeporsweep/')
	const permalink = url.pathname.replace(/\/+$/, '') === '/index.php/f/' + file.id
	const direct = url.pathname.replace(/\/+$/, '') === '/apps/files/files/' + file.id
		&& url.searchParams.get('dir') === parent
		&& url.searchParams.get('openfile') === 'true'
	assert.ok(permalink || direct,
		'link to ' + file.path + ' should open the file in Files, but is ' + href)
}

const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'

test('on desktop the name of a file in the top folder opens that file in Files', () => {
	const { showPath } = loadShowPath(DESKTOP)
	const file = { id: 42, path: '/notes.txt', mime: 'text/plain', size: 10, mtime: 0 }
	const link = nameLink(showPath, file)
	assert.strictEqual(link.target, '_blank')
	assertOpensFile(link.href, file, '/')
})

test('on desktop the name of a file in a subfolder, with spaces and special characters, opens that file in Files', () => {
	const { showPath } = loadShowPath(DESKTOP)
	const file = { id: 1234, path: '/Photos/Trip & Co #1/ü 50%.jpg', mime: 'image/jpeg', size: 10, mtime: 0 }
	const link = nameLink(showPath, file)
	assert.strictEqual(link.target, '_blank')
	assertOpensFile(link.href, file, '/Photos/Trip & Co #1')
})

test('folder links and the iPhone link stay as they were', () => {
	const desktop = loadShowPath(DESKTOP).showPath
	const folder = { id: 7, folder: true, path: '/Photos/Trip & Co #1' }
	assert.strictEqual(nameLink(desktop, folder).href,
		'/apps/files/?' + new URLSearchParams({ dir: folder.path }))

	const iphone = loadShowPath('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)').showPath
	const file = { id: 1234, path: '/Photos/a.jpg', mime: 'image/jpeg' }
	assert.strictEqual(nameLink(iphone, file).href,
		'nextcloud://open-file?user=alice&link=' + encodeURIComponent(ORIGIN + '/index.php/f/') + '1234')
})

test('a plain click on the file name still opens the file', () => {
	const { showPath, app } = loadShowPath(DESKTOP)
	const link = nameLink(showPath, { id: 42, path: '/notes.txt', mime: 'text/plain' })
	assert.strictEqual(link.dispatch('click'), true)
	assert.strictEqual(app.children.length, 0)
})

test('a right-click on the file name brings up Open and Move…, and Open opens the file', () => {
	const { showPath, app } = loadShowPath(DESKTOP)
	const link = nameLink(showPath, { id: 42, path: '/notes.txt', mime: 'text/plain' })
	assert.strictEqual(link.dispatch('contextmenu', { clientX: 10, clientY: 20 }), false)
	const menu = app.children[0]
	assert.strictEqual(menu.className, 'menu')
	assert.deepStrictEqual(menu.children.map((item) => item.textContent), ['Open', 'Move…'])
	menu.children[0].dispatch('click')
	assert.strictEqual(menu.removed, true)
	assert.strictEqual(link.clicked, true)
})

test('folder names have no menu', () => {
	const { showPath, app } = loadShowPath(DESKTOP)
	const line = fakeElement('div')
	showPath(line, { id: 7, folder: true, path: '/Photos/Trip' })
	for (const link of line.children.filter((child) => typeof child === 'object')) {
		assert.strictEqual(link.dispatch('contextmenu', {}), true)
	}
	assert.strictEqual(app.children.length, 0)
})

test('a moved file goes to the same name in the chosen folder, the top one too', () => {
	const { davUrl, movedPath } = loadShowPath(DESKTOP)
	const file = { path: '/Photos/Trip & Co #1/ü 50%.jpg' }
	assert.strictEqual(movedPath(file, '/'), '/ü 50%.jpg')
	assert.strictEqual(movedPath(file, ''), '/ü 50%.jpg')
	assert.strictEqual(movedPath(file, '/Old stuff/a?b'), '/Old stuff/a?b/ü 50%.jpg')
	assert.strictEqual(davUrl({ path: movedPath(file, '/') }), '/remote.php/dav/files/alice/%C3%BC%2050%25.jpg')
	assert.strictEqual(davUrl({ path: movedPath(file, '/Old stuff/a?b/') }),
		'/remote.php/dav/files/alice/Old%20stuff/a%3Fb/%C3%BC%2050%25.jpg')
})

test('a long press brings up the menu and does not also open the file; a short tap opens it', () => {
	const { showPath, app, runTimers } = loadShowPath(DESKTOP)
	const link = nameLink(showPath, { id: 42, path: '/notes.txt', mime: 'text/plain' })
	const touch = { touches: [{ clientX: 10, clientY: 20 }] }

	link.dispatch('touchstart', touch)
	assert.strictEqual(link.dispatch('touchend'), true)
	runTimers()
	assert.strictEqual(app.children.length, 0)
	assert.strictEqual(link.dispatch('click'), true)

	link.dispatch('touchstart', touch)
	runTimers()
	assert.strictEqual(app.children[0].className, 'menu')
	assert.strictEqual(link.dispatch('touchend'), false)
	assert.strictEqual(link.dispatch('click'), false)
})

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'

test('on iPhone a tap on the file name goes to the Nextcloud app by script after a timer, not as a followed link', () => {
	const { showPath, runTimers, context } = loadShowPath(IPHONE)
	const address = 'nextcloud://open-file?user=alice&link=' + encodeURIComponent(ORIGIN + '/index.php/f/') + '1234'
	const link = nameLink(showPath, { id: 1234, path: '/Photos/Trip & Co #1/ü 50%.jpg', mime: 'image/jpeg' })
	assert.strictEqual(link.href, address)
	const before = context.location.href
	assert.strictEqual(link.dispatch('click'), false, 'the link must not be followed by the tap itself')
	assert.strictEqual(context.location.href, before, 'the page must not leave inside the tap handler')
	runTimers()
	assert.strictEqual(context.location.href, address)
})

test('on iPhone Open in the menu goes to the Nextcloud app once, after a timer', () => {
	const { showPath, runTimers, context, app } = loadShowPath(IPHONE)
	const address = 'nextcloud://open-file?user=alice&link=' + encodeURIComponent(ORIGIN + '/index.php/f/') + '1234'
	const link = nameLink(showPath, { id: 1234, path: '/Photos/a.jpg', mime: 'image/jpeg' })
	const before = context.location.href
	link.dispatch('contextmenu', { clientX: 10, clientY: 20 })
	app.children[0].children[0].dispatch('click')
	assert.strictEqual(link.clicked, false, 'the link must not be followed by Open itself')
	assert.strictEqual(context.location.href, before)
	assert.strictEqual(context.timers.filter(Boolean).length, 1, 'one navigation only')
	runTimers()
	assert.strictEqual(context.location.href, address)
})

test('on iPhone a long press then the click that follows it does not go to the Nextcloud app', () => {
	const { showPath, runTimers, context, app } = loadShowPath(IPHONE)
	const link = nameLink(showPath, { id: 1234, path: '/Photos/a.jpg', mime: 'image/jpeg' })
	const before = context.location.href
	link.dispatch('touchstart', { touches: [{ clientX: 10, clientY: 20 }] })
	runTimers()
	assert.strictEqual(app.children[0].className, 'menu')
	assert.strictEqual(link.dispatch('touchend'), false)
	assert.strictEqual(link.dispatch('click'), false)
	runTimers()
	assert.strictEqual(context.location.href, before)
})

test('on desktop a click on the file name is not stopped and does not navigate by script', () => {
	const { showPath, runTimers, context } = loadShowPath(DESKTOP)
	const link = nameLink(showPath, { id: 42, path: '/notes.txt', mime: 'text/plain' })
	const before = context.location.href
	assert.strictEqual(link.dispatch('click'), true)
	runTimers()
	assert.strictEqual(context.location.href, before)
	assert.strictEqual(link.target, '_blank')
})
