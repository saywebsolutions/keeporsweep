// Run with: node --test tests/tabs.test.js
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// A tiny stand-in for the DOM: enough for the Tabs card and its buttons
function fakeElement(tag) {
	const element = {
		tagName: tag.toUpperCase(),
		children: [],
		attributes: {},
		listeners: {},
		classes: new Set(),
		append(...items) { adopt(this, items); this.children.push(...items) },
		prepend(...items) { adopt(this, items); this.children.unshift(...items) },
		after(item) {
			adopt(this.parent, [item])
			this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, item)
		},
		addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) },
		setAttribute(name, value) { this.attributes[name] = String(value) },
		blur() {},
		dataset: {},
		remove() {
			this.removed = true
			if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
		},
		replaceWith(other) { this.replacedWith = other },
		focus() { this.focused = true },
		querySelector() { return null },
		querySelectorAll(selector) {
			const found = []
			const walk = (item) => {
				for (const child of item.children || []) {
					if (child.tagName === selector.toUpperCase()) found.push(child)
					walk(child)
				}
			}
			walk(this)
			return found
		},
	}
	element.classList = { add: (name) => element.classes.add(name) }
	Object.defineProperty(element, 'innerHTML', { set() { throw new Error('innerHTML must not be used') } })
	return element
}

function adopt(parent, items) {
	for (const item of items) if (typeof item === 'object') item.parent = parent
}

// What a ResizeObserver would call when the card's size changes
const resizeCallbacks = []

// Loads js/script.js without starting the app and hands back its Tabs functions
function load(fetch) {
	let source = fs.readFileSync(path.join(__dirname, '..', 'js', 'script.js'), 'utf8')
	const end = source.lastIndexOf('})()')
	source = source.slice(0, end)
		+ '\tglobalThis.__testing = { isWebLink, siteName, countText, tabLinks, tabCard, saveTabState, loadTabs, decideTab, skipTab, undoTab,'
		+ ' setUp: (elements) => { ({ stack, message, error, sweepButton, skipButton, keepButton, undoButton } = elements); urls = elements.urls },'
		+ ' state: () => ({ tabPile, tabCurrent, tabDecisions }), saves: () => tabSaves }\n'
		+ source.slice(end)
	const context = {
		document: {
			readyState: 'loading',
			addEventListener() {},
			createElement: fakeElement,
			head: { dataset: { requesttoken: 't' } },
		},
		URL,
		URLSearchParams,
		AbortSignal,
		location: { href: 'https://cloud.example/apps/keeporsweep/tabs', origin: 'https://cloud.example' },
		OC: { linkToOCS: (service, version) => 'https://cloud.example/ocs/v' + version + '.php/' + service + '/' },
		console,
		fetch,
		setTimeout() {},
		ResizeObserver: class { constructor(callback) { resizeCallbacks.push(callback) } observe() {} },
		getComputedStyle: () => ({ rowGap: '16px' }),
	}
	context.globalThis = context
	vm.createContext(context)
	vm.runInContext(source, context)
	return context.__testing
}

// Sets the app up as start() does in Tabs mode, with fake elements
function setUp(tabs) {
	const errorText = fakeElement('span')
	const error = fakeElement('p')
	error.hidden = true
	error.querySelector = () => errorText
	const elements = {
		stack: fakeElement('div'),
		message: fakeElement('p'),
		error,
		errorText,
		sweepButton: fakeElement('button'),
		skipButton: fakeElement('button'),
		keepButton: fakeElement('button'),
		undoButton: fakeElement('button'),
		urls: { tabsLinks: '/tabs/links', tabsState: '/tabs/state' },
	}
	tabs.setUp(elements)
	return elements
}

function shown(tabs) {
	const current = tabs.state().tabCurrent
	return current && current.link.url
}

const EXPORTS = ['bookmarks.html']

