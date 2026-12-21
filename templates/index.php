<?php
\OCP\Util::addScript('keeporsweep', 'script');
\OCP\Util::addStyle('keeporsweep', 'style');
?>
<div id="keeporsweep"
	data-files="<?php p($_['files']); ?>"
	data-excluded="<?php p($_['excluded']); ?>"
	data-folder="<?php p($_['folder']); ?>"
	data-docx="<?php p($_['docx']); ?>"
	data-plants="<?php p($_['plants']); ?>"
	data-plant-key="<?php p($_['plantKey']); ?>"
	data-dav="<?php p($_['dav']); ?>"
	data-trash="<?php p($_['trash']); ?>"
	data-preview="<?php p($_['preview']); ?>"
	data-open="<?php p($_['open']); ?>"
	data-iphone="<?php p($_['iphone']); ?>"
	data-pdf="<?php p($_['pdf']); ?>">
	<div class="stack">
		<p class="message" role="status">Loading your files…</p>
	</div>
	<p class="error" hidden><span class="error-text" role="alert"></span><button type="button" class="dismiss" aria-label="Dismiss">×</button></p>
	<div class="actions">
		<button type="button" class="sweep" title="Left arrow or Delete" disabled>Sweep</button>
		<button type="button" class="keep" title="Right arrow, Space or Enter" disabled>Keep</button>
		<button type="button" class="undo" title="Ctrl+Z" disabled>Undo</button>
	</div>
	<button type="button" class="settings" disabled>Settings</button>
</div>
<template id="keeporsweep-card">
	<article class="card" inert>
		<header>
			<div class="about">
				<div class="path"></div>
				<div class="detail"></div>
			</div>
			<div class="size"></div>
		</header>
		<div class="result" role="status"></div>
		<div class="view"></div>
	</article>
</template>
