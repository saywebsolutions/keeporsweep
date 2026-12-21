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

$tabs = ['Bookmarks Toolbar', 'My Open Tabs'];
$export = static fn (array $links, array $path = ['Bookmarks Toolbar', 'My Open Tabs']): array => [
	['path' => [], 'links' => [['href' => 'https://example.com/outside', 'title' => 'Outside']]],
	['path' => $path, 'links' => $links],
	['path' => [...$path, 'Nested'], 'links' => [['href' => 'https://example.com/nested', 'title' => 'Nested']]],
];

// Missing file: everything empty, nothing chosen
$empty = TabsStore::parse(null);
check($empty === ['folders' => [], 'links' => []], 'a missing tabs.json starts empty');

// Nothing chosen: nothing merged, nothing to write
[$state, $changed] = TabsStore::merge($empty, [$export([['href' => 'https://example.com/a', 'title' => 'A']])]);
check($state['links'] === [] && !$changed, 'no folder chosen means no links');

// Choose the tab folder; only links directly in it are added, as undecided
$state = TabsStore::setChosen($empty, [$tabs, $tabs]);
check($state['folders'] === [$tabs], 'chosen folders are saved once each');
$first = $export([
	['href' => 'https://example.com/a?x=1&y=2', 'title' => 'A'],
	['href' => 'https://example.com/b', 'title' => 'B'],
	['href' => 'https://example.com/B', 'title' => 'Big B'],
]);
[$state, $changed] = TabsStore::merge($state, [$first, $first]);
check($changed, 'new links change the state');
check(urls($state) === [
	'https://example.com/a?x=1&y=2' => 'undecided',
	'https://example.com/b' => 'undecided',
	'https://example.com/B' => 'undecided',
], 'new links are undecided, repeats count once, links differing in a character are two links, nested and root links are left out');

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
	'https://example.com/a?x=1&y=2' => 'kept',
	'https://example.com/b' => 'swept',
	'https://example.com/B' => 'undecided',
	'https://example.com/c' => 'undecided',
], 'kept stays kept, swept stays swept, the new link is undecided');
check(array_column($state['links'], 'title', 'url') === [
	'https://example.com/a?x=1&y=2' => 'A',
	'https://example.com/b' => 'B renamed',
	'https://example.com/B' => 'Big B',
	'https://example.com/c' => '',
], 'the title is the latest non-empty one');

// The same path in another export is chosen too; another path is not
[$other, ] = TabsStore::merge($state, [$export([['href' => 'https://example.com/d', 'title' => 'D']])]);
check(isset(urls($other)['https://example.com/d']), 'the same folder path in a later export is chosen');
[$other, $changed] = TabsStore::merge($state, [$export([['href' => 'https://example.com/e', 'title' => 'E']], ['My Open Tabs'])]);
check(!$changed, 'a folder with the same name but another path is not chosen');
check(TabsStore::isChosen($state, $tabs) && !TabsStore::isChosen($state, ['My Open Tabs']), 'isChosen matches the full path');

// Links survive a removed export or an unchosen folder
$saved = TabsStore::encode($state);
[$gone, $changed] = TabsStore::merge(TabsStore::parse($saved), []);
check(!$changed && count($gone['links']) === 4, 'links stay when the export is deleted');
$unchosen = TabsStore::setChosen(TabsStore::parse($saved), []);
[$unchosen, ] = TabsStore::merge($unchosen, [$later]);
check($unchosen['folders'] === [] && count($unchosen['links']) === 4, 'links stay when the folder is no longer chosen');

// tabs.json round trip and shape
check(TabsStore::parse($saved) === $state, 'encode and parse give back the same state');
$decoded = json_decode($saved, true);
check(array_keys($decoded) === ['folders', 'links'] && array_keys($decoded['links'][0]) === ['url', 'title', 'state'], 'tabs.json has folders and links with url, title and state');
check(str_contains($saved, 'https://example.com/a?x=1&y=2'), 'urls are written as they are');

// Bad tabs.json is refused, so the caller never overwrites it
check(throws(static fn () => TabsStore::parse('{"folders": [}'), \InvalidArgumentException::class), 'bad JSON throws');
check(throws(static fn () => TabsStore::parse(''), \InvalidArgumentException::class), 'an empty file throws');
check(throws(static fn () => TabsStore::parse('"text"'), \InvalidArgumentException::class), 'JSON of the wrong shape throws');
check(throws(static fn () => TabsStore::parse('{"links": [{"url": "https://example.com/", "title": "", "state": "gone"}]}'), \InvalidArgumentException::class), 'an unknown state in the file throws');
check(TabsStore::parse('{}') === $empty, 'an empty object is an empty state');

// setState and setChosen refuse bad input
check(throws(static fn () => TabsStore::setState($state, 'https://example.com/b', 'deleted'), \InvalidArgumentException::class), 'a bad state throws');
check(throws(static fn () => TabsStore::setState($state, 'https://example.com/unknown', 'kept'), \OutOfBoundsException::class), 'an unknown url throws');
check(throws(static fn () => TabsStore::setState($state, 'https://example.com/b ', 'kept'), \OutOfBoundsException::class), 'urls are matched exactly');
check(throws(static fn () => TabsStore::setChosen($state, ['Tabs']), \InvalidArgumentException::class), 'a path must be a list');
check(throws(static fn () => TabsStore::setChosen($state, [[1]]), \InvalidArgumentException::class), 'a path must hold names');
$one = TabsStore::setState($state, 'https://example.com/B', 'kept');
check(urls($one)['https://example.com/B'] === 'kept' && urls($one)['https://example.com/b'] === 'swept', 'setState changes only that link');

// With the reader and the fixture
$fixture = (new BookmarkReader())->read(file_get_contents(__DIR__ . '/fixtures/bookmarks.html'));
[$fromFile, ] = TabsStore::merge(TabsStore::setChosen($empty, [$tabs]), [$fixture]);
check(array_column($fromFile['links'], 'url') === [
	'https://example.com/a?x=1&y=2',
	'http://example.org/b',
	'https://example.com/repeat',
	'HTTPS://example.com/Upper',
	'https://example.com/after-nested',
], 'the fixture gives the links directly in the chosen folder');

// Only links directly in a chosen folder of a current export are chosen
$chosenUrls = TabsStore::chosenUrls(TabsStore::setChosen($empty, [$tabs]), [$fixture]);
check(array_keys($chosenUrls) === array_column($fromFile['links'], 'url'), 'chosenUrls gives the links directly in the chosen folder');
check(TabsStore::chosenUrls($empty, [$fixture]) === [], 'no folder chosen means no chosen urls');

if ($failures > 0) {
	fwrite(STDERR, "$failures check(s) failed\n");
	exit(1);
}
echo "tabs-store: all checks passed\n";
