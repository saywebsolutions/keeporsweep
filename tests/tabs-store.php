<?php

// Run with: php tests/tabs-store.php

declare(strict_types=1);

require_once __DIR__ . '/../lib/Tabs/BookmarkReader.php';
require_once __DIR__ . '/../lib/Tabs/TabsStore.php';

use OCA\KeepOrSweep\Tabs\BookmarkReader;
use OCA\KeepOrSweep\Tabs\TabsStore;

$failures = 0;
function check(bool $ok, string $what): void {
	global $failures;
	if (!$ok) {
		$failures++;
		fwrite(STDERR, "FAIL: $what\n");
	}
}
function throws(callable $f, string $class): bool {
	try {
		$f();
	} catch (\Throwable $e) {
		return $e instanceof $class;
	}
	return false;
}
function urls(array $state): array {
	return array_column($state['links'], 'state', 'url');
}

$export = static fn (array $links): array => [
	['path' => [], 'links' => [['href' => 'https://example.com/outside', 'title' => 'Outside']]],
	['path' => ['Bookmarks Toolbar', 'My Open Tabs'], 'links' => $links],
	['path' => ['Bookmarks Toolbar', 'My Open Tabs', 'Nested'], 'links' => [['href' => 'https://example.com/nested', 'title' => 'Nested']]],
];

// Missing file: no links
$empty = TabsStore::parse(null);
check($empty === ['links' => []], 'a missing tabs.json starts empty');

// With nothing set up, every link in every folder is added once, as undecided
$first = $export([
	['href' => 'https://example.com/a?x=1&y=2', 'title' => 'A'],
	['href' => 'https://example.com/b', 'title' => 'B'],
	['href' => 'https://example.com/B', 'title' => 'Big B'],
	['href' => 'https://example.com/b', 'title' => 'B'],
]);
[$state, $changed] = TabsStore::merge($empty, [$first, $first]);
check($changed, 'new links change the state');
check(urls($state) === [
	'https://example.com/outside' => 'undecided',
	'https://example.com/a?x=1&y=2' => 'undecided',
	'https://example.com/b' => 'undecided',
	'https://example.com/B' => 'undecided',
	'https://example.com/nested' => 'undecided',
], 'links outside any folder, in the tab folder and nested are undecided, repeats count once, links differing in a character are two links');

[$again, $changed] = TabsStore::merge($state, [$first]);
check(!$changed && $again === $state, 'merging the same export again changes nothing');

// Kept and swept stay put; titles update only when not empty
$state = TabsStore::setState($state, 'https://example.com/a?x=1&y=2', 'kept');
$state = TabsStore::setState($state, 'https://example.com/b', 'swept');
$later = $export([
	['href' => 'https://example.com/a?x=1&y=2', 'title' => ''],
	['href' => 'https://example.com/b', 'title' => 'B renamed'],
	['href' => 'https://example.com/c', 'title' => ''],
]);
[$state, $changed] = TabsStore::merge($state, [$later]);
check($changed, 'a new title and a new link change the state');
check(urls($state) === [
	'https://example.com/outside' => 'undecided',
	'https://example.com/a?x=1&y=2' => 'kept',
	'https://example.com/b' => 'swept',
	'https://example.com/B' => 'undecided',
	'https://example.com/nested' => 'undecided',
	'https://example.com/c' => 'undecided',
], 'kept stays kept, swept stays swept, the new link is undecided');
check(array_column($state['links'], 'title', 'url') === [
	'https://example.com/outside' => 'Outside',
	'https://example.com/a?x=1&y=2' => 'A',
	'https://example.com/b' => 'B renamed',
	'https://example.com/B' => 'Big B',
	'https://example.com/nested' => 'Nested',
	'https://example.com/c' => '',
], 'the title is the latest non-empty one');

// Two exports: links from both, a shared one once
$one = [['path' => ['X'], 'links' => [['href' => 'https://example.com/one', 'title' => ''], ['href' => 'https://example.com/both', 'title' => '']]]];
$two = [['path' => ['Y'], 'links' => [['href' => 'https://example.com/both', 'title' => ''], ['href' => 'https://example.com/two', 'title' => '']]]];
[$both, ] = TabsStore::merge($empty, [$one, $two]);
check(array_column($both['links'], 'url') === ['https://example.com/one', 'https://example.com/both', 'https://example.com/two'], 'two exports give the links of both, a shared one once');
check(array_column(TabsStore::presentLinks($both, [$one, $two]), 'url') === array_column($both['links'], 'url'), 'all links of both exports are present');

// Links survive a deleted export but are no longer present
$saved = TabsStore::encode($state);
[$gone, $changed] = TabsStore::merge(TabsStore::parse($saved), []);
check(!$changed && count($gone['links']) === 6, 'links stay when the export is deleted');
check(TabsStore::presentLinks($gone, []) === [], 'with no export no link is present');
check(TabsStore::presentLinks($both, [$two]) === [
	['url' => 'https://example.com/both', 'title' => '', 'state' => 'undecided'],
	['url' => 'https://example.com/two', 'title' => '', 'state' => 'undecided'],
], 'only links in a current export are present, in stored order');

