<?php

// Run with: php tests/link-previews.php

declare(strict_types=1);

// Small stand-ins for the Nextcloud and PSR interfaces LinkPreviews uses, so it runs without Nextcloud.
namespace OCP\Http\Client {
	interface IResponse {
		public function getBody();
		public function getStatusCode(): int;
		public function getHeader(string $key): string;
	}
	interface IClient {
		public function get(string $uri, array $options = []): IResponse;
	}
	interface IClientService {
		public function newClient(): IClient;
	}
}

namespace OCP {
	interface ICache {
		public function get($key);
		public function set($key, $value, $ttl = 0);
	}
	interface ICacheFactory {
		public function createDistributed(string $prefix = ''): ICache;
	}
}

namespace Psr\Log {
	interface LoggerInterface {
		public function debug($message, array $context = []): void;
	}
}

namespace {
	require_once __DIR__ . '/../lib/Tabs/PageReader.php';
	require_once __DIR__ . '/../lib/Tabs/LinkPreviews.php';

	use OCA\KeepOrSweep\Tabs\LinkPreviews;
	use OCP\Http\Client\IClient;
	use OCP\Http\Client\IClientService;
	use OCP\Http\Client\IResponse;
	use OCP\ICache;
	use OCP\ICacheFactory;
	use Psr\Log\LoggerInterface;

	$failures = 0;
	function check(bool $ok, string $what): void {
		global $failures;
		if (!$ok) {
			$failures++;
			fwrite(STDERR, "FAIL: $what\n");
		}
	}

	final class FakeResponse implements IResponse {
		public function __construct(private int $status, private string $type, private string $body) {
		}
		public function getBody() {
			return $this->body;
		}
		public function getStatusCode(): int {
			return $this->status;
		}
		public function getHeader(string $key): string {
			return strtolower($key) === 'content-type' ? $this->type : '';
		}
	}

	/** Answers with the response given, or throws the exception given. */
	final class FakeClient implements IClient, IClientService {
		public function __construct(private IResponse|\Throwable $answer) {
		}
		public function newClient(): IClient {
			return $this;
		}
		public function get(string $uri, array $options = []): IResponse {
			if ($this->answer instanceof \Throwable) {
				throw $this->answer;
			}
			return $this->answer;
		}
	}

	final class FakeCache implements ICache, ICacheFactory {
		public array $sets = [];
		public function createDistributed(string $prefix = ''): ICache {
			return $this;
		}
		public function get($key) {
			return null;
		}
		public function set($key, $value, $ttl = 0) {
			$this->sets[] = [$value, $ttl];
			return true;
		}
	}

	final class FakeLogger implements LoggerInterface {
		public function debug($message, array $context = []): void {
		}
	}

	$empty = ['title' => '', 'description' => '', 'image' => ''];
	$day = 86400;
	$tenMinutes = 600;

	/** @return array{0: array, 1: list<array{0: mixed, 1: int}>} the preview and what was cached */
	function preview(IResponse|\Throwable $answer): array {
		$cache = new FakeCache();
		$preview = (new LinkPreviews(new FakeClient($answer), $cache, new FakeLogger()))->preview('https://example.com/page');
		return [$preview, $cache->sets];
	}

	// A page that was read is kept for a day
	[$preview, $sets] = preview(new FakeResponse(200, 'text/html; charset=utf-8', '<title>Hello</title>'));
	check($preview['title'] === 'Hello', 'a page with a title gives that title');
	check($sets === [[$preview, $day]], 'a page with a title is cached for a day');

	// A page that answered with nothing to show is kept for a day too
	[$preview, $sets] = preview(new FakeResponse(200, 'text/html', '<p>nothing here</p>'));
	check($preview === $empty, 'a page without title, description or image gives an empty preview');
	check($sets === [[$empty, $day]], 'a page without title, description or image is cached for a day');

	// A refused page is kept for 10 minutes
	foreach ([429, 503, 404, 301, 199] as $status) {
		[$preview, $sets] = preview(new FakeResponse($status, 'text/html', '<title>Refused</title>'));
		check($preview === $empty, "status $status gives an empty preview");
		check($sets === [[$empty, $tenMinutes]], "status $status is cached for 10 minutes");
	}

	// A fetch that throws, as a timeout or an unreachable host does, is kept for 10 minutes
	foreach (['a timeout' => new \RuntimeException('cURL error 28: Operation timed out'),
		'an unreachable host' => new \RuntimeException('cURL error 6: Could not resolve host'),
		'any other error' => new \Error('broken')] as $what => $error) {
		[$preview, $sets] = preview($error);
		check($preview === $empty, "$what gives an empty preview");
		check($sets === [[$empty, $tenMinutes]], "$what is cached for 10 minutes");
	}

	if ($failures > 0) {
		fwrite(STDERR, "$failures check(s) failed\n");
		exit(1);
	}
	echo "link-previews: all checks passed\n";
}
