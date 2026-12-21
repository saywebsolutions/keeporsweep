<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Tabs;

/**
 * Reads a Netscape bookmark HTML export with plain regex, so it needs no PHP extension.
 */
class BookmarkReader {
	// One pass over the tags that matter. Only HREF is captured, so ICON data is never copied.
	// Character classes without nested quantifiers keep the scan linear in the file size.
	private const TAGS = '~<(?:'
		. 'H3\b[^>]*>(?<folder>[^<]*)</H3\s*>'
		. '|(?<open>DL)\b[^>]*>'
		. '|(?<close>/DL)\s*>'
		. '|A\b[^>]*?\sHREF\s*=\s*"(?<href>[^"]*)"[^>]*>(?<title>[^<]*)</A\s*>'
		. ')~i';

	/**
	 * Folders in the order they appear, empty ones included. Links outside any folder have path [].
	 *
	 * @return list<array{path: list<string>, links: list<array{href: string, title: string}>}>
	 */
	public function read(string $html): array {
		preg_match_all(self::TAGS, $html, $matches, PREG_SET_ORDER | PREG_UNMATCHED_AS_NULL);
		if (preg_last_error() !== PREG_NO_ERROR) {
			throw new \RuntimeException('Could not read the bookmarks: ' . preg_last_error_msg());
		}

		$folders = []; // key => ['path' => ..., 'links' => [href => title]]
		$stack = [];   // one entry per open DL: a folder name, or null for a list without one
		$pending = null;

		foreach ($matches as $m) {
			if ($m['folder'] !== null) {
				$pending = self::text($m['folder']);
			} elseif ($m['open'] !== null) {
				$stack[] = $pending;
				if ($pending !== null) {
					$path = self::path($stack);
					$folders[json_encode($path)] ??= ['path' => $path, 'links' => []];
				}
				$pending = null;
			} elseif ($m['close'] !== null) {
				array_pop($stack);
			} elseif ($m['href'] !== null) {
				$href = $m['href'];
				if (!preg_match('~^https?://~i', $href)) {
					continue;
				}
				$path = self::path($stack);
				$key = json_encode($path);
				$folders[$key] ??= ['path' => $path, 'links' => []];
				$title = self::text($m['title']);
				$links = &$folders[$key]['links'];
				if (!isset($links[$href]) || $title !== '') {
					$links[$href] = $title;
				}
				unset($links);
			}
		}

		$result = [];
		foreach ($folders as $folder) {
			$links = [];
			foreach ($folder['links'] as $href => $title) {
				$links[] = ['href' => (string)$href, 'title' => $title];
			}
			$result[] = ['path' => $folder['path'], 'links' => $links];
		}
		return $result;
	}

	/** @return list<string> */
	private static function path(array $stack): array {
		return array_values(array_filter($stack, static fn (?string $name): bool => $name !== null));
	}

	private static function text(string $html): string {
		return trim(html_entity_decode($html, ENT_QUOTES | ENT_HTML5, 'UTF-8'));
	}
}
