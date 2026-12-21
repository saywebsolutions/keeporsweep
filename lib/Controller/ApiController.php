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
	private const ODS = 'application/vnd.oasis.opendocument.spreadsheet';
	private const OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
	private const TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
	private const TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
	private const DRAW = 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0';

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
	 * The text of a Word document, one line per paragraph, or of an OpenDocument spreadsheet, one line per row:
	 * the first 64 KB, and whether there was more. Replies 415 if the file cannot be read as either.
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
			if ($opened && $zip->locateName('word/document.xml') !== false) {
				$result = $this->docxText('zip://' . $path . '#word/document.xml');
			} elseif ($opened && $zip->getFromName('mimetype') === self::ODS && $zip->locateName('content.xml') !== false) {
				$result = $this->odsText('zip://' . $path . '#content.xml');
			} else {
				return new DataResponse([], Http::STATUS_UNSUPPORTED_MEDIA_TYPE);
			}
			if ($result === null) {
				return new DataResponse([], Http::STATUS_UNSUPPORTED_MEDIA_TYPE);
			}
			return new DataResponse($result);
		} catch (\Exception $e) {
			$this->logger->info('Could not read a document', ['exception' => $e]);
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

	/**
	 * Walks the sheets in order, one line per row and a tab between cells, and stops once it has more text
	 * than it will show. Empty cells and rows are only counted, and written once something follows them, so
	 * the huge repeat counts LibreOffice writes at the end of a sheet cost nothing.
	 *
	 * @return array{text: string, cut: bool}|null null if the XML cannot be read
	 */
	private function odsText(string $uri): ?array {
		$errors = libxml_use_internal_errors(true);
		libxml_clear_errors();
		$reader = new \XMLReader();
		try {
			if (!@$reader->open($uri, null, LIBXML_NONET)) {
				return null;
			}
			$limit = self::TEXT_LIMIT;
			$text = '';
			$found = false;
			$read = false;
			$more = false;
			$inTable = false;
			// Empty rows not written yet, and the row being read
			$emptyRows = 0;
			$rowRepeat = 1;
			$rowStart = null;
			// Columns passed in this row, the last one written, and the cell being read
			$column = 0;
			$written = -1;
			$inCell = false;
			$columnRepeat = 1;
			$cellStart = null;
			$paragraphs = 0;
			$space = false;
			$inParagraph = 0;
			// Starts the row and the cell in the text on their first character
			$start = function () use (&$text, &$emptyRows, &$rowStart, &$column, &$written, &$cellStart, &$found, $limit): void {
				if ($rowStart === null) {
					$text .= str_repeat("\n", min($emptyRows, $limit) + 1);
					$emptyRows = 0;
					$rowStart = strlen($text);
				}
				if ($cellStart === null) {
					$text .= str_repeat("\t", min($column - $written, $limit + 1) - ($written < 0 ? 1 : 0));
					$cellStart = strlen($text);
					$found = true;
				}
			};
			$add = function (string $value) use (&$text, &$space, &$cellStart, $start): void {
				if ($value === '') {
					return;
				}
				if ($space && $cellStart !== null) {
					$text .= ' ';
				}
				$space = false;
				$start();
				$text .= $value;
			};

			$ok = $reader->read();
			while ($ok) {
				$read = true;
				if (strlen($text) > $limit) {
					$more = true;
					break;
				}
				$type = $reader->nodeType;
				$ns = $reader->namespaceURI;
				$name = $reader->localName;
				if ($inParagraph > 0 && ($type === \XMLReader::TEXT || $type === \XMLReader::CDATA
					|| $type === \XMLReader::WHITESPACE || $type === \XMLReader::SIGNIFICANT_WHITESPACE)) {
					$add(str_replace(["\t", "\r", "\n"], ' ', $reader->value));
				} elseif ($type === \XMLReader::ELEMENT && $inCell
					&& ($ns === self::DRAW || ($ns === self::OFFICE && $name === 'annotation'))) {
					// Comments and shapes are not what the cell shows
					$ok = $reader->next();
					continue;
				} elseif ($type === \XMLReader::ELEMENT && $ns === self::TABLE) {
					$repeat = max(1, (int)$reader->getAttributeNs('number-' . ($name === 'table-row' ? 'rows' : 'columns') . '-repeated', self::TABLE));
					if ($name === 'table') {
						$inTable = !$reader->isEmptyElement;
						$sheet = str_replace(["\t", "\r", "\n"], ' ', (string)$reader->getAttributeNs('name', self::TABLE));
						$text .= ($text === '' ? '' : "\n") . $sheet;
						$emptyRows = 0;
					} elseif ($name === 'table-row' && $inTable) {
						$rowRepeat = $repeat;
						$rowStart = null;
						$column = 0;
						$written = -1;
						if ($reader->isEmptyElement) {
							$emptyRows += $rowRepeat;
						}
					} elseif (($name === 'table-cell' || $name === 'covered-table-cell') && $inTable) {
						$columnRepeat = $repeat;
						$cellStart = null;
						$paragraphs = 0;
						$space = false;
						if ($reader->isEmptyElement) {
							$column += $columnRepeat;
						} else {
							$inCell = true;
						}
					}
				} elseif ($type === \XMLReader::END_ELEMENT && $ns === self::TABLE) {
					if ($name === 'table') {
						$inTable = false;
					} elseif ($name === 'table-row' && $inTable) {
						if ($rowStart === null) {
							$emptyRows += $rowRepeat;
						} else {
							$row = substr($text, $rowStart);
							for ($i = 1; $i < $rowRepeat && strlen($text) <= $limit; $i++) {
								$text .= "\n" . $row;
							}
						}
					} elseif (($name === 'table-cell' || $name === 'covered-table-cell') && $inCell) {
						$inCell = false;
						$inParagraph = 0;
						if ($cellStart !== null) {
							$cell = substr($text, $cellStart);
							for ($i = 1; $i < $columnRepeat && strlen($text) <= $limit; $i++) {
								$text .= "\t" . $cell;
							}
							$written = $column + $columnRepeat - 1;
						}
						$column += $columnRepeat;
					}
				} elseif ($inCell && $ns === self::TEXT) {
					if ($type === \XMLReader::ELEMENT) {
						if ($name === 'p' || $name === 'h') {
							$space = $space || $paragraphs > 0;
							$paragraphs++;
							$inParagraph += $reader->isEmptyElement ? 0 : 1;
						} elseif ($inParagraph > 0 && $name === 's') {
							$add(str_repeat(' ', min(max(1, (int)$reader->getAttributeNs('c', self::TEXT)), $limit + 1)));
						} elseif ($inParagraph > 0 && ($name === 'tab' || $name === 'line-break')) {
							$add(' ');
						}
					} elseif ($type === \XMLReader::END_ELEMENT && ($name === 'p' || $name === 'h') && $inParagraph > 0) {
						$inParagraph--;
					}
				}
				$ok = $reader->read();
			}
			// Nothing read: the entry could not be opened, for one because it is encrypted
			if (!$read || (!$more && libxml_get_errors() !== [])) {
				return null;
			}
			if (!$found) {
				return ['text' => '', 'cut' => false];
			}
			$cut = strlen($text) > $limit;
			return ['text' => $cut ? mb_strcut($text, 0, $limit, 'UTF-8') : $text, 'cut' => $cut];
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
