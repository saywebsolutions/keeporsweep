(function () {
	'use strict'

	const TEXT_LIMIT = 64 * 1024

	// Text that is not filed under text/*
	const TEXT_TYPES = /^(text\/|message\/rfc822$|application\/(.+\+)?(json|xml|yaml|x-yaml|toml|javascript|x-javascript|typescript|sql|x-sql|x-php|x-sh|x-shellscript|x-perl|x-tex|x-subrip)$)/

	// Images every browser draws by itself. The ones that can move skip the
	// preview, which would freeze them.
	const WEB_IMAGES = /^image\/(jpeg|png|gif|webp|avif|bmp)$/
	const MOVING_IMAGES = /^image\/(gif|webp)$/

	let app, stack, message, error, sweepButton, keepButton, template, urls
	let icons = {}
	let files = []
	let current = null // { file, card }
	let upcoming = null

	function element(tag, properties) {
		return Object.assign(document.createElement(tag), properties)
	}

	function davUrl(file) {
		return urls.dav + file.path.split('/').map(encodeURIComponent).join('/')
	}

	function previewUrl(file) {
		return urls.preview + '?' + new URLSearchParams({
			fileId: file.id, x: 1600, y: 1600, a: 1, forceIcon: 0,
		})
	}

	/* Views: one function for each way to show a file */

	// The first picture that loads: preview, the image itself, type icon
	function showPicture(view, file) {
		const sources = [previewUrl(file)]
		if (WEB_IMAGES.test(file.mime)) {
			if (MOVING_IMAGES.test(file.mime)) {
				sources.unshift(davUrl(file))
			} else {
				sources.push(davUrl(file))
			}
		}

		const image = element('img', { alt: '', draggable: false })
		image.onerror = () => {
			if (sources.length) {
				image.src = sources.shift()
			} else {
				image.onerror = null
				image.className = 'icon'
				image.src = icons[file.mime]
			}
		}
		image.src = sources.shift()
		view.replaceChildren(image)
	}

	// Nextcloud serves SVG as plain text, so its type has to be put back.
	// Inside an img element its scripts do not run.
	async function showSvg(view, file) {
		try {
			const response = await fetch(davUrl(file))
			if (!response.ok) {
				throw new Error(response.status)
			}
			const url = URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: 'image/svg+xml' }))
			const image = element('img', { alt: '', draggable: false })
			image.onload = () => URL.revokeObjectURL(url)
			image.onerror = () => {
				URL.revokeObjectURL(url)
				showPicture(view, file)
			}
			image.src = url
			view.replaceChildren(image)
		} catch (e) {
			showPicture(view, file)
		}
	}

	function showVideo(view, file) {
		const video = element('video', { controls: true, playsInline: true, preload: 'metadata' })
		video.onerror = () => showPicture(view, file)
		video.src = davUrl(file)
		view.replaceChildren(video)
	}

	function showAudio(view, file) {
		showPicture(view, file)
		const audio = element('audio', { controls: true, preload: 'metadata' })
		audio.onerror = () => audio.remove()
		audio.src = davUrl(file)
		view.append(audio)
	}

	function showPdf(view, file) {
		view.replaceChildren(element('iframe', {
			title: 'PDF', src: urls.pdf + '?' + new URLSearchParams({ file: davUrl(file) }),
		}))
	}

	async function showText(view, file) {
		const pre = element('pre', { tabIndex: 0 })
		view.replaceChildren(pre)
		if (file.size === 0) {
			pre.textContent = '(Empty file)'
			return
		}
		try {
			const response = await fetch(davUrl(file), {
				headers: { Range: 'bytes=0-' + (TEXT_LIMIT - 1) },
			})
			if (!response.ok) {
				throw new Error(response.status)
			}
			const bytes = (await response.arrayBuffer()).slice(0, TEXT_LIMIT)
			const cut = file.size > TEXT_LIMIT
			// stream: leave out a character split by the cut
			pre.textContent = new TextDecoder().decode(bytes, { stream: cut })
				+ (cut ? '\n\n(First 64 KB shown)' : '')
		} catch (e) {
			showPicture(view, file)
		}
	}

	function viewFor(file) {
		if (file.mime.startsWith('video/')) return showVideo
		if (file.mime.startsWith('audio/')) return showAudio
		if (file.mime === 'image/svg+xml') return showSvg
		if (file.mime === 'application/pdf' && urls.pdf) return showPdf
		if (TEXT_TYPES.test(file.mime)) return showText
		return showPicture
	}

	/* Cards */

	function formatSize(bytes) {
		const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte']
		let i = 0
		while (bytes >= 1000 && i < units.length - 1) {
			bytes /= 1000
			i++
		}
		return new Intl.NumberFormat(undefined, {
			style: 'unit', unit: units[i], unitDisplay: i ? 'short' : 'long', maximumFractionDigits: 1,
		}).format(bytes)
	}

	function deal() {
		const file = files.pop()
		if (!file) {
			return null
		}
		const card = template.content.firstElementChild.cloneNode(true)
		const slash = file.path.lastIndexOf('/')
		const name = card.querySelector('.name')
		name.textContent = file.path.slice(slash + 1)
		name.href = urls.open + '?' + new URLSearchParams({ fileid: file.id })
		card.querySelector('.detail').textContent = [
			file.path.slice(0, slash + 1),
			formatSize(file.size),
			new Date(file.mtime * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' }),
		].join(' · ')
		viewFor(file)(card.querySelector('.view'), file)
		stack.prepend(card)
		return { file, card }
	}

	// Bring up the next card, and load the one after it underneath
	function next() {
		current = upcoming || deal()
		upcoming = current && deal()
		if (current) {
			current.card.inert = false
		} else {
			message.textContent = 'That’s all! Reload to go again.'
		}
		message.hidden = Boolean(current)
		sweepButton.disabled = keepButton.disabled = !current
	}

	function dismiss(direction) {
		const card = current.card
		card.inert = true
		card.querySelectorAll('video, audio').forEach((media) => media.pause())
		card.classList.add(direction)
		// Not animationend: it never fires when animations are turned off
		setTimeout(() => card.remove(), 300)
		next()
	}

	function keep() {
		if (current) {
			dismiss('kept')
		}
	}

	async function sweep() {
		if (!current) {
			return
		}
		const file = current.file
		dismiss('swept')
		try {
			const response = await fetch(davUrl(file), {
				method: 'DELETE',
				headers: { requesttoken: document.head.dataset.requesttoken },
				keepalive: true, // finish even if the page is closed
			})
			// 404: already gone, which is what was asked for
			if (!response.ok && response.status !== 404) {
				throw new Error(response.status)
			}
			error.textContent = ''
		} catch (e) {
			error.textContent = 'Could not sweep ' + file.path + '. It is still in your files.'
		}
	}

	function onKey(event) {
		const target = event.target
		if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
			|| (target !== document.body && !app.contains(target))
			|| target.closest('video, audio')) { // players have keys of their own
			return
		}
		const confirms = event.key === ' ' || event.key === 'Enter'
		if (confirms && target.closest('button, a, pre')) {
			return
		}
		if (confirms || event.key === 'ArrowRight') {
			event.preventDefault()
			keep()
		} else if (event.key === 'ArrowLeft' || event.key === 'Delete') {
			event.preventDefault()
			sweep()
		}
	}

	function shuffle(list) {
		for (let i = list.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[list[i], list[j]] = [list[j], list[i]]
		}
		return list
	}

	async function start() {
		app = document.getElementById('keeporsweep')
		urls = app.dataset
		template = document.getElementById('keeporsweep-card')
		stack = app.querySelector('.stack')
		message = app.querySelector('.message')
		error = app.querySelector('.error')
		sweepButton = app.querySelector('.sweep')
		keepButton = app.querySelector('.keep')

		sweepButton.addEventListener('click', sweep)
		keepButton.addEventListener('click', keep)
		document.addEventListener('keydown', onKey)

		try {
			const response = await fetch(urls.files, {
				headers: { requesttoken: document.head.dataset.requesttoken },
			})
			if (!response.ok) {
				throw new Error(response.status)
			}
			const result = await response.json()
			icons = result.icons
			files = shuffle(result.files)
		} catch (e) {
			message.textContent = 'Your files could not be loaded. Reload to try again.'
			return
		}
		next()
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', start)
	} else {
		start()
	}
})()
