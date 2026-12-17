<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Controller;

use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\Config\IUserConfig;
use OCP\Files\Folder;
use OCP\Files\IMimeTypeDetector;
use OCP\Files\IRootFolder;
use OCP\IConfig;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

class ApiController extends Controller {
	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private IMimeTypeDetector $mimeTypes,
		private IConfig $config,
		private IUserConfig $userConfig,
		private LoggerInterface $logger,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	/**
	 * Every file the user is able to sweep, and an icon for each type among them.
	 */
	#[NoAdminRequired]
	public function files(): DataResponse {
		$root = $this->rootFolder->getUserFolder($this->userId);
		$files = [];
		$icons = [];

		foreach ($this->walk($root) as $file) {
			$mime = $file->getMimetype();
			$files[] = [
				'id' => $file->getId(),
				'path' => $root->getRelativePath($file->getPath()),
				'mime' => $mime,
				'size' => $file->getSize(),
				'mtime' => $file->getMTime(),
			];
			$icons[$mime] ??= $this->mimeTypes->mimeTypeIcon($mime);
		}

		return new DataResponse([
			'files' => $files,
			'icons' => (object)$icons,
			'excluded' => json_decode($this->config->getUserValue($this->userId, $this->appName, 'excluded', '[]')),
			'hasPlantKey' => $this->userConfig->getValueString($this->userId, $this->appName, 'plantnet_key') !== '',
		]);
	}

	/**
	 * Remember which folders to leave alone.
	 *
	 * @param string[] $folders paths from the user's root
	 */
	#[NoAdminRequired]
	public function exclude(array $folders = []): DataResponse {
		$folders = array_values(array_filter($folders, is_string(...)));
		$this->config->setUserValue($this->userId, $this->appName, 'excluded', json_encode($folders, JSON_THROW_ON_ERROR));
		return new DataResponse($folders);
	}

	private function walk(Folder $folder): \Generator {
		try {
			$nodes = $folder->getDirectoryListing();
		} catch (\Exception $e) {
			// One unreachable external storage must not hide everything else
			$this->logger->warning('Skipped a folder that cannot be read', ['exception' => $e]);
			return;
		}

		foreach ($nodes as $node) {
			if ($node instanceof Folder) {
				yield from $this->walk($node);
			} elseif ($node->isReadable() && $node->isDeletable()) {
				yield $node;
			}
		}
	}
}