test('a link without a title shows its site name, without www.', () => {
	const { tabCard } = load()
	const card = tabCard({ url: 'https://www.example.com/page?a=1', title: '' }, 1, 1)
	assert.strictEqual(card.children[0].children[0].textContent, 'example.com')
	assert.strictEqual(tabCard({ url: 'http://sub.example.org/', title: '' }, 1, 1).children[0].children[0].textContent, 'sub.example.org')
})

test('the title is plain text, never HTML', () => {
	const { tabCard } = load()
	const title = '<img src=x onerror=alert(1)> & more'
	const card = tabCard({ url: 'https://example.com/', title }, 1, 1)
	const heading = card.children[0].children[0]
	assert.strictEqual(heading.textContent, title)
	assert.strictEqual(heading.children.length, 0)
})

test('the link keeps its address exactly, a raw & included, and opens in a new tab', () => {
	const { tabCard } = load()
	const url = 'https://example.com/a?x=1&y=2'
	const link = tabCard({ url, title: 'A' }, 1, 1).children[0].children[1]
	assert.strictEqual(link.tagName, 'A')
	assert.strictEqual(link.attributes.href, url)
	assert.strictEqual(link.textContent, url)
	assert.strictEqual(link.target, '_blank')
	assert.strictEqual(link.rel, 'noopener noreferrer')
})

test('the card has no site icon and an empty place for actions', () => {
	const { tabCard } = load()
	const card = tabCard({ url: 'https://example.com/', title: 'A' }, 1, 1)
	const all = (element) => [element, ...element.children.flatMap((child) => typeof child === 'object' ? all(child) : [])]
	assert.ok(!all(card).some((element) => element.tagName === 'IMG'))
	const room = card.children[card.children.length - 1]
	assert.strictEqual(room.className, 'tab-actions')
	assert.strictEqual(room.children.length, 0)
})

test('every http and https link can come up, and no other', () => {
	const { isWebLink, tabLinks } = load()
	assert.ok(isWebLink('https://example.com/'))
	assert.ok(isWebLink('HTTP://example.com/'))
	for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/', 'file:///etc/passwd', 'not a url', '']) {
		assert.ok(!isWebLink(url), url)
	}
	const links = [
		{ url: 'https://example.com/a' },
		{ url: 'javascript:alert(1)' },
		{ url: 'ftp://example.com/file' },
		{ url: 'http://example.org/b' },
	]
	assert.deepStrictEqual(tabLinks(links).map((link) => link.url), ['https://example.com/a', 'http://example.org/b'])
})

test('the count says how many are undecided of how many', () => {
	const { countText, tabCard } = load()
	assert.strictEqual(countText(1204, 1616), (1204).toLocaleString() + ' of ' + (1616).toLocaleString() + ' undecided')
	assert.strictEqual(countText(1, 3), '1 of 3 undecided')
	assert.strictEqual(tabCard({ url: 'https://example.com/', title: 'A' }, 2, 5).children[1].textContent, '2 of 5 undecided')
})

test('saves run one after another in the order made, and a failed one does not stop the rest', async () => {
	const calls = []
	const fetch = (url, options) => new Promise((resolve) => {
		calls.push({ body: JSON.parse(options.body), resolve })
	})
	const tabs = load(fetch)
	setUp(tabs)
	const results = [
		tabs.saveTabState('https://example.com/1', 'kept'),
		tabs.saveTabState('https://example.com/2', 'swept'),
		tabs.saveTabState('https://example.com/1', 'undecided'),
	].map((promise) => promise.then(() => 'ok', () => 'failed'))
	const settle = () => new Promise((resolve) => setImmediate(resolve))
	await settle()
	assert.strictEqual(calls.length, 1, 'the second waits for the first')
	calls[0].resolve({ ok: false, status: 500 })
	await settle()
	assert.strictEqual(calls.length, 2)
	calls[1].resolve({ ok: true })
	await settle()
	assert.strictEqual(calls.length, 3)
	calls[2].resolve({ ok: true })
	assert.deepStrictEqual(await Promise.all(results), ['failed', 'ok', 'ok'])
	assert.deepStrictEqual(calls.map(({ body }) => body), [
		{ url: 'https://example.com/1', state: 'kept' },
		{ url: 'https://example.com/2', state: 'swept' },
		{ url: 'https://example.com/1', state: 'undecided' },
	])
})

