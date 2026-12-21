<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Tabs;

use OCP\Http\Client\IClientService;
use OCP\ICache;
use OCP\ICacheFactory;
use Psr\Log\LoggerInterface;

/**
 * Previews of tab links, read from the page itself. Nextcloud's client refuses local and private addresses.
 * A page that answered is cached for a day, an empty preview too, so it is fetched at most once a day.
 * A failed fetch (no answer, a timeout, an error or a status outside 2xx) is cached for 10 minutes only,
 * as sites often refuse many quick requests and answer again a little later.
 */
class LinkPreviews {
	private const READ_TTL = 86400;
	private const FAILED_TTL = 600;
	private const PAGE_BYTES = 1024 * 1024;
	private const IMAGE_BYTES = 5 * 1024 * 1024;
	private const PAGE_TYPES = ['text/html', 'application/xhtml+xml'];
	private const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
	private const EMPTY = ['title' => '', 'description' => '', 'image' => ''];

	private ICache $cache;

	public function __construct(
		private IClientService $clientService,
		ICacheFactory $cacheFactory,
		private LoggerInterface $logger,
	) {
		$this->cache = $cacheFactory->createDistributed('keeporsweep-tabs-preview');
	}

	/**
	 * @return array{title: string, description: string, image: string} image is the absolute og:image address, or ''
	 */
	public function preview(string $url): array {
		$key = sha1($url);
		$cached = $this->cache->get($key);
		if (is_array($cached) && is_string($cached['title'] ?? null) && is_string($cached['description'] ?? null)
			&& is_string($cached['image'] ?? null)) {
			return $cached;
		}
		$preview = self::EMPTY;
		$ttl = self::READ_TTL;
		try {
			$page = $this->fetch($url, self::PAGE_TYPES, self::PAGE_BYTES, false);
			if ($page !== null) {
				$preview = (new PageReader())->read($page['bytes'], $url);
			}
		} catch (\Throwable $e) {
			$this->logger->debug('Could not read the page for a tab preview', ['exception' => $e]);
			$ttl = self::FAILED_TTL;
		}
		$this->cache->set($key, $preview, $ttl);
		return $preview;
	}

	/** @return ?array{type: string, bytes: string} null when there is no usable image */
	public function image(string $imageUrl): ?array {
		try {
			return $this->fetch($imageUrl, self::IMAGE_TYPES, self::IMAGE_BYTES, true);
		} catch (\Throwable $e) {
			$this->logger->debug('Could not fetch the image for a tab preview', ['exception' => $e]);
			return null;
		}
	}

	/**
	 * @param list<string> $types the content types accepted
	 * @param bool $whole give up on a body over $limit rather than read its start
	 * @return ?array{type: string, bytes: string} null when the answer is not usable
	 * @throws \RuntimeException on a status outside 2xx, so a refused page counts as a failed fetch
	 */
	private function fetch(string $url, array $types, int $limit, bool $whole): ?array {
		if (!preg_match('~^https?://~i', $url)) {
			return null;
		}
		$response = $this->clientService->newClient()->get($url, [
			'timeout' => 8,
			'stream' => true,
			'http_errors' => false,
		]);
		$body = $response->getBody();
		try {
			$status = $response->getStatusCode();
			$type = strtolower(trim(explode(';', $response->getHeader('Content-Type'))[0]));
			if ($status < 200 || $status >= 300) {
				throw new \RuntimeException('Status ' . $status);
			}
			if (!in_array($type, $types, true)) {
				return null;
			}
			$bytes = self::read($body, $limit + 1);
			if (strlen($bytes) > $limit) {
				if ($whole) {
					return null;
				}
				$bytes = substr($bytes, 0, $limit);
			}
			return ['type' => $type, 'bytes' => $bytes];
		} finally {
			if (is_resource($body)) {
				fclose($body);
			}
		}
	}

	/** @param string|resource $body */
	private static function read($body, int $limit): string {
		if (!is_resource($body)) {
			return substr((string)$body, 0, $limit);
		}
		$bytes = '';
		while (strlen($bytes) < $limit && !feof($body)) {
			$chunk = fread($body, min(65536, $limit - strlen($bytes)));
			if ($chunk === false) {
				throw new \RuntimeException('Could not read the response');
			}
			$bytes .= $chunk;
		}
		return $bytes;
	}
}
