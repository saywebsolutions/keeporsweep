// Run with: node --test tests/style.test.js
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8')

// The body of the first @media block whose condition is exactly the one given
function mediaBlock(condition) {
	const start = css.indexOf('@media ' + condition + ' {')
	assert.notStrictEqual(start, -1, 'no @media ' + condition)
	let depth = 0
	for (let i = css.indexOf('{', start); i < css.length; i++) {
		if (css[i] === '{') depth++
		if (css[i] === '}' && --depth === 0) return css.slice(css.indexOf('{', start) + 1, i)
	}
	assert.fail('unclosed @media ' + condition)
}

// The declarations of a rule with exactly this selector inside the given CSS text
function rule(text, selector) {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const match = text.match(new RegExp('(?:^|[}\\s])' + escaped + '\\s*\\{([^}]*)\\}'))
	assert.ok(match, 'no rule for ' + selector)
	return match[1].replace(/\s+/g, ' ')
}

const mobile = mediaBlock('(max-width: 1024px)')

test('the app has no side or bottom padding on phones and tablets, the top stays', () => {
	const own = rule(mobile, '#keeporsweep')
	assert.match(own, /padding-left: 0;/)
	assert.match(own, /padding-right: 0;/)
	assert.match(own, /padding-bottom: 0;/)
	assert.doesNotMatch(own, /padding(-top)?:/)
	assert.match(rule(css, '#keeporsweep'), /padding: 24px;/)
})

test('on phones and tablets the card, the error and both rows are 8 px apart, wide screens keep 16 px', () => {
	assert.match(rule(mobile, '#keeporsweep'), /gap: 8px;/)
	assert.match(rule(css, '#keeporsweep'), /gap: 16px;/)
	assert.match(rule(mobile, '#keeporsweep .error'), /margin: 0;/)
	assert.doesNotMatch(rule(mobile, '#keeporsweep .error'), /padding/)
	const narrow = mediaBlock('(max-width: 500px)')
	assert.doesNotMatch(narrow, /#keeporsweep\s*\{/)
})

test("Nextcloud's frame loses its side margin and padding only on this app's page", () => {
	const frame = rule(mobile, '#content.app-keeporsweep')
	for (const side of ['margin-left', 'margin-right', 'padding-left', 'padding-right']) {
		assert.match(frame, new RegExp(side + ': 0;'))
	}
	assert.match(frame, /width: 100%;/)
	assert.doesNotMatch(frame, /(margin|padding)(-top|-bottom)?:/)
})

test('the card stack has no width limit on phones and tablets', () => {
	assert.match(rule(mobile, '#keeporsweep .stack'), /max-width: none;/)
	assert.match(rule(css, '#keeporsweep .stack'), /max-width: 960px;/)
})

test('the actions share the full width and Settings and the Files or Tabs link share the row below them', () => {
	assert.match(rule(mobile, '#keeporsweep .actions'), /align-self: stretch;/)
	const buttons = rule(mobile, '#keeporsweep .actions button')
	assert.match(buttons, /flex: 1;/)
	assert.match(buttons, /min-width: 0;/)
	const more = rule(mobile, '#keeporsweep .more')
	assert.match(more, /position: static;/)
	assert.match(more, /align-self: stretch;/)
	const shared = rule(mobile, '#keeporsweep .more > *')
	assert.match(shared, /flex: 1;/)
	assert.match(shared, /min-width: 0;/)
	assert.doesNotMatch(css, /max-width: 1000px/)
})

test('on wide screens Settings and the link sit together at the bottom right', () => {
	const more = rule(css, '#keeporsweep .more')
	assert.match(more, /position: absolute;/)
	assert.match(more, /right: 24px;/)
	assert.match(more, /bottom: 24px;/)
	assert.match(more, /display: flex;/)
	const own = css.slice(css.indexOf('#keeporsweep .more {')) // past the shared colour rule
	assert.doesNotMatch(rule(own, '#keeporsweep .settings'), /position:/)
	assert.doesNotMatch(rule(own, '#keeporsweep .other'), /position:/)
})

test('the Files or Tabs link looks like Settings, not like a primary action', () => {
	const look = rule(css, '#keeporsweep .skip,\n#keeporsweep .undo,\n#keeporsweep .other,\n#keeporsweep .settings')
	assert.match(look, /color: var\(--color-main-text\);/)
	assert.match(look, /background: var\(--color-main-background\);/)
	const own = css.slice(css.indexOf('#keeporsweep .more {')) // past the shared colour rule
	for (const selector of ['#keeporsweep .settings', '#keeporsweep .other']) {
		assert.match(rule(own, selector), /min-height: 44px;/)
		assert.match(rule(own, selector), /border: 0;/)
	}
	assert.doesNotMatch(rule(css, '#keeporsweep .other'), /primary|#c00/)
})

test('there is no Files | Tabs switch above the card', () => {
	assert.doesNotMatch(css, /\.switch/)
	const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'index.php'), 'utf8')
	assert.doesNotMatch(template, /<nav|class="switch"/)
	assert.ok(template.indexOf('<div class="stack">') < template.indexOf('<div class="more">'))
	assert.match(template, /<a class="other" href="<\?php p\(\$_\['tabsPage'\]\); \?>">Tabs<\/a>/)
	assert.match(template, /<a class="other" href="<\?php p\(\$_\['filesPage'\]\); \?>">Files<\/a>/)
})