test('keep, sweep and undo save the state, count down and come back', async () => {
	const saved = []
	let fail = false
	const fetch = async (url, options) => {
		if (url === '/tabs/links') {
			return {
				ok: true,
				json: async () => ({
					exports: EXPORTS,
					links: [
						{ url: 'https://example.com/1', title: 'One', state: 'undecided'},
						{ url: 'https://example.com/2', title: 'Two', state: 'undecided'},
						{ url: 'https://example.com/3', title: 'Three', state: 'kept'},
						{ url: 'javascript:alert(1)', title: 'Script', state: 'undecided'},
					],
				}),
			}
		}
		saved.push(JSON.parse(options.body))
		return { ok: !fail, status: fail ? 500 : 200 }
	}
	const tabs = load(fetch)
	const elements = setUp(tabs)
	await tabs.loadTabs()
	const first = shown(tabs)
	assert.match(tabs.state().tabCurrent.card.children[1].textContent, /^2 of 3 undecided$/)

	tabs.decideTab('kept')
	const second = shown(tabs)
	assert.notStrictEqual(second, first)
	assert.match(tabs.state().tabCurrent.card.children[1].textContent, /^1 of 3 undecided$/)
	tabs.decideTab('swept')
	assert.strictEqual(shown(tabs), null)
	assert.strictEqual(elements.message.hidden, false)
	assert.strictEqual(elements.message.textContent, 'That’s all!')
	await tabs.saves()
	assert.deepStrictEqual(saved.splice(0), [{ url: first, state: 'kept' }, { url: second, state: 'swept' }])

	tabs.undoTab()
	assert.strictEqual(shown(tabs), second)
	assert.strictEqual(elements.undoButton.textContent, 'Undo Keep')
	tabs.undoTab()
	assert.strictEqual(shown(tabs), first)
	assert.match(tabs.state().tabCurrent.card.children[1].textContent, /^2 of 3 undecided$/)
	assert.strictEqual(elements.undoButton.disabled, true)
	await tabs.saves()
	assert.deepStrictEqual(saved.splice(0), [{ url: second, state: 'undecided' }, { url: first, state: 'undecided' }])

	// A save that fails puts the link back and leaves it out of Undo
	fail = true
	tabs.decideTab('swept')
	assert.notStrictEqual(shown(tabs), first)
	await tabs.saves()
	await new Promise((resolve) => setImmediate(resolve))
	assert.strictEqual(shown(tabs), first)
	assert.strictEqual(tabs.state().tabDecisions.length, 0)
	assert.strictEqual(elements.error.hidden, false)
	assert.match(elements.errorText.textContent, /Could not save/)
})

test('the empty notes say what to do', async () => {
	for (const [exports, note] of [
		[[], /bookmark export in \/keeporsweep\/tabs/],
		[['b.html'], /^That’s all!$/],
	]) {
		const tabs = load(async () => ({ ok: true, json: async () => ({ exports, links: [] }) }))
		const elements = setUp(tabs)
		await tabs.loadTabs()
		assert.strictEqual(elements.message.hidden, false)
		assert.match(elements.message.textContent, note)
		assert.doesNotMatch(elements.message.textContent, /Settings/)
	}
})

