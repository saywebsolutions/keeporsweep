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
		append(...items) { this.children.push(...items) },
		addEventListener() {},
		setAttribute(name, value) { this.attributes[name] = String(value) },
	}
}

// Loads js/script.js without starting the app and hands back its showPath()
function loadShowPath(userAgent) {
	let source = fs.readFileSync(path.join(__dirname, '..', 'js', 'script.js'), 'utf8')
	const end = source.lastIndexOf('})()')
	source = source.slice(0, end)
		+ '\tglobalThis.__testing = { showPath, setUrls: (value) => { urls = value } }\n'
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
	return context.__testing.showPath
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
	const showPath = loadShowPath(DESKTOP)
	const file = { id: 42, path: '/notes.txt', mime: 'text/plain', size: 10, mtime: 0 }
	const link = nameLink(showPath, file)
	assert.strictEqual(link.target, '_blank')
	assertOpensFile(link.href, file, '/')
})

test('on desktop the name of a file in a subfolder, with spaces and special characters, opens that file in Files', () => {
	const showPath = loadShowPath(DESKTOP)
	const file = { id: 1234, path: '/Photos/Trip & Co #1/ü 50%.jpg', mime: 'image/jpeg', size: 10, mtime: 0 }
	const link = nameLink(showPath, file)
	assert.strictEqual(link.target, '_blank')
	assertOpensFile(link.href, file, '/Photos/Trip & Co #1')
})

test('folder links and the iPhone link stay as they were', () => {
	const desktop = loadShowPath(DESKTOP)
	const folder = { id: 7, folder: true, path: '/Photos/Trip & Co #1' }
	assert.strictEqual(nameLink(desktop, folder).href,
		'/apps/files/?' + new URLSearchParams({ dir: folder.path }))

	const iphone = loadShowPath('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')
	const file = { id: 1234, path: '/Photos/a.jpg', mime: 'image/jpeg' }
	assert.strictEqual(nameLink(iphone, file).href,
		'nextcloud://open-file?user=alice&link=' + encodeURIComponent(ORIGIN + '/index.php/f/') + '1234')
})