test('Settings shows only in Files, so in Tabs the Files link has the row to itself', () => {
	const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'index.php'), 'utf8')
	const more = template.slice(template.indexOf('<div class="more">'))
	const files = more.indexOf("<a class=\"other\" href=\"<?php p($_['filesPage']); ?>\">Files</a>")
	const otherwise = more.indexOf('<?php } else { ?>')
	const settings = more.indexOf('class="settings"')
	const end = more.indexOf('<?php } ?>')
	assert.ok(files < otherwise && otherwise < settings && settings < end, 'the Settings button is in the Files branch')
	assert.strictEqual(more.indexOf('class="settings"', settings + 1), -1)
})

test('the frame is only touched inside the phone and tablet query', () => {
	const outside = css.replace(mobile, '')
	assert.doesNotMatch(outside, /#content/)
})

test('a tab link and its title wrap anywhere, so nothing scrolls sideways', () => {
	assert.match(rule(css, '#keeporsweep .tab .link'), /overflow-wrap: anywhere;/)
	assert.match(rule(css, '#keeporsweep .tab .title'), /overflow-wrap: anywhere;/)
})

test('four action buttons share one row at 375 px, at least 44 px tall', () => {
	const narrow = mediaBlock('(max-width: 500px)')
	const gap = Number(rule(narrow, '#keeporsweep .actions').match(/gap: (\d+)px;/)[1])
	assert.ok((375 - 3 * gap) / 4 >= 80, 'each button keeps room for its label')
	assert.match(rule(css, '#keeporsweep .actions button'), /min-height: 44px;/)
})

test('Settings and the link share one row at 375 px', () => {
	const narrow = mediaBlock('(max-width: 500px)')
	assert.strictEqual(rule(narrow, '#keeporsweep .more'), rule(narrow, '#keeporsweep .actions'))
})

test('the preview image fits whole without taking the card, the description stops after three lines', () => {
	const thumb = rule(css, '#keeporsweep .tab .thumb')
	assert.match(thumb, /object-fit: contain;/)
	assert.match(thumb, /max-height: 35%;/)
	assert.match(thumb, /min-height: 0;/)
	const description = rule(css, '#keeporsweep .tab .description')
	assert.match(description, /color: var\(--color-text-maxcontrast\);/)
	assert.match(description, /-webkit-line-clamp: 3;/)
	assert.match(description, /overflow: hidden;/)
})