// Three undecided links, those for which present() holds as if their export is there;
// every request but GET /tabs/links is recorded
function skipSetUp(present = () => true) {
	const sent = []
	const states = {}
	const tabs = load(async (url, options) => {
		if (url === '/tabs/links') {
			return {
				ok: true,
				json: async () => ({
					exports: EXPORTS,
					links: [1, 2, 3].filter((n) => present(n)).map((n) => {
						const link = 'https://example.com/' + n
						return { url: link, title: 'T' + n, state: states[link] || 'undecided' }
					}),
				}),
			}
		}
		const body = JSON.parse(options.body)
		sent.push(body)
		states[body.url] = body.state
		return { ok: true }
	})
	return { tabs, sent, elements: setUp(tabs) }
}

const countOf = (tabs) => tabs.state().tabCurrent.card.children[1].textContent

test('skip brings up the next link, leaves the count and sends nothing', async () => {
	const { tabs, sent, elements } = skipSetUp()
	await tabs.loadTabs()
	assert.strictEqual(elements.skipButton.hidden, false)
	assert.strictEqual(elements.skipButton.disabled, false)
	const first = shown(tabs)
	assert.strictEqual(countOf(tabs), '3 of 3 undecided')
	tabs.skipTab()
	assert.notStrictEqual(shown(tabs), first)
	assert.strictEqual(countOf(tabs), '3 of 3 undecided')
	tabs.decideTab('kept')
	assert.strictEqual(countOf(tabs), '2 of 3 undecided')
	await tabs.saves()
	assert.strictEqual(sent.length, 1)
	assert.strictEqual(sent[0].state, 'kept')
	assert.strictEqual(tabs.state().tabCurrent.link.state, 'undecided')
})

test('a skipped link does not come back in the same visit, after undos or a reload of the list', async () => {
	const { tabs } = skipSetUp()
	await tabs.loadTabs()
	const skipped = shown(tabs)
	tabs.skipTab()
	const seen = []
	tabs.decideTab('kept')
	tabs.undoTab()
	seen.push(shown(tabs))
	tabs.decideTab('swept')
	seen.push(shown(tabs))
	await tabs.saves()
	await tabs.loadTabs() // as after a new export
	assert.ok(!tabs.state().tabPile.some((link) => link.url === skipped))
	seen.push(shown(tabs))
	assert.ok(!seen.includes(skipped))
	assert.strictEqual(countOf(tabs), '2 of 3 undecided')

	const fresh = skipSetUp()
	await fresh.tabs.loadTabs()
	assert.strictEqual(fresh.tabs.state().tabPile.length + 1, 3, 'a page reload forgets skips')
})

test('undo brings a skipped link back without a request, and a mix is undone newest first', async () => {
	const { tabs, sent, elements } = skipSetUp()
	await tabs.loadTabs()
	const order = []
	order.push(shown(tabs))
	tabs.skipTab()
	assert.strictEqual(elements.undoButton.textContent, 'Undo Skip')
	tabs.undoTab()
	assert.strictEqual(shown(tabs), order[0])
	assert.strictEqual(tabs.state().tabCurrent.card.classes.has('back-skipped'), true)
	assert.strictEqual(countOf(tabs), '3 of 3 undecided')
	await tabs.saves()
	assert.deepStrictEqual(sent, [])

	tabs.decideTab('kept')
	order.push(shown(tabs))
	tabs.skipTab()
	order.push(shown(tabs))
	tabs.decideTab('swept')
	assert.strictEqual(shown(tabs), null)
	assert.strictEqual(elements.undoButton.textContent, 'Undo Sweep')
	tabs.undoTab()
	assert.strictEqual(shown(tabs), order[2])
	assert.strictEqual(elements.undoButton.textContent, 'Undo Skip')
	tabs.undoTab()
	assert.strictEqual(shown(tabs), order[1])
	assert.strictEqual(elements.undoButton.textContent, 'Undo Keep')
	tabs.undoTab()
	assert.strictEqual(shown(tabs), order[0])
	assert.strictEqual(countOf(tabs), '3 of 3 undecided')
	await tabs.saves()
	assert.deepStrictEqual(sent.map((body) => body.state), ['kept', 'swept', 'undecided', 'undecided'])
})

