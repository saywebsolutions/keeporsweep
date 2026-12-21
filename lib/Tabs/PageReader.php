<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Tabs;

/**
 * Reads a web page's title, description and image with plain regex, so it needs no PHP extension.
 */
class PageReader {
	public const TITLE_LENGTH = 300;
	public const DESCRIPTION_LENGTH = 500;

	// Character classes without nested quantifiers keep the scans linear in the page size
	private const META = '~<meta\b([^>]*)>~i';
	private const ATTRIBUTE = '~([a-z][a-z0-9:_.-]*)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s"\'>]+))~i';
	private const TITLE = '~<title\b[^>]*>([^<]*)~i';

	/**
	 * @param string $pageUrl the page's own address, to make a relative image absolute
	 * @return array{title: string, description: string, image: string} empty strings where the page has none
	 */
	public function read(string $html, string $pageUrl): array {
		$html = self::validUtf8($html);
		$meta = [];
		if (preg_match_all(self::META, $html, $tags)) {
			foreach ($tags[1] as $attributes) {
				$values = self::attributes($attributes);
				$key = strtolower($values['property'] ?? $values['name'] ?? '');
				if (isset($values['content']) && in_array($key, ['og:title', 'og:description', 'og:image', 'description'], true)) {
					$meta[$key] ??= self::text($values['content']);
					if ($meta[$key] === '') {
						unset($meta[$key]);
					}
				}
			}
		}

		$title = $meta['og:title'] ?? '';
		if ($title === '' && preg_match(self::TITLE, $html, $m)) {
			$title = self::text($m[1]);
		}
		$description = $meta['og:description'] ?? $meta['description'] ?? '';
		$image = isset($meta['og:image']) ? self::absolute($meta['og:image'], $pageUrl) : '';

		return [
			'title' => self::cut($title, self::TITLE_LENGTH),
			'description' => self::cut($description, self::DESCRIPTION_LENGTH),
			'image' => $image,
		];
	}

	/** @return array<string, string> attribute names in lower case, first one wins */
	private static function attributes(string $tag): array {
		$values = [];
		preg_match_all(self::ATTRIBUTE, $tag, $matches, PREG_SET_ORDER | PREG_UNMATCHED_AS_NULL);
		foreach ($matches as $m) {
			$values[strtolower($m[1])] ??= $m[2] ?? $m[3] ?? $m[4] ?? '';
		}
		return $values;
	}

	private static function validUtf8(string $text): string {
		if (preg_match('//u', $text)) {
			return $text;
		}
		// Swaps each invalid byte for U+FFFD; works without mbstring
		return json_decode(json_encode($text, JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR), true);
	}

	private static function text(string $html): string {
		$text = html_entity_decode($html, ENT_QUOTES | ENT_HTML5, 'UTF-8');
		return trim((string)preg_replace('~[\s\x{A0}]+~u', ' ', $text));
	}

	private static function cut(string $text, int $length): string {
		preg_match('~^.{0,' . $length . '}~us', $text, $m);
		return rtrim($m[0] ?? '');
	}

	/** The image address made absolute against the page's, or '' if it is not http or https */
	public static function absolute(string $ref, string $base): string {
		$ref = trim($ref);
		$page = parse_url($base);
		if ($ref === '' || $page === false || !isset($page['host'])
			|| !in_array(strtolower($page['scheme'] ?? ''), ['http', 'https'], true)) {
			return '';
		}
		$scheme = strtolower($page['scheme']);
		$origin = $scheme . '://' . $page['host'] . (isset($page['port']) ? ':' . $page['port'] : '');
		$path = $page['path'] ?? '/';

		if (preg_match('~^([a-z][a-z0-9+.-]*):~i', $ref, $m)) {
			$url = $ref;
			$own = strtolower($m[1]);
			if (!in_array($own, ['http', 'https'], true)) {
				return '';
			}
		} elseif (str_starts_with($ref, '//')) {
			$url = $scheme . ':' . $ref;
		} elseif (str_starts_with($ref, '/')) {
			$url = $origin . self::withoutDots($ref);
		} elseif (str_starts_with($ref, '?')) {
			$url = $origin . $path . $ref;
		} elseif (str_starts_with($ref, '#')) {
			$url = $origin . $path . (isset($page['query']) ? '?' . $page['query'] : '') . $ref;
		} else {
			$url = $origin . self::withoutDots(substr($path, 0, strrpos($path, '/') + 1) . $ref);
		}
		$parts = parse_url($url);
		return $parts !== false && isset($parts['host']) && $parts['host'] !== '' ? $url : '';
	}

	// Removes . and .. from the path, leaving any query or fragment as it is
	private static function withoutDots(string $ref): string {
		$cut = strcspn($ref, '?#');
		$out = [];
		$segments = explode('/', substr($ref, 0, $cut));
		foreach ($segments as $i => $segment) {
			if ($segment === '..') {
				if (count($out) > 1) {
					array_pop($out);
				}
			} elseif ($segment !== '.') {
				$out[] = $segment;
			}
			if (($segment === '.' || $segment === '..') && $i === count($segments) - 1) {
				$out[] = '';
			}
		}
		return implode('/', $out) . substr($ref, $cut);
	}
}
