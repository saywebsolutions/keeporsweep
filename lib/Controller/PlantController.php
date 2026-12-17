<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Controller;

use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\Config\IUserConfig;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\Http\Client\IClientService;
use OCP\IRequest;
use Psr\Log\LoggerInterface;

/**
 * Identifies plants with the Pl@ntNet API
 */
class PlantController extends Controller {
	private const API = 'https://my-api.plantnet.org/v2/identify/all';

	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private IUserConfig $config,
		private IClientService $clients,
		private LoggerInterface $logger,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	public function saveKey(string $key): DataResponse {
		$this->config->setValueString($this->userId, $this->appName, 'plantnet_key', trim($key), flags: IUserConfig::FLAG_SENSITIVE);
		return new DataResponse();
	}

	/**
	 * The most likely species, best first. Replies 412 if a working API key is needed.
	 */
	#[NoAdminRequired]
	public function identify(int $id): DataResponse {
		$key = $this->config->getValueString($this->userId, $this->appName, 'plantnet_key');
		if ($key === '') {
			return new DataResponse([], Http::STATUS_PRECONDITION_FAILED);
		}
		$file = $this->rootFolder->getUserFolder($this->userId)->getFirstNodeById($id);
		if (!$file instanceof File) {
			return new DataResponse([], Http::STATUS_NOT_FOUND);
		}

		try {
			$response = $this->clients->newClient()->post(self::API, [
				'query' => ['api-key' => $key, 'nb-results' => 3],
				'multipart' => [[
					'name' => 'images',
					'contents' => $file->fopen('r'),
					'filename' => $file->getName(),
					'headers' => ['Content-Type' => $file->getMimetype()],
				]],
				'http_errors' => false,
				'timeout' => 60,
			]);
			$status = $response->getStatusCode();
			$result = json_decode((string)$response->getBody(), true);
		} catch (\Exception $e) {
			// The message would put the key in the log: it is part of the address
			$this->logger->error('Could not reach Pl@ntNet: ' . $e::class);
			return new DataResponse([], Http::STATUS_BAD_GATEWAY);
		}

		if ($status === 404) { // its answer to a picture without a plant
			return new DataResponse([]);
		}
		if ($status === 401) {
			return new DataResponse([], Http::STATUS_PRECONDITION_FAILED);
		}
		if ($status === 429) {
			return new DataResponse([], Http::STATUS_TOO_MANY_REQUESTS);
		}
		if ($status !== 200 || !isset($result['results'])) {
			$this->logger->error('Pl@ntNet replied with status ' . $status);
			return new DataResponse([], Http::STATUS_BAD_GATEWAY);
		}

		return new DataResponse(array_map(static fn (array $one): array => [
			'name' => $one['species']['scientificNameWithoutAuthor'],
			'common' => $one['species']['commonNames'][0] ?? '',
			'score' => $one['score'],
			'gbif' => $one['gbif']['id'] ?? null,
		], $result['results']));
	}
}