test('with only skipped links left the note says how many, and undo brings one back', async () => {
	const { tabs, elements } = skipSetUp()
	await tabs.loadTabs()
	tabs.skipTab()
	tabs.decideTab('kept')
	const last = shown(tabs)
	tabs.skipTab()
	assert.strictEqual(shown(tabs), null)
	assert.strictEqual(elements.message.hidden, false)
	assert.strictEqual(elements.message.textContent, 'That’s all for now. 2 skipped: reload to see them again.')
	assert.strictEqual(elements.skipButton.disabled, true)
	tabs.skipTab() // nothing on the card: nothing happens
	assert.strictEqual(tabs.state().tabDecisions.length, 3)
	tabs.undoTab()
	assert.strictEqual(shown(tabs), last)
	assert.strictEqual(elements.message.hidden, true)
})

test('a skipped link whose export is gone is not counted as skipped', async () => {
	let present = () => true
	const { tabs, elements } = skipSetUp((n) => present(n))
	await tabs.loadTabs()
	const skipped = Number(shown(tabs).slice(-1))
	tabs.skipTab()
	present = (n) => n !== skipped
	await tabs.loadTabs()
	tabs.decideTab('kept')
	tabs.decideTab('kept')
	assert.strictEqual(elements.message.textContent, 'That’s all!')
})

test('Skip is disabled with no link, like Sweep and Keep', async () => {
	const { tabs, elements } = skipSetUp(() => false)
	await tabs.loadTabs()
	assert.strictEqual(shown(tabs), null)
	assert.strictEqual(elements.skipButton.hidden, false)
	assert.strictEqual(elements.skipButton.disabled, true)
	assert.strictEqual(elements.sweepButton.disabled, true)
	assert.strictEqual(elements.keepButton.disabled, true)
	tabs.skipTab()
	tabs.decideTab('kept')
	assert.strictEqual(tabs.state().tabDecisions.length, 0)
})

/* Previews */

const RESOLVE = 'https://cloud.example/ocs/v2.php/references/resolve'
const settle = () => new Promise((resolve) => setImmediate(resolve))

// Links 1..count, as given; previews answered by answer(url, request), or held until released by hand
function previewSetUp(links, answer) {
	const requests = []
	const tabs = load(async (url, options) => {
		if (url === '/tabs/links') {
			return { ok: true, json: async () => ({ exports: EXPORTS, links }) }
		}
		if (url.startsWith(RESOLVE + '?')) {
			const reference = new URL(url).searchParams.get('reference')
			const request = { url, reference, options }
			requests.push(request)
			return answer(reference, request)
		}
		throw new Error('unexpected request ' + url)
	})
	return { tabs, requests, elements: setUp(tabs) }
}

function answerWith(richObject) {
	return (reference) => ({
		ok: true,
		json: async () => ({ ocs: { data: { references: { [reference]: richObject === undefined ? null : { richObjectType: 'open-graph', richObject } } } } }),
	})
}

const bodyOf = (tabs) => tabs.state().tabCurrent.card.children[0]
const tags = (body) => body.children.map((child) => child.tagName + (child.className ? '.' + child.className : ''))

