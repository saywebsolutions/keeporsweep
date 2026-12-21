<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Controller;

use OCA\KeepOrSweep\Tabs\BookmarkReader;
use OCA\KeepOrSweep\Tabs\TabsStore;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\Files\NotFoundException;
use OCP\IRequest;

/**
 * Tab links from bookmark exports in keeporsweep/tabs, each undecided, kept or swept.
 * Exports are only read; only tabs.json is ever written.
 */
class TabsController extends Controller {
	private const DIR = 'keeporsweep/tabs';
	private const STORE = 'tabs.json';

	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	/**
	 * The exports with their folders, and every remembered link, after merging in the chosen folders.
	 * A link is chosen when it is directly in a chosen folder of an export there now.
	 */
	#[NoAdminRequired]
	public function links(): DataResponse {
		$dir = $this->dir();
		try {
			$state = $this->load($dir);
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(['message' => $e->getMessage()], Http::STATUS_INTERNAL_SERVER_ERROR);
		}

		$reader = new BookmarkReader();
		$exports = [];
		foreach ($dir?->getDirectoryListing() ?? [] as $node) {
			if ($node instanceof File && strcasecmp(pathinfo($node->getName(), PATHINFO_EXTENSION), 'html') === 0) {
				$exports[$node->getName()] = $reader->read($node->getContent());
			}
		}
		ksort($exports, SORT_STRING);

		[$state, $changed] = TabsStore::merge($state, array_values($exports));
		if ($changed) {
			$this->save($state);
		}

		$answer = [];
		foreach ($exports as $name => $folders) {
			$answer[] = [
				'name' => (string)$name,
				'folders' => array_map(static fn (array $folder): array => [
					'path' => $folder['path'],
					'count' => count($folder['links']),
					'chosen' => TabsStore::isChosen($state, $folder['path']),
				], $folders),
			];
		}
		$chosen = TabsStore::chosenUrls($state, array_values($exports));
		$links = array_map(static fn (array $link): array => $link + ['chosen' => isset($chosen[$link['url']])], $state['links']);
		return new DataResponse(['exports' => $answer, 'links' => $links]);
	}

	/**
	 * Remember which folders hold tabs.
	 *
	 * @param list<list<string>> $folders paths, each a list of folder names from the top
	 */
	#[NoAdminRequired]
	public function folders(array $folders = []): DataResponse {
		try {
			$state = $this->load($this->dir());
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(['message' => $e->getMessage()], Http::STATUS_INTERNAL_SERVER_ERROR);
		}
		try {
			$state = TabsStore::setChosen($state, $folders);
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(['message' => $e->getMessage()], Http::STATUS_BAD_REQUEST);
		}
		$this->save($state);
		return new DataResponse(['folders' => $state['folders']]);
	}

	/**
	 * Mark one link undecided, kept or swept. Only tabs.json changes.
	 */
	#[NoAdminRequired]
	public function state(string $url, string $state): DataResponse {
		if (!in_array($state, TabsStore::STATES, true)) {
			return new DataResponse(['message' => 'Unknown state'], Http::STATUS_BAD_REQUEST);
		}
		try {
			$data = $this->load($this->dir());
		} catch (\InvalidArgumentException $e) {
			return new DataResponse(['message' => $e->getMessage()], Http::STATUS_INTERNAL_SERVER_ERROR);
		}
		try {
			$data = TabsStore::setState($data, $url, $state);
		} catch (\OutOfBoundsException) {
			return new DataResponse([], Http::STATUS_NOT_FOUND);
		}
		$this->save($data);
		return new DataResponse(['url' => $url, 'state' => $state]);
	}

	private function dir(): ?Folder {
		try {
			$dir = $this->rootFolder->getUserFolder($this->userId)->get(self::DIR);
		} catch (NotFoundException) {
			return null;
		}
		return $dir instanceof Folder ? $dir : null;
	}

	/** @throws \InvalidArgumentException if tabs.json is not valid */
	private function load(?Folder $dir): array {
		if ($dir === null || !$dir->nodeExists(self::STORE)) {
			return TabsStore::parse(null);
		}
		$file = $dir->get(self::STORE);
		if (!$file instanceof File) {
			throw new \InvalidArgumentException(self::STORE . ' is not a file');
		}
		return TabsStore::parse($file->getContent());
	}

	private function save(array $state): void {
		$dir = $this->rootFolder->getUserFolder($this->userId);
		foreach (explode('/', self::DIR) as $name) {
			$dir = $dir->nodeExists($name) ? $dir->get($name) : $dir->newFolder($name);
			if (!$dir instanceof Folder) {
				throw new \RuntimeException(self::DIR . ' is not a folder');
			}
		}
		$content = TabsStore::encode($state);
		if ($dir->nodeExists(self::STORE)) {
			$dir->get(self::STORE)->putContent($content);
		} else {
			$dir->newFile(self::STORE, $content);
		}
	}
}
