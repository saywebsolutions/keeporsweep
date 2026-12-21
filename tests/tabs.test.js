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
		append(...items) { this.children.push(...items) },
		prepend(...items) { this.children.unshift(...items) },
		addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener) },
		setAttribute(name, value) { this.attributes[name] = String(value) },
		blur() {},
		dataset: {},
		remove() { this.removed = true },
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
		console,
		fetch,
		setTimeout() {},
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
