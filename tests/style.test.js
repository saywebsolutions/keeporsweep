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

test('the app has no side padding on phones and tablets, top and bottom stay', () => {
	const own = rule(mobile, '#keeporsweep')
	assert.match(own, /padding-left: 0;/)
	assert.match(own, /padding-right: 0;/)
	assert.doesNotMatch(own, /padding(-top|-bottom)?:/)
	assert.match(rule(css, '#keeporsweep'), /padding: 24px;/)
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

test('the actions share the full width and Settings goes below them', () => {
	assert.match(rule(mobile, '#keeporsweep .actions'), /align-self: stretch;/)
	const buttons = rule(mobile, '#keeporsweep .actions button')
	assert.match(buttons, /flex: 1;/)
	assert.match(buttons, /min-width: 0;/)
	const settings = rule(mobile, '#keeporsweep .settings')
	assert.match(settings, /position: static;/)
	assert.match(settings, /align-self: stretch;/)
	assert.doesNotMatch(css, /max-width: 1000px/)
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
	assert.match(rule(css, '#keeporsweep .skip,\n#keeporsweep .undo,\n#keeporsweep .settings'), /background: var\(--color-main-background\);/)
})
