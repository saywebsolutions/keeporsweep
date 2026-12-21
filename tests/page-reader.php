<?php

// Run with: php tests/page-reader.php

declare(strict_types=1);

require_once __DIR__ . '/../lib/Tabs/PageReader.php';

use OCA\KeepOrSweep\Tabs\PageReader;

$failures = 0;
function check(bool $ok, string $what): void {
	global $failures;
	if (!$ok) {
		$failures++;
		fwrite(STDERR, "FAIL: $what\n");
	}
}

$reader = new PageReader();
$page = 'https://news.example.com/item/view?id=1';

// Only <title>: that is the title
$read = $reader->read("<html><head><title>\n  Ask HN:   Tabs &amp; more\t</title></head></html>", $page);
check($read === ['title' => 'Ask HN: Tabs & more', 'description' => '', 'image' => ''], 'only <title> gives that title, decoded and collapsed');

// og:title wins over <title>, og:description over meta description, attributes in either order and quote style
$html = <<<'HTML'
<head>
<title>Plain title</title>
<meta name="description" content="Plain description">
<meta content='Open &quot;graph&quot; title' property='og:title'>
<META PROPERTY="og:description" CONTENT="Open graph description">
<meta property=og:image content="/img/a.png">
</head>
HTML;
$read = $reader->read($html, $page);
check($read['title'] === 'Open "graph" title', 'og:title wins over <title>');
check($read['description'] === 'Open graph description', 'og:description wins over meta description');
check($read['image'] === 'https://news.example.com/img/a.png', 'a /path og:image is made absolute');

$read = $reader->read('<meta name="description" content="Only &lt;this&gt;">', $page);
check($read['description'] === 'Only <this>', 'meta description is used without og:description');
check($read['title'] === '', 'no title gives an empty one');

// An empty og:title falls back to <title>
$read = $reader->read('<meta property="og:title" content="  "><title>Fallback</title>', $page);
check($read['title'] === 'Fallback', 'an empty og:title falls back to <title>');

// Images made absolute, other schemes dropped
foreach ([
	'pic.png' => 'https://news.example.com/item/pic.png',
	'../pic.png' => 'https://news.example.com/pic.png',
	'./a/../b/pic.png' => 'https://news.example.com/item/b/pic.png',
	'//cdn.example.net/pic.png' => 'https://cdn.example.net/pic.png',
	'?size=2' => 'https://news.example.com/item/view?size=2',
	'http://other.example/x.jpg' => 'http://other.example/x.jpg',
	'HTTPS://other.example/x.jpg' => 'HTTPS://other.example/x.jpg',
	'data:image/png;base64,AAAA' => '',
	'javascript:alert(1)' => '',
	'' => '',
] as $ref => $want) {
	$read = $reader->read('<meta property="og:image" content="' . $ref . '">', $page);
	check($read['image'] === $want, "og:image $ref gives $want, not {$read['image']}");
}
check(PageReader::absolute('pic.png', 'https://example.com') === 'https://example.com/pic.png', 'a page without a path');
check(PageReader::absolute('pic.png', 'ftp://example.com/') === '', 'a page that is not http gives no image');

// Long text is cut, by characters not bytes
$long = str_repeat('é', 400);
$read = $reader->read('<title>' . $long . '</title><meta name="description" content="' . str_repeat('ü', 700) . '">', $page);
check($read['title'] === str_repeat('é', 300), 'the title is cut at 300 characters');
check($read['description'] === str_repeat('ü', 500), 'the description is cut at 500 characters');

// A page with none of them, or broken bytes, gives empty values
$empty = ['title' => '', 'description' => '', 'image' => ''];
check($reader->read('<html><body><p>Nothing here</p></body></html>', $page) === $empty, 'a page with none gives empty values');
check($reader->read('', $page) === $empty, 'an empty page gives empty values');
$read = $reader->read("<title>Bad \xFF byte</title>", $page);
check($read['title'] === "Bad \u{FFFD} byte", 'an invalid byte is replaced');

// Stays fast on a large page full of unclosed tags
$start = microtime(true);
$reader->read(str_repeat('<meta <title ', 100000), $page);
$reader->read(str_repeat('<meta a=b ', 100000) . '>', $page);
check(microtime(true) - $start < 2, 'a large broken page is read quickly');

if ($failures) {
	fwrite(STDERR, "$failures failed\n");
	exit(1);
}
echo "All page reader tests passed\n";
