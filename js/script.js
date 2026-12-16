(function () {
	'use strict'

	const TEXT_LIMIT = 64 * 1024

	// Text that is not filed under text/*
	const TEXT_TYPES = /^(text\/|message\/rfc822$|application\/(.+\+)?(json|xml|yaml|x-yaml|toml|javascript|x-javascript|typescript|sql|x-sql|x-php|x-sh|x-shellscript|x-perl|x-tex|x-subrip)$)/

	// Images every browser draws by itself. The ones that can move skip the
	// preview, which would freeze them.
	const WEB_IMAGES = /^image\/(jpeg|png|gif|webp|avif|bmp)$/
	const MOVING_IMAGES = /^image\/(gif|webp)$/

	let app, stack, message, error, sweepButton, keepButton, undoButton, template, urls
	let icons = {}
	// An item is a file, or a folder the user went to: { folder: true, children, … }
	let files = [] // the pile, next one last
	let known = new Set() // every file that has not been swept
	let current = null // { file, card }
	let upcoming = null
	let decisions = [] // { file, choice, deleted, pile }, latest last
	let sweeps = Promise.resolve() // settles when every sweep so far is done
	let undoing = false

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

	function showFolder(view, folder) {
		const list = element('ul', { tabIndex: 0 })
		for (const child of folder.children) {
			const row = element('li')
			const path = folder.path + '/' + child.name
			row.append(
				child.folder ? folderLink(path, child.name + '/') : element('span', { textContent: child.name }),
				element('span', { textContent: formatSize(child.size) }),
			)
			list.append(row)
		}
		if (!folder.children.length) {
			list.append(element('li', { textContent: '(Empty folder)' }))
		}
		view.replaceChildren(list)
	}

	function viewFor(file) {
		if (file.folder) return showFolder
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

	function folderLink(path, text) {
		const link = element('a', {
			textContent: text,
			title: 'Go to this folder',
			href: urls.open + '?' + new URLSearchParams({ dir: path }),
		})
		link.addEventListener('click', (event) => {
			if (!event.ctrlKey && !event.metaKey && !event.shiftKey) { // those open a tab
				event.preventDefault()
				goTo(path)
			}
		})
		return link
	}

	// The whole path, with a link on each folder along the way
	function showPath(line, file) {
		const names = file.path.split('/').slice(1)
		const name = names.pop()
		let path = ''
		for (const folder of names) {
			path += '/' + folder
			line.append('/', folderLink(path, folder))
		}
		line.append('/', element('a', {
			className: 'name',
			textContent: name,
			title: 'Open in Files',
			target: '_blank',
			rel: 'noopener',
			href: urls.open + '?' + new URLSearchParams(file.folder ? { dir: file.path } : { fileid: file.id }),
		}))
	}

	function filesIn(folder) {
		return [...known].filter((file) => file.path.startsWith(folder.path + '/'))
	}

	function deal() {
		const file = files.pop()
		if (!file) {
			return null
		}
		const card = template.content.firstElementChild.cloneNode(true)
		showPath(card.querySelector('.path'), file)
		card.querySelector('.size').textContent = formatSize(file.size)
		if (file.folder) {
			const count = filesIn(file).length
			card.querySelector('.detail').textContent = 'Folder with ' + count + (count === 1 ? ' file' : ' files') + ' in all'
		} else {
			card.querySelector('.detail').textContent = new Date(file.mtime * 1000)
				.toLocaleDateString(undefined, { dateStyle: 'medium' })
		}
		viewFor(file)(card.querySelector('.view'), file)
		stack.prepend(card)
		return { file, card }
	}

	function enable(button, enabled) {
		if (!enabled) {
			button.blur() // a disabled button with focus would swallow the keys
		}
		button.disabled = !enabled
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
		enable(sweepButton, current && !current.file.locked)
		sweepButton.textContent = current && current.file.folder ? 'Sweep Folder' : 'Sweep'
		enable(keepButton, current)
		const last = decisions[decisions.length - 1]
		enable(undoButton, last)
		undoButton.textContent = !last ? 'Undo' : last.choice === 'swept' ? 'Undo Sweep' : 'Undo Keep'
	}

	// Put the cards on the table back on the pile
	function gather() {
		for (const dealt of [upcoming, current]) {
			if (dealt) {
				dealt.card.remove()
				files.push(dealt.file)
			}
		}
		current = upcoming = null
	}

	async function propfind(url, props) {
		const response = await fetch(url, {
			method: 'PROPFIND',
			headers: {
				requesttoken: document.head.dataset.requesttoken,
				Depth: '1',
				'Content-Type': 'application/xml',
			},
			body: '<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop>' + props + '</d:prop></d:propfind>',
		})
		if (!response.ok) {
			throw new Error(response.status)
		}
		const xml = new DOMParser().parseFromString(await response.text(), 'application/xml')
		return [...xml.getElementsByTagNameNS('DAV:', 'response')].map((node) => {
			const value = (name) => node.getElementsByTagNameNS('http://owncloud.org/ns', name)[0]?.textContent
			const href = node.getElementsByTagNameNS('DAV:', 'href')[0].textContent
			return {
				href,
				name: decodeURIComponent(href.replace(/\/$/, '').split('/').pop()),
				id: Number(value('fileid')),
				size: Number(value('size')),
				permissions: value('permissions') || '',
				folder: node.getElementsByTagNameNS('DAV:', 'collection').length > 0,
			}
		})
	}

	// Lay a folder on top. Keeping it leads back to the file underneath.
	async function goTo(path) {
		const from = current
		try {
			const [folder, ...children] = await propfind(davUrl({ path }),
				'<d:resourcetype/><oc:fileid/><oc:size/><oc:permissions/>')
			if (current !== from || undoing) {
				return // decided in the meantime
			}
			children.sort((a, b) => b.folder - a.folder || a.name.localeCompare(b.name, undefined, { numeric: true }))
			gather()
			if (from && from.file.folder) {
				files.pop() // from folder to folder: no need to pass through this one again
			}
			files.push({
				folder: true, path, id: folder.id, size: folder.size, children,
				locked: !folder.permissions.includes('D'),
			})
			error.textContent = ''
			next()
		} catch (e) {
			error.textContent = 'Could not open ' + path + '.'
		}
	}

	function dismiss(choice) {
		const card = current.card
		card.inert = true
		card.querySelectorAll('video, audio').forEach((media) => media.pause())
		card.classList.add(choice)
		// Not animationend: it never fires when animations are turned off
		setTimeout(() => card.remove(), 300)
		next()
	}

	function keep() {
		if (current) {
			decisions.push({ file: current.file, choice: 'kept' })
			dismiss('kept')
		}
	}

	function sweep() {
		if (!current || current.file.locked) {
			return
		}
		const file = current.file
		if (file.folder && !urls.trash
			&& !confirm('Delete ' + file.path + ' and everything in it? This cannot be undone.')) {
			return
		}
		const deleted = remove(file)
		sweeps = Promise.all([sweeps, deleted])
		let pile
		if (file.folder) {
			// Everything inside goes with it
			if (upcoming) {
				upcoming.card.remove()
				files.push(upcoming.file)
				upcoming = null
			}
			pile = files
			files = files.filter((other) => !other.path.startsWith(file.path + '/'))
		}
		if (urls.trash) {
			decisions.push({ file, choice: 'swept', deleted, pile })
		} else {
			decisions = [] // gone for good, and undo goes back in order
		}
		dismiss('swept')
	}

	// Resolves to whether the file was deleted
	async function remove(file) {
		const gone = file.folder ? filesIn(file) : [file]
		try {
			if (file.folder) {
				await sweeps // a file still being deleted would lock its folder
			}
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
			gone.forEach((one) => known.delete(one))
			file.gone = gone
			return true
		} catch (e) {
			error.textContent = 'Could not sweep ' + file.path + '. It is still in your files.'
			return false
		}
	}

	// Find the file among the deleted ones by its id, and move it back
	async function restore(file) {
		const item = (await propfind(urls.trash + '/trash', '<oc:fileid/>')).find(({ id }) => id === file.id)
		if (!item) {
			throw new Error('Not among the deleted files')
		}
		const moved = await fetch(item.href, {
			method: 'MOVE',
			headers: {
				requesttoken: document.head.dataset.requesttoken,
				Destination: location.origin + urls.trash + '/restore/' + encodeURIComponent(item.name),
			},
		})
		if (!moved.ok) {
			throw new Error(moved.status)
		}
		file.gone.forEach((one) => known.add(one))
	}

	async function undo() {
		if (undoing || !decisions.length) {
			return
		}
		undoing = true
		const decision = decisions.pop()
		const { file, choice, deleted, pile } = decision
		try {
			// Nothing to restore if the sweep itself had failed
			if (await deleted) {
				await restore(file)
			}
			error.textContent = ''
			gather()
			files = pile || files
			files.push(file)
			next()
			current.card.classList.add('back-' + choice)
		} catch (e) {
			error.textContent = 'Could not bring back ' + file.path + '. Look for it in Deleted files.'
			decisions.push(decision)
		}
		undoing = false
	}

	function onKey(event) {
		const target = event.target
		if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key === 'z'
			&& (target === document.body || app.contains(target))) {
			event.preventDefault()
			undo()
			return
		}
		if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
			|| (target !== document.body && !app.contains(target))
			|| target.closest('video, audio')) { // players have keys of their own
			return
		}
		const confirms = event.key === ' ' || event.key === 'Enter'
		if (confirms && target.closest('button, a, pre, ul')) {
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
		undoButton = app.querySelector('.undo')

		sweepButton.addEventListener('click', sweep)
		keepButton.addEventListener('click', keep)
		undoButton.addEventListener('click', undo)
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
			known = new Set(files)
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
