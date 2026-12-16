<?php
\OCP\Util::addScript('keeporsweep', 'script');
\OCP\Util::addStyle('keeporsweep', 'style');
?>
<div id="keeporsweep"
	data-files="<?php p($_['files']); ?>"
	data-dav="<?php p($_['dav']); ?>"
	data-preview="<?php p($_['preview']); ?>"
	data-open="<?php p($_['open']); ?>"
	data-pdf="<?php p($_['pdf']); ?>">
	<div class="stack">
		<p class="message" role="status">Loading your files…</p>
	</div>
	<p class="error" role="alert"></p>
	<div class="actions">
		<button type="button" class="sweep" title="Left arrow or Delete" disabled>Sweep</button>
		<button type="button" class="keep" title="Right arrow, Space or Enter" disabled>Keep</button>
	</div>
</div>
<template id="keeporsweep-card">
	<article class="card" inert>
		<div class="view"></div>
		<footer>
			<a class="name" target="_blank" rel="noopener" title="Open in Files"></a>
			<div class="detail"></div>
		</footer>
	</article>
</template>
