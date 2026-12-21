// Run with: node --test tests/tab-fit.test.js
'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8')

// The declarations of a rule with exactly this selector, outside any @media block
function rule(selector) {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const match = css.match(new RegExp('(?:^|[}\\s])' + escaped + '\\s*\\{([^}]*)\\}'))
	assert.ok(match, 'no rule for ' + selector)
	return match[1].replace(/\s+/g, ' ')
}

test('a Tabs card never scrolls', () => {
	assert.doesNotMatch(css, /#keeporsweep \.tab\s*\{[^}]*overflow(-y)?:\s*(auto|scroll)/)
})

test('a tab title shows at most three lines, cut with an ellipsis', () => {
	const title = rule('#keeporsweep .tab .title')
	assert.match(title, /line-clamp: 3;/)
	assert.match(title, /overflow: hidden;/)
})

test('a tab link is cut after eight lines at most', () => {
	const link = rule('#keeporsweep .tab .link')
	assert.match(link, /line-clamp: 8;/)
	assert.match(link, /overflow: hidden;/)
	assert.match(link, /overflow-wrap: anywhere;/)
})