// tabs.json round trip and shape
check(TabsStore::parse($saved) === $state, 'encode and parse give back the same state');
$decoded = json_decode($saved, true);
check(array_keys($decoded) === ['links'] && array_keys($decoded['links'][0]) === ['url', 'title', 'state'], 'tabs.json has only links, with url, title and state');
check(str_contains($saved, 'https://example.com/a?x=1&y=2'), 'urls are written as they are');

// An old tabs.json with folders loads, keeps its states and is written without them
foreach (['[["Bookmarks Toolbar", "My Open Tabs"]]', '"odd"', '{"a": 1}', 'null'] as $folders) {
	$old = TabsStore::parse('{"folders": ' . $folders . ', "links": ['
		. '{"url": "https://example.com/a?x=1&y=2", "title": "A", "state": "kept"},'
		. '{"url": "https://example.com/b", "title": "B", "state": "swept"}]}');
	check(urls($old) === ['https://example.com/a?x=1&y=2' => 'kept', 'https://example.com/b' => 'swept'], 'old folders ' . $folders . ': states load');
	[$old, ] = TabsStore::merge($old, [$later]);
	check(urls($old)['https://example.com/a?x=1&y=2'] === 'kept' && urls($old)['https://example.com/b'] === 'swept'
		&& urls($old)['https://example.com/nested'] === 'undecided' && urls($old)['https://example.com/outside'] === 'undecided',
		'old folders ' . $folders . ': kept and swept stay, links from other folders are undecided');
	check(array_keys(json_decode(TabsStore::encode($old), true)) === ['links'], 'old folders ' . $folders . ': folders are not written again');
}

// Bad tabs.json is refused, so the caller never overwrites it
check(throws(static fn () => TabsStore::parse('{"links": [}'), \InvalidArgumentException::class), 'bad JSON throws');
check(throws(static fn () => TabsStore::parse(''), \InvalidArgumentException::class), 'an empty file throws');
check(throws(static fn () => TabsStore::parse('"text"'), \InvalidArgumentException::class), 'JSON of the wrong shape throws');
check(throws(static fn () => TabsStore::parse('{"links": "x"}'), \InvalidArgumentException::class), 'links that are not a list throw');
check(throws(static fn () => TabsStore::parse('{"links": [{"url": "https://example.com/", "title": "", "state": "gone"}]}'), \InvalidArgumentException::class), 'an unknown state in the file throws');
check(TabsStore::parse('{}') === $empty, 'an empty object is an empty state');

// setState refuses bad input
check(throws(static fn () => TabsStore::setState($state, 'https://example.com/b', 'deleted'), \InvalidArgumentException::class), 'a bad state throws');
check(throws(static fn () => TabsStore::setState($state, 'https://example.com/unknown', 'kept'), \OutOfBoundsException::class), 'an unknown url throws');
check(throws(static fn () => TabsStore::setState($state, 'https://example.com/b ', 'kept'), \OutOfBoundsException::class), 'urls are matched exactly');
$one = TabsStore::setState($state, 'https://example.com/B', 'kept');
check(urls($one)['https://example.com/B'] === 'kept' && urls($one)['https://example.com/b'] === 'swept', 'setState changes only that link');

// has: only a remembered link, matched exactly, as for the preview routes
check(TabsStore::has($state, 'https://example.com/b'), 'a remembered link is known');
check(!TabsStore::has($state, 'https://example.com/b ') && !TabsStore::has($state, 'https://example.com/unknown'), 'any other link is not');
check(!TabsStore::has(TabsStore::parse(null), 'https://example.com/b'), 'nothing is known without tabs.json');

// With the reader and the fixture: every http and https link once, wherever it is, and no other
$fixture = (new BookmarkReader())->read(file_get_contents(__DIR__ . '/fixtures/bookmarks.html'));
[$fromFile, ] = TabsStore::merge($empty, [$fixture]);
check(array_column($fromFile['links'], 'url') === [
	'https://example.com/outside',
	'https://example.com/a?x=1&y=2',
	'http://example.org/b',
	'https://example.com/repeat',
	'HTTPS://example.com/Upper',
	'https://example.com/after-nested',
	'https://example.com/nested?q=a&b',
	'https://example.com/a?x=1&amp;y=2',
], 'the fixture gives each http and https link once, wherever it is, and no javascript: or ftp: link');
check(count(TabsStore::presentLinks($fromFile, [$fixture])) === count($fromFile['links']), 'every link of the fixture is present');

if ($failures > 0) {
	fwrite(STDERR, "$failures check(s) failed\n");
	exit(1);
}
echo "tabs-store: all checks passed\n";
