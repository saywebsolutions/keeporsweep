<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Controller;

use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\Config\IUserConfig;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IMimeTypeDetector;
use OCP\Files\IRootFolder;
use OCP\IConfig;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

class ApiController extends Controller {
	private const TEXT_LIMIT = 64 * 1024;
	private const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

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
			'folder' => $this->config->getUserValue($this->userId, $this->appName, 'folder', ''),
			'subfolders' => $this->config->getUserValue($this->userId, $this->appName, 'subfolders', '0') === '1',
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

	/**
	 * Remember the one folder whose files come up. An empty path means the whole Nextcloud,
	 * '/' the top folder.
	 *
	 * @param string $folder path from the user's root
	 */
	#[NoAdminRequired]
	public function folder(string $folder = '', bool $subfolders = false): DataResponse {
		// '/' stays: trimmed it would be empty, which means no folder chosen
		if ($folder !== '/') {
			$folder = rtrim($folder, '/');
		}
		if ($folder === '') {
			$this->config->deleteUserValue($this->userId, $this->appName, 'folder');
			$this->config->deleteUserValue($this->userId, $this->appName, 'subfolders');
			return new DataResponse(['folder' => '', 'subfolders' => false]);
		}
		if ($folder[0] !== '/' || str_contains($folder, "\0") || in_array('..', explode('/', $folder), true)) {
			return new DataResponse([], Http::STATUS_BAD_REQUEST);
		}
		$this->config->setUserValue($this->userId, $this->appName, 'folder', $folder);
		$this->config->setUserValue($this->userId, $this->appName, 'subfolders', $subfolders ? '1' : '0');
		return new DataResponse(['folder' => $folder, 'subfolders' => $subfolders]);
	}

	/**
	 * The text of a Word document, one line per paragraph: the first 64 KB, and whether there was more.
	 * Replies 415 if the file cannot be read as one.
	 */
	#[NoAdminRequired]
	public function docx(int $id): DataResponse {
		$file = $this->rootFolder->getUserFolder($this->userId)->getFirstNodeById($id);
		if (!$file instanceof File || !$file->isReadable()) {
			return new DataResponse([], Http::STATUS_NOT_FOUND);
		}

		$temp = null;
		$zip = new \ZipArchive();
		$opened = false;
		try {
			$path = $file->getStorage()->getLocalFile($file->getInternalPath());
			// zip:// takes the first '#' as the start of the entry name
			if (!is_string($path) || !preg_match('~^[\w/.\-]+$~', $path)) {
				$temp = tempnam(sys_get_temp_dir(), 'keeporsweep');
				if ($temp === false) {
					throw new \RuntimeException('Could not make a temporary file');
				}
				$in = $file->fopen('r');
				$out = fopen($temp, 'wb');
				$copied = $in && $out && stream_copy_to_stream($in, $out) !== false;
				$in && fclose($in);
				$out && fclose($out);
				if (!$copied) {
					throw new \RuntimeException('Could not copy the file');
				}
				$path = $temp;
			}
			$opened = $zip->open($path, \ZipArchive::RDONLY) === true;
			if (!$opened || $zip->locateName('word/document.xml') === false) {
				return new DataResponse([], Http::STATUS_UNSUPPORTED_MEDIA_TYPE);
			}
			$result = $this->docxText('zip://' . $path . '#word/document.xml');
			if ($result === null) {
				return new DataResponse([], Http::STATUS_UNSUPPORTED_MEDIA_TYPE);
			}
			return new DataResponse($result);
		} catch (\Exception $e) {
			$this->logger->info('Could not read a Word document', ['exception' => $e]);
			return new DataResponse([], Http::STATUS_UNSUPPORTED_MEDIA_TYPE);
		} finally {
			if ($opened) {
				$zip->close();
			}
			if ($temp !== null) {
				unlink($temp);
			}
		}
	}

	/**
	 * Walks the document in order and stops once it has more text than it will show.
	 *
	 * @return array{text: string, cut: bool}|null null if the XML cannot be read
	 */
	private function docxText(string $uri): ?array {
		$errors = libxml_use_internal_errors(true);
		libxml_clear_errors();
		$reader = new \XMLReader();
		try {
			if (!@$reader->open($uri, null, LIBXML_NONET)) {
				return null;
			}
			$text = '';
			$inText = false;
			// Tab stops in w:pPr/w:tabs are also w:tab; only those inside a run are text
			$runs = 0;
			$read = false;
			$more = false;
			while ($reader->read()) {
				$read = true;
				// Past the limit even without the newline that ends the last paragraph
				if (strlen($text) > self::TEXT_LIMIT + 1
					|| (strlen($text) > self::TEXT_LIMIT && !str_ends_with($text, "\n"))) {
					$more = true;
					break;
				}
				$type = $reader->nodeType;
				if ($inText && ($type === \XMLReader::TEXT || $type === \XMLReader::CDATA
					|| $type === \XMLReader::WHITESPACE || $type === \XMLReader::SIGNIFICANT_WHITESPACE)) {
					$text .= $reader->value;
					continue;
				}
				if ($reader->namespaceURI !== self::WORD) {
					continue;
				}
				$name = $reader->localName;
				if ($type === \XMLReader::ELEMENT) {
					if ($name === 't') {
						$inText = !$reader->isEmptyElement;
					} elseif ($name === 'r' && !$reader->isEmptyElement) {
						$runs++;
					} elseif ($name === 'tab' && $runs > 0) {
						$text .= "\t";
					} elseif (($name === 'br' || $name === 'cr') && $runs > 0) {
						$text .= "\n";
					} elseif ($name === 'p' && $reader->isEmptyElement) {
						$text .= "\n";
					}
				} elseif ($type === \XMLReader::END_ELEMENT) {
					if ($name === 't') {
						$inText = false;
					} elseif ($name === 'r' && $runs > 0) {
						$runs--;
					} elseif ($name === 'p') {
						$text .= "\n";
					}
				}
			}
			// Nothing read: the entry could not be opened, for one because it is encrypted
			if (!$read || (!$more && libxml_get_errors() !== [])) {
				return null;
			}
			if (str_ends_with($text, "\n")) {
				$text = substr($text, 0, -1);
			}
			$cut = strlen($text) > self::TEXT_LIMIT;
			return ['text' => $cut ? mb_strcut($text, 0, self::TEXT_LIMIT, 'UTF-8') : $text, 'cut' => $cut];
		} finally {
			$reader->close();
			libxml_clear_errors();
			libxml_use_internal_errors($errors);
		}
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