test('a full preview shows image, title and description above the link', async () => {
	const url = 'https://example.com/a?x=1&y=2'
	const thumb = '/index.php/core/references/preview/abc'
	const { tabs, requests } = previewSetUp([{ url, title: '', state: 'undecided' }],
		answerWith({ name: 'Page title', description: 'About the page', thumb, link: url }))
	await tabs.loadTabs()
	const body = bodyOf(tabs)
	assert.deepStrictEqual(tags(body), ['H2.title', 'A.link'], 'title and link come at once')
	assert.strictEqual(body.children[0].textContent, 'example.com')
	await settle()
	assert.deepStrictEqual(tags(body), ['IMG.thumb', 'H2.title', 'P.description', 'A.link'])
	assert.strictEqual(body.children[0].attributes.src, thumb)
	assert.strictEqual(body.children[1].textContent, 'Page title')
	assert.strictEqual(body.children[2].textContent, 'About the page')
	assert.strictEqual(body.children[3].attributes.href, url)
	assert.strictEqual(body.children[3].target, '_blank')
	assert.strictEqual(body.children[3].rel, 'noopener noreferrer')
	assert.strictEqual(requests.length, 1)
	assert.strictEqual(requests[0].reference, url)
	assert.strictEqual(new URL(requests[0].url).searchParams.get('format'), 'json')
	assert.strictEqual(requests[0].options.headers['OCS-APIRequest'], 'true')
	assert.strictEqual(requests[0].options.headers.requesttoken, 't')
	assert.ok(requests[0].options.signal, 'it times out')
})

test('a link with its own title keeps it; without a name the site name stays', async () => {
	for (const [title, preview, shownTitle] of [
		['Mine', { name: 'Theirs', description: '' }, 'Mine'],
		['', { name: '', description: 'Only this' }, 'example.com'],
	]) {
		const { tabs } = previewSetUp([{ url: 'https://example.com/', title, state: 'undecided' }], answerWith(preview))
		await tabs.loadTabs()
		await settle()
		const body = bodyOf(tabs)
		assert.strictEqual(body.children[0].textContent, shownTitle)
		assert.ok(!tags(body).includes('IMG.thumb'), 'no image, no element')
	}
})

test('no preview, an error or a failed request leaves the card as it was, with no error', async () => {
	for (const answer of [
		answerWith(undefined),
		(reference) => ({ ok: true, json: async () => ({ ocs: { data: { references: { [reference]: { richObjectType: 'open-graph' } } } } }) }),
		() => ({ ok: true, json: async () => ({}) }),
		() => ({ ok: false, status: 500, json: async () => ({}) }),
		() => ({ ok: true, json: async () => { throw new SyntaxError('not JSON') } }),
		() => { throw new TypeError('network') },
	]) {
		const { tabs, elements } = previewSetUp([{ url: 'https://example.com/', title: '', state: 'undecided' }], answer)
		await tabs.loadTabs()
		await settle()
		const body = bodyOf(tabs)
		assert.deepStrictEqual(tags(body), ['H2.title', 'A.link'])
		assert.strictEqual(body.children[0].textContent, 'example.com')
		assert.strictEqual(elements.error.hidden, true)
	}
})

test('an image that fails to load is removed, and an image from elsewhere is never used', async () => {
	const { tabs } = previewSetUp([{ url: 'https://example.com/', title: 'A', state: 'undecided' }],
		answerWith({ name: 'B', thumb: 'https://cloud.example/core/preview/1' }))
	await tabs.loadTabs()
	await settle()
	const body = bodyOf(tabs)
	const image = body.children[0]
	assert.strictEqual(image.tagName, 'IMG')
	image.onerror()
	assert.deepStrictEqual(tags(body), ['H2.title', 'A.link'])

	for (const thumb of ['https://evil.example/x.png', '//evil.example/x.png', 'javascript:alert(1)']) {
		const other = previewSetUp([{ url: 'https://example.com/', title: 'A', state: 'undecided' }], answerWith({ thumb }))
		await other.tabs.loadTabs()
		await settle()
		assert.deepStrictEqual(tags(bodyOf(other.tabs)), ['H2.title', 'A.link'], thumb)
	}
})

test('the image is left out when the text leaves it too little room, and comes back when there is', async () => {
	const { tabs } = previewSetUp([{ url: 'https://example.com/', title: 'A', state: 'undecided' }],
		answerWith({ name: 'B', description: 'C', thumb: 'https://cloud.example/core/preview/1' }))
	await tabs.loadTabs()
	await settle()
	const body = bodyOf(tabs)
	const [image, title, description, link] = body.children
	title.offsetHeight = 109
	description.offsetHeight = 60
	link.offsetHeight = 40
	resizeCallbacks.length = 0
	image.onload()
	assert.strictEqual(resizeCallbacks.length, 1)
	// 109 + 60 + 40 of text and three gaps of 16 leave 300 - 257 = 43 px, under 48
	body.clientHeight = 300
	resizeCallbacks[0]()
	assert.strictEqual(image.hidden, true)
	body.clientHeight = 400
	resizeCallbacks[0]()
	assert.strictEqual(image.hidden, false)
})

