<?php

declare(strict_types=1);

namespace OCA\KeepOrSweep\Controller;

use OCP\App\IAppManager;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\ContentSecurityPolicy;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\IRequest;
use OCP\IURLGenerator;

class PageController extends Controller {
	public function __construct(
		string $appName,
		IRequest $request,
		private IURLGenerator $urlGenerator,
		private IAppManager $appManager,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function index(): TemplateResponse {
		return $this->render('files');
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function tabs(): TemplateResponse {
		return $this->render('tabs');
	}

	private function render(string $mode): TemplateResponse {
		$dav = $this->urlGenerator->getWebroot() . '/remote.php/dav';
		$user = rawurlencode((string)$this->userId);

		$response = new TemplateResponse($this->appName, 'index', [
			'mode' => $mode,
			'filesPage' => $this->urlGenerator->linkToRoute('keeporsweep.page.index'),
			'tabsPage' => $this->urlGenerator->linkToRoute('keeporsweep.page.tabs'),
			'tabsLinks' => $this->urlGenerator->linkToRoute('keeporsweep.tabs.links'),
			'tabsState' => $this->urlGenerator->linkToRoute('keeporsweep.tabs.state'),
			'tabsPreview' => $this->urlGenerator->linkToRoute('keeporsweep.tabs.preview'),
			'tabsPreviewImage' => $this->urlGenerator->linkToRoute('keeporsweep.tabs.previewImage'),
			'files' => $this->urlGenerator->linkToRoute('keeporsweep.api.files'),
			'excluded' => $this->urlGenerator->linkToRoute('keeporsweep.api.exclude'),
			'folder' => $this->urlGenerator->linkToRoute('keeporsweep.api.folder'),
			'docx' => $this->urlGenerator->linkToRoute('keeporsweep.api.docx', ['id' => 0]),
			'plants' => $this->urlGenerator->linkToRoute('keeporsweep.plant.identify', ['id' => 0]),
			'plantKey' => $this->urlGenerator->linkToRoute('keeporsweep.plant.saveKey'),
			'dav' => $dav . '/files/' . $user,
			'trash' => $this->appManager->isEnabledForUser('files_trashbin')
				? $dav . '/trashbin/' . $user
				: '',
			'preview' => $this->urlGenerator->linkToRoute('core.Preview.getPreviewByFileId'),
			'open' => $this->urlGenerator->linkToRoute('files.view.index'),
			// Opens a file in the iPhone app, once its id is added
			'iphone' => 'nextcloud://open-file?user=' . $user
				. '&link=' . rawurlencode($this->urlGenerator->getAbsoluteURL('/index.php/f/')),
			'pdf' => $this->appManager->isEnabledForUser('files_pdfviewer')
				? $this->urlGenerator->linkToRoute('files_pdfviewer.display.showPdfViewer')
				: '',
		]);

		// The PDF viewer runs in a frame
		$policy = new ContentSecurityPolicy();
		$policy->addAllowedFrameDomain("'self'");
		$response->setContentSecurityPolicy($policy);

		return $response;
	}
}
