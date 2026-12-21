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
	 * The export names, and the remembered links in an export there now, after merging in every link.
	 * Links whose export is gone stay in tabs.json but are not sent.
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

		return new DataResponse([
			'exports' => array_map('strval', array_keys($exports)),
			'links' => TabsStore::presentLinks($state, array_values($exports)),
		]);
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