test('title and description are plain text, never HTML', async () => {
	const name = '<b>bold</b> &amp; <img src=x onerror=alert(1)>'
	const description = '<script>alert(1)</script> &lt;'
	const { tabs } = previewSetUp([{ url: 'https://example.com/', title: '', state: 'undecided' }], answerWith({ name, description }))
	await tabs.loadTabs()
	await settle()
	const body = bodyOf(tabs)
	assert.strictEqual(body.children[0].textContent, name)
	assert.strictEqual(body.children[1].textContent, description)
	assert.strictEqual(body.children[0].children.length, 0)
	assert.strictEqual(body.children[1].children.length, 0)
})

test('ten quick skips ask once per card shown plus one ahead, each link once, and late answers are dropped', async () => {
	const links = Array.from({ length: 20 }, (_, i) => ({ url: 'https://example.com/' + i, title: '', state: 'undecided' }))
	const held = []
	const { tabs, requests } = previewSetUp(links, (reference, request) => new Promise((resolve) => {
		held.push(() => resolve(answerWith({ name: 'Name of ' + reference, description: 'D' })(reference)))
	}))
	await tabs.loadTabs()
	assert.strictEqual(requests.length, 2, 'the card shown and the next one')
	assert.strictEqual(requests[1].reference, tabs.state().tabPile[tabs.state().tabPile.length - 1].url)
	const cards = [tabs.state().tabCurrent]
	for (let i = 0; i < 10; i++) {
		tabs.skipTab()
		cards.push(tabs.state().tabCurrent)
	}
	assert.strictEqual(requests.length, 12, 'eleven cards shown, one ahead')
	assert.strictEqual(new Set(requests.map((request) => request.reference)).size, 12)
	held.forEach((release) => release())
	await settle()
	for (const card of cards.slice(0, -1)) {
		assert.deepStrictEqual(tags(card.card.children[0]), ['H2.title', 'A.link'], 'a late answer is dropped')
		assert.strictEqual(card.card.children[0].children[0].textContent, 'example.com')
	}
	const last = cards[cards.length - 1]
	assert.strictEqual(last.card.children[0].children[0].textContent, 'Name of ' + last.link.url)

	// Undo brings a card back without asking again, and fills it from what came
	tabs.undoTab()
	await settle()
	assert.strictEqual(requests.length, 12)
	const back = tabs.state().tabCurrent
	assert.strictEqual(back.card.children[0].children[0].textContent, 'Name of ' + back.link.url)
})

test('keep and sweep do not wait for a preview and never send one to /tabs/state', async () => {
	const saved = []
	const tabs = load(async (url, options) => {
		if (url === '/tabs/links') {
			return { ok: true, json: async () => ({ exports: EXPORTS, links: [1, 2, 3].map((n) => ({ url: 'https://example.com/' + n, title: '', state: 'undecided' })) }) }
		}
		if (url.startsWith(RESOLVE)) {
			return new Promise(() => {}) // never answers
		}
		saved.push(JSON.parse(options.body))
		return { ok: true }
	})
	setUp(tabs)
	await tabs.loadTabs()
	const first = shown(tabs)
	tabs.decideTab('kept')
	const second = shown(tabs)
	assert.notStrictEqual(second, first)
	tabs.decideTab('swept')
	await tabs.saves()
	assert.deepStrictEqual(saved, [{ url: first, state: 'kept' }, { url: second, state: 'swept' }])
})
