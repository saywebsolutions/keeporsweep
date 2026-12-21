<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Tabs;

/**
 * The rules for tabs.json, on plain arrays:
 * {"links": [{"url", "title", "state"}, ...]}. An old "folders" entry is ignored.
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
			return ['links' => []];
		}
		try {
			$data = json_decode($json, true, 512, JSON_THROW_ON_ERROR);
		} catch (\JsonException $e) {
			throw new \InvalidArgumentException('tabs.json is not valid JSON: ' . $e->getMessage(), 0, $e);
		}
		if (!is_array($data) || !is_array($data['links'] ?? [])) {
			throw new \InvalidArgumentException('tabs.json does not hold links');
		}
		$state = ['links' => []];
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
	 * The remembered links that are in an export there now, in stored order.
	 *
	 * @param list<array> $exports what BookmarkReader::read gave for each export
	 */
	public static function presentLinks(array $state, array $exports): array {
		$present = [];
		foreach ($exports as $folders) {
			foreach ($folders as $folder) {
				foreach ($folder['links'] as $link) {
					$present[$link['href']] = true;
				}
			}
		}
		return array_values(array_filter($state['links'], static fn (array $link): bool => isset($present[$link['url']])));
	}

	/**
	 * Adds the links in every folder of every export, and outside any; never removes one.
	 *
	 * @param list<array> $exports what BookmarkReader::read gave for each export
	 * @return array{0: array, 1: bool} the new state, and whether it changed
	 */
	public static function merge(array $state, array $exports): array {
		$index = [];
		foreach ($state['links'] as $i => $link) {
			$index[$link['url']] = $i;
		}
		$changed = false;
		foreach ($exports as $folders) {
			foreach ($folders as $folder) {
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

	/** Whether the url is remembered, exactly as stored */
	public static function has(array $state, string $url): bool {
		foreach ($state['links'] as $link) {
			if ($link['url'] === $url) {
				return true;
			}
		}
		return false;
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
