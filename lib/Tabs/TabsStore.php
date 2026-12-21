<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Tabs;

/**
 * The rules for tabs.json, on plain arrays:
 * {"folders": [[name, ...], ...], "links": [{"url", "title", "state"}, ...]}
 */
class TabsStore {
	public const UNDECIDED = 'undecided';
	public const KEPT = 'kept';
	public const SWEPT = 'swept';
	public const STATES = [self::UNDECIDED, self::KEPT, self::SWEPT];

	/**
	 * @param ?string $json the content of tabs.json, null if there is none
	 * @throws \InvalidArgumentException if it is not valid JSON of the right shape
	 */
	public static function parse(?string $json): array {
		if ($json === null) {
			return ['folders' => [], 'links' => []];
		}
		try {
			$data = json_decode($json, true, 512, JSON_THROW_ON_ERROR);
		} catch (\JsonException $e) {
			throw new \InvalidArgumentException('tabs.json is not valid JSON: ' . $e->getMessage(), 0, $e);
		}
		if (!is_array($data) || !is_array($data['folders'] ?? []) || !is_array($data['links'] ?? [])) {
			throw new \InvalidArgumentException('tabs.json does not hold folders and links');
		}
		$state = self::setChosen(['folders' => [], 'links' => []], $data['folders'] ?? []);
		foreach ($data['links'] ?? [] as $link) {
			if (!is_array($link) || !is_string($link['url'] ?? null) || !is_string($link['title'] ?? '')
				|| !in_array($link['state'] ?? null, self::STATES, true)) {
				throw new \InvalidArgumentException('tabs.json has a link without url or with an unknown state');
			}
			$state['links'][] = ['url' => $link['url'], 'title' => $link['title'] ?? '', 'state' => $link['state']];
		}
		return $state;
	}

	public static function encode(array $state): string {
		return json_encode($state, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE
			| JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR) . "\n";
	}

	/**
	 * @param mixed $paths folder paths, each a list of names from the top
	 * @throws \InvalidArgumentException if a path is not a list of strings
	 */
	public static function setChosen(array $state, mixed $paths): array {
		if (!is_array($paths)) {
			throw new \InvalidArgumentException('Folders must be a list of paths');
		}
		$chosen = [];
		foreach ($paths as $path) {
			if (!is_array($path) || !array_is_list($path) || count(array_filter($path, is_string(...))) !== count($path)) {
				throw new \InvalidArgumentException('Each folder must be a list of names');
			}
			$chosen[self::folderKey($path)] = $path;
		}
		$state['folders'] = array_values($chosen);
		return $state;
	}

	public static function folderKey(array $path): string {
		return json_encode(array_values($path), JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
	}

	public static function isChosen(array $state, array $path): bool {
		$key = self::folderKey($path);
		foreach ($state['folders'] as $chosen) {
			if (self::folderKey($chosen) === $key) {
				return true;
			}
		}
		return false;
	}

	/**
	 * The links directly in chosen folders of these exports.
	 *
	 * @param list<array> $exports what BookmarkReader::read gave for each export
	 * @return array<string, true> keyed by url
	 */
	public static function chosenUrls(array $state, array $exports): array {
		$urls = [];
		foreach ($exports as $folders) {
			foreach ($folders as $folder) {
				if (self::isChosen($state, $folder['path'])) {
					foreach ($folder['links'] as $link) {
						$urls[$link['href']] = true;
					}
				}
			}
		}
		return $urls;
	}

	/**
	 * Adds the links directly in chosen folders; never removes one.
	 *
	 * @param list<array> $exports what BookmarkReader::read gave for each export
	 * @return array{0: array, 1: bool} the new state, and whether it changed
	 */
	public static function merge(array $state, array $exports): array {
		$chosen = array_flip(array_map(self::folderKey(...), $state['folders']));
		$index = [];
		foreach ($state['links'] as $i => $link) {
			$index[$link['url']] = $i;
		}
		$changed = false;
		foreach ($exports as $folders) {
			foreach ($folders as $folder) {
				if (!isset($chosen[self::folderKey($folder['path'])])) {
					continue;
				}
				foreach ($folder['links'] as $link) {
					$i = $index[$link['href']] ?? null;
					if ($i === null) {
						$index[$link['href']] = count($state['links']);
						$state['links'][] = ['url' => $link['href'], 'title' => $link['title'], 'state' => self::UNDECIDED];
						$changed = true;
					} elseif ($link['title'] !== '' && $state['links'][$i]['title'] !== $link['title']) {
						$state['links'][$i]['title'] = $link['title'];
						$changed = true;
					}
				}
			}
		}
		return [$state, $changed];
	}

	/**
	 * @throws \InvalidArgumentException for a state other than undecided, kept or swept
	 * @throws \OutOfBoundsException for a url that is not remembered
	 */
	public static function setState(array $state, string $url, string $value): array {
		if (!in_array($value, self::STATES, true)) {
			throw new \InvalidArgumentException('Unknown state: ' . $value);
		}
		foreach ($state['links'] as $i => $link) {
			if ($link['url'] === $url) {
				$state['links'][$i]['state'] = $value;
				return $state;
			}
		}
		throw new \OutOfBoundsException('Unknown link');
	}
}
