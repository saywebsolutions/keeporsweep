<?php

// Run with: php tests/bookmark-reader.php

declare(strict_types=1);

require_once __DIR__ . '/../lib/Tabs/BookmarkReader.php';

use OCA\KeepOrSweep\Tabs\BookmarkReader;

$failures = 0;
function check(bool $ok, string $what): void {
	global $failures;
	if (!$ok) {
		$failures++;
		fwrite(STDERR, "FAIL: $what\n");
	}
}

$html = file_get_contents(__DIR__ . '/fixtures/bookmarks.html');
$reader = new BookmarkReader();
$folders = $reader->read($html);

$expected = [
	['path' => [], 'links' => [
		['href' => 'https://example.com/outside', 'title' => 'Outside any folder'],
	]],
	['path' => ['Bookmarks Toolbar'], 'links' => []],
	['path' => ['Bookmarks Toolbar', 'My Open Tabs'], 'links' => [
		['href' => 'https://example.com/a?x=1&y=2', 'title' => 'Raw & link'],
		['href' => 'http://example.org/b', 'title' => ''],
		['href' => 'https://example.com/repeat', 'title' => 'Second title'],
		['href' => 'HTTPS://example.com/Upper', 'title' => 'Upper case scheme'],
		['href' => 'https://example.com/after-nested', 'title' => 'After nested'],
	]],
	['path' => ['Bookmarks Toolbar', 'My Open Tabs', 'Nested'], 'links' => [
		['href' => 'https://example.com/nested?q=a&b', 'title' => 'Nested link'],
	]],
	['path' => ['Bookmarks Toolbar', 'Empty'], 'links' => []],
	['path' => ['Other Bookmarks'], 'links' => [
		['href' => 'https://example.com/a?x=1&amp;y=2', 'title' => 'Encoded amp'],
	]],
];
check($folders === $expected, 'folders, links and titles are exactly as expected; got ' . json_encode($folders, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

$tabs = $folders[2]['links'] ?? [];
check(count($tabs) === 5, 'My Open Tabs has 5 links directly in it');
check(($tabs[0]['href'] ?? null) === "https://example.com/a?x=1\x26y=2", 'raw & href is kept character for character');
check(strlen($tabs[0]['href'] ?? '') === 29, 'raw & href has its exact length');

$json = json_encode($folders);
check(!str_contains($json, 'javascript:') && !str_contains($json, 'ftp:'), 'non-http links are skipped');
check(!str_contains($json, 'data:') && !str_contains($json, 'base64') && !str_contains($json, 'ICON'), 'no ICON data in the result');

check($reader->read('') === [], 'an empty file has no folders');

// A rough check that run time grows in a straight line, not sharply, with the size of the file
$body = substr($html, strpos($html, '<DL>'));
$time = function (int $copies) use ($reader, $body): array {
	$big = "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n" . str_repeat($body, $copies);
	$start = hrtime(true);
	$result = $reader->read($big);
	return [hrtime(true) - $start, strlen($big), array_sum(array_map(static fn ($f) => count($f['links']), $result))];
};
[$small, , ] = $time(40);
[$large, $bytes, $links] = $time(320);
check($bytes > 5_000_000, 'the large file is several MB');
check($links === 8, 'repeated copies of the same links count once per folder');
// 8 times the size should take about 8 times as long; allow generous noise
check($large < max($small, 1_000_000) * 30, sprintf('time grows about linearly: %.1f ms for 1x, %.1f ms for 8x', $small / 1e6, $large / 1e6));

// Thousands of distinct links
$many = "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n<DT><H3>Tabs</H3>\n<DL><p>\n";
for ($i = 0; $i < 5000; $i++) {
	$many .= "<DT><A HREF=\"https://example.com/page/$i?a=1&b=2\" ICON=\"data:image/png;base64," . str_repeat('A', 600) . "\">Page $i</A>\n";
}
$many .= "</DL><p>\n</DL>\n";
$result = $reader->read($many);
check(count($result) === 1 && count($result[0]['links']) === 5000, 'a file with 5000 links gives 5000 links');
check(($result[0]['links'][4999]['href'] ?? null) === 'https://example.com/page/4999?a=1&b=2', 'the last of many links is read');

if ($failures > 0) {
	fwrite(STDERR, "$failures check(s) failed\n");
	exit(1);
}
echo "bookmark-reader: all checks passed\n";
