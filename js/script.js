(function () {
	'use strict'

	const TEXT_LIMIT = 64 * 1024
	const ODS = 'application/vnd.oasis.opendocument.spreadsheet'

	// Text that is not filed under text/*
	const TEXT_TYPES = /^(text\/|message\/rfc822$|application\/(.+\+)?(json|xml|yaml|x-yaml|toml|javascript|x-javascript|typescript|sql|x-sql|x-php|x-sh|x-shellscript|x-perl|x-tex|x-subrip)$)/

	// Images every browser draws by itself. The ones that can move skip the
	// preview, which would freeze them.
	const WEB_IMAGES = /^image\/(jpeg|png|gif|webp|avif|bmp)$/
	const MOVING_IMAGES = /^image\/(gif|webp)$/

	let app, stack, message, error, sweepButton, skipButton, keepButton, undoButton, template, urls
	let icons = {}
	// An item is a file, or a folder the user went to: { folder: true, children, … }.
	// Paths start with a slash; the root folder is '',
	// and its card is the settings
	let files = [] // the pile, next one last
	let aside = [] // files in excluded folders or outside the chosen folder
	let excluded = [] // paths of folders to leave alone
	let chosen = '' // the one folder the pile is limited to, '/' for the top one, '' for the whole Nextcloud
	let subfolders = false // whether files below the chosen folder count too
	let hasPlantKey = false
	let known = new Set() // every file that has not been swept
	let current = null // { file, card }
	let upcoming = null
	let decisions = [] // { file, choice, deleted, pile, time, count }, latest last
	let sweeps = Promise.resolve() // settles when every sweep so far is done
	let undoing = false
	// What the buttons and keys do; Tabs puts in its own, and only Tabs can skip
	let actions = { keep, sweep, skip: null, undo, settings: () => goTo('') }

	function element(tag, properties) {
		return Object.assign(document.createElement(tag), properties)
	}

	// The error line holds the text and its × button; clearing the text must not remove the button
	function showError(text) {
		error.querySelector('.error-text').textContent = text
		error.hidden = !text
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

	// The viewer encodes the address by itself, so it has to get a plain one
	function showPdf(view, file) {
		view.replaceChildren(element('iframe', {
			title: 'PDF', src: urls.pdf + '?' + new URLSearchParams({ file: decodeURIComponent(davUrl(file)) }),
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

	// The server reads the text out of the document
	async function showDocx(view, file) {
		const pre = element('pre', { tabIndex: 0 })
		view.replaceChildren(pre)
		try {
			const response = await fetch(urls.docx.replace(/0$/, file.id), {
				headers: { requesttoken: document.head.dataset.requesttoken },
			})
			if (!response.ok) {
				throw new Error(response.status)
			}
			const { text, cut } = await response.json()
			const empty = file.mime === ODS ? '(Empty spreadsheet)' : '(Empty document)'
			pre.textContent = text === '' ? empty : text + (cut ? '\n\n(First 64 KB shown)' : '')
		} catch (e) {
			showPicture(view, file)
		}
	}

	function showFolder(view, folder) {
		const list = element('ul', { tabIndex: 0 })
		const heading = (text) => list.append(element('li', { className: 'heading', textContent: text }))
		const row = (name, ...rest) => {
			const item = element('li')
			item.append(name, ...rest)
			list.append(item)
		}
		const size = (child) => element('span', { className: 'of', textContent: formatSize(child.size) })
		const pathOf = (child) => folder.path + '/' + child.name

		if (folder.path === '') {
			heading('Pl@ntNet API key, to identify plants')
			row(plantKeyForm())
			heading('Folder: only its files come up')
			row(...folderChoice())
			heading('Excluded folders: their files never come up, and cannot be swept')
			excluded.forEach((path) => row(folderLink(path, path), excludeButton(path)))
			if (!excluded.length) {
				row('None yet')
			}
			heading('Your folders')
			row(folderLink('', '/'), useOnlyButton('/'))
			folder.children.filter((child) => child.folder && !isExcluded(pathOf(child)))
				.forEach((child) => row(folderLink(pathOf(child), child.name), size(child),
					useOnlyButton(pathOf(child)), excludeButton(pathOf(child))))
		} else {
			const inside = new Set(filesIn(folder).map((file) => file.path))
			const fileName = (child) => inside.has(pathOf(child)) && !isExcluded(pathOf(child))
				? element('a', { textContent: child.name, title: 'Go to this file', href: addressOf(pathOf(child)) })
				: element('span', { textContent: child.name })
			folder.children.forEach((child) => row(
				child.folder ? folderLink(pathOf(child), child.name + '/') : fileName(child),
				size(child),
			))
			if (!folder.children.length) {
				row('(Empty folder)')
			}
		}
		view.replaceChildren(list)
	}

	/* Excluded folders */

	function isExcluded(path) {
		return excluded.some((one) => (path + '/').startsWith(one + '/'))
	}

	// Sort the pile again after a change: excluded files and files outside the chosen folder out,
	// others back in at the bottom. Swept files stay aside, as undo can bring them back.
	function setAside() {
		const all = [...new Set([...aside, ...files])]
		const out = (item) => !item.folder && (isExcluded(item.path) || !inScope(item.path))
		aside = all.filter(out)
		files = all.filter((item) => !out(item) && (item.folder || known.has(item)))
	}

	function excludeButton(path) {
		const on = excluded.includes(path)
		const button = element('button', { type: 'button', textContent: on ? 'Include' : 'Exclude' })
		button.setAttribute('aria-label', button.textContent + ' ' + path)
		button.addEventListener('click', async () => {
			button.disabled = true
			const folders = on
				? excluded.filter((one) => one !== path)
				: [...excluded.filter((one) => !one.startsWith(path + '/')), path].sort()
			try {
				const response = await fetch(urls.excluded, {
					method: 'PUT',
					headers: {
						requesttoken: document.head.dataset.requesttoken,
						'Content-Type': 'application/json',
					},
					body: JSON.stringify({ folders }),
				})
				if (!response.ok) {
					throw new Error(response.status)
				}
				excluded = folders
				showError('')
				gather()
				setAside()
				next()
			} catch (e) {
				showError('Could not save the excluded folders.')
				button.disabled = false
			}
		})
		return button
	}

	/* The chosen folder */

	function inScope(path) {
		if (!chosen) {
			return true
		}
		const base = chosen === '/' ? '' : chosen
		return subfolders
			? path.startsWith(base + '/')
			: path.slice(0, path.lastIndexOf('/')) === base
	}

	async function saveFolder(folder, withSubfolders, control) {
		control.disabled = true
		try {
			const response = await send('PUT', urls.folder, { folder, subfolders: withSubfolders })
			if (!response.ok) {
				throw new Error(response.status)
			}
			chosen = folder
			subfolders = withSubfolders
			showError('')
			gather()
			setAside()
			next()
		} catch (e) {
			showError('Could not save the chosen folder.')
			control.disabled = false
		}
	}

	function useOnlyButton(path) {
		const button = element('button', { type: 'button', textContent: 'Use only this folder', disabled: path === chosen })
		button.setAttribute('aria-label', 'Use only ' + path)
		button.addEventListener('click', () => saveFolder(path, subfolders, button))
		return button
	}

	// The chosen folder, Include subfolders and Clear, for one row of the settings
	function folderChoice() {
		const box = element('input', { type: 'checkbox', checked: subfolders, disabled: !chosen })
		box.addEventListener('change', () => saveFolder(chosen, box.checked, box))
		const label = element('label', { className: 'subfolders' })
		label.append(box, ' Include subfolders')
		const clear = element('button', { type: 'button', textContent: 'Clear', disabled: !chosen })
		clear.addEventListener('click', () => saveFolder('', false, clear))
		return [chosen ? folderLink(chosen === '/' ? '' : chosen, chosen) : 'Your whole Nextcloud', label, clear]
	}

	/* Workflows: things to do with a file besides keeping or sweeping it.
	   Each one offers a link on the files it fits, and shows its result on the card. */

	const workflows = [
		{ name: 'Identify Plant', fits: (file) => /^image\/(jpeg|png)$/.test(file.mime), run: identifyPlant },
	]

	function workflowLink(workflow, file, result) {
		const link = element('button', { type: 'button', className: 'workflow', textContent: workflow.name })
		link.addEventListener('click', async () => {
			link.disabled = true
			result.textContent = 'Working…'
			try {
				await workflow.run(file, result)
			} catch (e) {
				result.textContent = e.message
			}
			link.disabled = false
		})
		return link
	}

	function send(method, url, body) {
		return fetch(url, {
			method,
			headers: {
				requesttoken: document.head.dataset.requesttoken,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})
	}

	async function identifyPlant(file, result) {
		const response = await send('POST', urls.plants.replace(/0$/, file.id))
		if (response.status === 412) {
			const link = element('button', { type: 'button', className: 'workflow', textContent: 'Settings' })
			link.addEventListener('click', () => goTo(''))
			result.replaceChildren(hasPlantKey
				? 'Pl@ntNet did not accept your API key. Replace it in '
				: 'This needs a Pl@ntNet API key. Add it in ', link)
			return
		}
		if (!response.ok) {
			throw new Error(response.status === 429
				? 'No Pl@ntNet identifications left for today.'
				: 'Pl@ntNet could not identify this picture. Try again later.')
		}
		const species = await response.json()
		if (!species.length) {
			result.textContent = 'Pl@ntNet sees no plant in this picture.'
			return
		}
		const percent = new Intl.NumberFormat(undefined, { style: 'percent' })
		const list = element('ul')
		for (const { name, common, score, gbif } of species) {
			const item = element('li')
			const label = element(gbif ? 'a' : 'span', { textContent: common || name })
			if (gbif) {
				Object.assign(label, {
					href: 'https://www.gbif.org/species/' + gbif, target: '_blank', rel: 'noopener', title: 'Open in GBIF',
				})
			}
			item.append(label, element('i', { textContent: common && name }),
				element('span', { className: 'of', textContent: percent.format(score) }))
			list.append(item)
		}
		result.replaceChildren(list)
	}

	function plantKeyForm() {
		const form = element('form')
		const input = element('input', {
			type: 'password', required: true, autocomplete: 'off', placeholder: hasPlantKey ? 'Saved' : 'None yet',
		})
		input.setAttribute('aria-label', 'Pl@ntNet API key')
		form.append(input, element('button', { textContent: hasPlantKey ? 'Replace' : 'Save' }), element('a', {
			textContent: 'Get a key', href: 'https://my.plantnet.org', target: '_blank', rel: 'noopener',
		}))
		form.addEventListener('submit', async (event) => {
			event.preventDefault()
			try {
				const response = await send('PUT', urls.plantKey, { key: input.value })
				if (!response.ok) {
					throw new Error(response.status)
				}
				hasPlantKey = true
				showError('')
				form.replaceWith(plantKeyForm())
			} catch (e) {
				showError('Could not save the Pl@ntNet API key.')
			}
		})
		return form
	}

	function viewFor(file) {
		if (file.folder) return showFolder
		if (file.mime.startsWith('video/')) return showVideo
		if (file.mime.startsWith('audio/')) return showAudio
		if (file.mime === 'image/svg+xml') return showSvg
		if (file.mime === 'application/pdf' && urls.pdf) return showPdf
		if (file.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return showDocx
		if (file.mime === ODS) return showDocx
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
			href: urls.open + '?' + new URLSearchParams({ dir: path || '/' }),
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
		if (file.path === '') {
			line.append(element('b', { className: 'name', textContent: 'Settings' }))
			return
		}
		const names = file.path.split('/').slice(1)
		const name = names.pop()
		let path = ''
		for (const folder of names) {
			path += '/' + folder
			line.append('/', folderLink(path, folder))
		}
		const inApp = !file.folder && /iPhone/.test(navigator.userAgent)
		const link = element('a', {
			className: 'name',
			textContent: name,
			title: inApp ? 'Open in the Nextcloud app' : 'Open in Files',
			target: inApp ? '' : '_blank', // a new tab would stay behind empty
			rel: 'noopener',
			href: inApp
				? urls.iphone + file.id
				: file.folder
					? urls.open + '?' + new URLSearchParams({ dir: file.path })
					// Files ignores ?fileid=, it only opens a file from its own route with openfile
					: urls.open + 'files/' + file.id + '?'
						+ new URLSearchParams({ dir: path || '/', openfile: 'true' }),
		})
		if (!file.folder) {
			addMenu(link, file)
		}
		line.append('/', link)
	}

	/* The menu on a file's name: a long press or a right-click */

	let menu = null

	function addMenu(link, file) {
		let timer = null
		let start = null
		let pressed = false // the click after a long press does not open the file
		const open = () => {
			pressed = false
			link.click()
		}
		link.addEventListener('contextmenu', (event) => {
			event.preventDefault()
			showMenu(file, open, event.clientX, event.clientY)
		})
		link.addEventListener('touchstart', (event) => {
			pressed = false
			start = event.touches[0]
			clearTimeout(timer)
			timer = setTimeout(() => {
				pressed = true
				showMenu(file, open, start.clientX, start.clientY)
			}, 500)
		}, { passive: true })
		link.addEventListener('touchmove', (event) => {
			const touch = event.touches[0]
			if (Math.hypot(touch.clientX - start.clientX, touch.clientY - start.clientY) > 10) {
				clearTimeout(timer)
			}
		}, { passive: true })
		link.addEventListener('touchcancel', () => clearTimeout(timer))
		link.addEventListener('touchend', (event) => {
			clearTimeout(timer)
			if (pressed) {
				event.preventDefault()
			}
		})
		// A long press not followed by a click must not swallow the next mouse click
		link.addEventListener('pointerdown', (event) => {
			if (event.pointerType !== 'touch') {
				pressed = false
			}
		})
		link.addEventListener('click', (event) => {
			if (pressed) {
				pressed = false
				event.preventDefault()
			}
		})
	}

	function showMenu(file, open, x, y) {
		closeMenu()
		menu = element('div', { className: 'menu' })
		menu.setAttribute('role', 'menu')
		const item = (text, action) => {
			const button = element('button', { type: 'button', textContent: text })
			button.setAttribute('role', 'menuitem')
			button.addEventListener('click', () => {
				closeMenu()
				action()
			})
			return button
		}
		menu.append(item('Open', open), item('Move…', () => pickFolder(file)))
		app.append(menu)
		menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth)) + 'px'
		menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight)) + 'px'
		menu.firstChild.focus()
	}

	function closeMenu() {
		if (menu) {
			menu.remove()
			menu = null
		}
	}

	// Keys while the menu is open: only its own
	function menuKey(event) {
		const items = [...menu.children]
		const at = items.indexOf(document.activeElement)
		if (event.key === 'Escape') {
			event.preventDefault()
			closeMenu()
		} else if (event.key === 'Tab') {
			closeMenu() // focus moves on, and the keep and sweep keys work again
		} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault()
			items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus()
		} else if (event.key !== 'Enter' && event.key !== ' ') {
			event.preventDefault()
		}
	}

	// Nextcloud's own folder picker, as Files uses for Move
	function pickFolder(file) {
		const dialogs = window.OC && window.OC.dialogs
		if (!dialogs || !dialogs.filepicker) {
			showError('Could not open the folder picker.')
			return
		}
		const parent = file.path.slice(0, file.path.lastIndexOf('/'))
		dialogs.filepicker('Move ' + file.path.slice(parent.length + 1),
			(folder) => typeof folder === 'string' && move(file, folder),
			false, 'httpd/unix-directory', true, dialogs.FILEPICKER_TYPE_MOVE ?? 2, parent || '/')
	}

	// Where a file goes in a folder: '/' or '' is the top folder
	function movedPath(file, folder) {
		return folder.replace(/\/+$/, '') + file.path.slice(file.path.lastIndexOf('/'))
	}

	// A move counts as a keep; undoing it brings the file back at its new path, without moving it
	async function move(file, folder) {
		const path = movedPath(file, folder)
		if (path === file.path) {
			return
		}
		try {
			const response = await fetch(davUrl(file), {
				method: 'MOVE',
				headers: {
					requesttoken: document.head.dataset.requesttoken,
					Destination: location.origin + davUrl({ path }),
					Overwrite: 'F',
				},
			})
			if (response.status === 412) {
				showError('There is already a file called ' + path.slice(path.lastIndexOf('/') + 1)
					+ ' in ' + (path.slice(0, path.lastIndexOf('/')) || '/') + '. Nothing was moved.')
				return
			}
			if (!response.ok) {
				throw new Error(response.status)
			}
		} catch (e) {
			showError('Could not move ' + file.path + '.')
			return
		}
		file.path = path
		showError('')
		if (current && current.file === file) {
			if (isExcluded(path)) {
				// Into an excluded folder it leaves the pile, with nothing to undo
				gather()
				setAside()
				next()
			} else {
				keep()
			}
		}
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
		card.querySelector('.size').textContent = file.path ? formatSize(file.size) : ''
		if (file.folder) {
			const count = filesIn(file).length
			const detail = card.querySelector('.detail')
			detail.textContent = file.path === '' ? '' : lock(file)
				|| 'Folder with ' + count + (count === 1 ? ' file' : ' files') + ' in all'
			if (file.path && !isExcluded(file.path)) {
				detail.append(useOnlyButton(file.path))
			}
			if (file.path && (excluded.includes(file.path) || !isExcluded(file.path))) {
				detail.append(excludeButton(file.path))
			}
		} else {
			card.querySelector('.detail').textContent = new Date(file.mtime * 1000)
				.toLocaleDateString(undefined, { dateStyle: 'medium' })
			card.querySelector('.detail').append(...workflows.filter((workflow) => workflow.fits(file))
				.map((workflow) => workflowLink(workflow, file, card.querySelector('.result'))))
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
			message.textContent = chosen
				? 'That’s all in ' + chosen + '! Reload to go again.'
				: 'That’s all! Reload to go again.'
		}
		message.hidden = Boolean(current)
		history.replaceState(history.state, '', current && !current.file.folder
			? addressOf(current.file.path)
			: location.pathname + location.search)
		enable(sweepButton, current && !lock(current.file))
		const atFolder = Boolean(current && current.file.folder)
		sweepButton.textContent = atFolder ? 'Sweep Folder' : 'Sweep'
		sweepButton.hidden = atFolder && current.file.path === ''
		keepButton.textContent = atFolder ? 'Back' : 'Keep'
		enable(keepButton, current)
		const last = decisions[decisions.length - 1]
		enable(undoButton, last)
		undoButton.textContent = !last ? 'Undo' : last.choice === 'swept' ? 'Undo Sweep' : 'Undo Keep'
	}

	/* The address ends in the path of the open file, so reloading comes back to it */

	function addressOf(path) {
		return '#' + path.split('/').map(encodeURIComponent).join('/')
	}

	// Lay the file in the address on top, even if it was kept before
	function followAddress() {
		let path = location.hash.slice(1)
		try {
			path = decodeURIComponent(path)
		} catch (e) {
			// typed by hand, with a bare percent sign
		}
		if (!path) {
			return
		}
		const file = [...known].find((one) => one.path === path && !isExcluded(path))
		showError(file ? '' : 'Could not find ' + path + ' among the files you can sweep.')
		if (file) {
			const atFolder = current && current.file.folder
			gather()
			if (atFolder) {
				files.pop()
			}
			layOnTop(file)
		}
	}

	// Taken from aside too, so a file opened by its path does not come up again once decided
	function layOnTop(file) {
		files = files.filter((other) => other !== file)
		aside = aside.filter((other) => other !== file)
		files.push(file)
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

	// Why an item cannot be swept, if so
	function lock(item) {
		if (item.path === '') {
			return 'Settings'
		}
		if (isExcluded(item.path)) {
			return 'Excluded'
		}
		if (excluded.some((one) => one.startsWith(item.path + '/'))) {
			return 'Has an excluded folder in it, so it cannot be swept whole'
		}
		return !item.folder || item.permissions.includes('D') ? '' : 'You are not allowed to delete this folder'
	}

	// Lay a folder on top. Back leads to the file underneath.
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
				permissions: folder.permissions,
			})
			showError('')
			next()
		} catch (e) {
			showError('Could not open ' + (path || 'your folders') + '.')
		}
	}

	function dismiss(choice) {
		leave(current.card, choice)
		next()
	}

	function leave(card, choice) {
		card.inert = true
		card.querySelectorAll('video, audio').forEach((media) => media.pause())
		card.classList.add(choice)
		// Not animationend: it never fires when animations are turned off
		setTimeout(() => card.remove(), 300)
	}

	function keep() {
		if (current) {
			if (!current.file.folder) {
				decisions.push({ file: current.file, choice: 'kept' })
			}
			dismiss('kept')
		}
	}

	function sweep() {
		if (!current || lock(current.file)) {
			return
		}
		const file = current.file
		if (file.folder && !urls.trash
			&& !confirm('Delete ' + file.path + ' and everything in it? This cannot be undone.')) {
			return
		}
		const count = file.folder ? filesIn(file).length : 0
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
			decisions.push({ file, choice: 'swept', deleted, pile, time: new Date(), count })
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
			showError('')
			gone.forEach((one) => known.delete(one))
			file.gone = gone
			return true
		} catch (e) {
			showError('Could not sweep ' + file.path + '. It is still in your files.')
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

	// Say what was swept. Resolves to whether to put it back.
	function askToPutBack({ file, time, count }) {
		const dialog = element('dialog')
		const title = element('h2', { id: 'keeporsweep-put-back', textContent: 'Put back this ' + (file.folder ? 'folder?' : 'file?') })
		dialog.setAttribute('aria-labelledby', title.id)
		const facts = element('dl')
		const fact = (name, value) => facts.append(
			element('dt', { textContent: name }), element('dd', { textContent: value }))
		const names = file.path.split('/')
		fact('Name', names.pop())
		fact('Folder', names.join('/') || '/')
		fact('Size', formatSize(file.size))
		if (file.folder) {
			fact('Files in it', count.toLocaleString())
		} else {
			fact('Modified', new Date(file.mtime * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' }))
		}
		fact('Swept', time.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))

		const cancel = element('button', { type: 'button', textContent: 'Cancel' })
		const putBack = element('button', { type: 'button', className: 'put-back', textContent: 'Put Back', autofocus: true })
		const buttons = element('div', { className: 'buttons' })
		buttons.append(cancel, putBack)
		dialog.append(title, facts, buttons)
		cancel.addEventListener('click', () => dialog.close())
		putBack.addEventListener('click', () => dialog.close('yes'))
		dialog.addEventListener('keydown', (event) => {
			if (event.key === 'Escape') { // the browser's own handling does not get through in Nextcloud
				event.preventDefault()
				dialog.close()
			}
		})
		app.append(dialog)
		dialog.showModal()
		return new Promise((resolve) => {
			dialog.addEventListener('close', () => {
				dialog.remove()
				resolve(dialog.returnValue === 'yes')
			})
		})
	}

	async function undo() {
		if (undoing || !decisions.length) {
			return
		}
		undoing = true
		const last = decisions[decisions.length - 1]
		if (last.choice === 'swept' && !await askToPutBack(last)) {
			undoing = false
			return
		}
		const decision = decisions.pop()
		const { file, choice, deleted, pile } = decision
		try {
			// Nothing to restore if the sweep itself had failed
			if (await deleted) {
				await restore(file)
			}
			showError('')
			gather()
			files = pile || files
			setAside()
			layOnTop(file)
			next()
			current.card.classList.add('back-' + choice)
		} catch (e) {
			showError('Could not bring back ' + file.path + '. Look for it in Deleted files.')
			decisions.push(decision)
		}
		undoing = false
	}

	function onKey(event) {
		if (menu) {
			menuKey(event)
			return
		}
		const target = event.target
		if (target.closest('input') || app.querySelector('dialog')) {
			return
		}
		if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key === 'z'
			&& (target === document.body || app.contains(target))) {
			event.preventDefault()
			actions.undo()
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
			actions.keep()
		} else if (event.key === 'ArrowLeft' || event.key === 'Delete') {
			event.preventDefault()
			actions.sweep()
		} else if (event.key === 'ArrowDown' && actions.skip) {
			event.preventDefault()
			actions.skip()
		}
	}

	function shuffle(list) {
		for (let i = list.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[list[i], list[j]] = [list[j], list[i]]
		}
		return list
	}

	/* Tabs: links from bookmark exports, one at a time. Kept apart from the files, and from the address. */

	let tabExports = [] // as GET /tabs/links gave them
	let tabPile = [] // undecided links in ticked folders, next one last
	let tabTotal = 0 // links in ticked folders
	let tabCurrent = null // { link, card }
	let tabSettings = null // the settings card, while it is open
	let tabDecisions = [] // { link, state }, latest last
	let tabSaves = Promise.resolve() // settles when every save so far is done
	let tabSkipped = new Set() // URLs skipped in this visit, never saved
	let tabSkippedCount = 0 // undecided links in ticked folders among them

	function isWebLink(url) {
		try {
			return ['http:', 'https:'].includes(new URL(url).protocol)
		} catch (e) {
			return false
		}
	}

	function siteName(url) {
		return new URL(url).hostname.replace(/^www\./, '')
	}

	function countText(undecided, total) {
		return undecided.toLocaleString() + ' of ' + total.toLocaleString() + ' undecided'
	}

	// The links that can come up: in ticked folders, and only web addresses
	function tabLinks(links) {
		return links.filter((link) => link.chosen && isWebLink(link.url))
	}

	function tabCard(link, undecided, total) {
		const card = element('article', { className: 'card tab' })
		const body = element('div', { className: 'tab-body' })
		const address = element('a', { className: 'link', target: '_blank', rel: 'noopener noreferrer', textContent: link.url })
		// Exactly as stored, a raw & included
		address.setAttribute('href', link.url)
		body.append(element('h2', { className: 'title', textContent: link.title || siteName(link.url) }), address)
		card.append(body,
			element('p', { className: 'count', textContent: countText(undecided, total) }),
			// Room for what can be done with a kept link, as Identify Plant on a picture
			element('div', { className: 'tab-actions' }))
		return card
	}

	function tabsSettingsCard(exports) {
		const card = element('article', { className: 'card' })
		const view = element('div', { className: 'view' })
		const list = element('ul')
		// One box per folder path: the server ticks a path for every export that has it
		const boxes = new Map() // path key → { box, path, name }
		for (const one of exports) {
			list.append(element('li', { className: 'heading', textContent: one.name }))
			for (const folder of one.folders) {
				const key = JSON.stringify(folder.path)
				const first = boxes.get(key)
				let label
				if (first) {
					label = element('span', { className: 'of', textContent: 'Ticked with ' + first.name })
				} else {
					const box = element('input', { type: 'checkbox', checked: folder.chosen })
					box.dataset.path = key
					boxes.set(key, { box, path: folder.path, name: one.name })
					box.addEventListener('change', () => saveTabFolders([...boxes.values()], box))
					label = element('label')
					label.append(box, ' These are tabs')
				}
				const item = element('li')
				item.append(
					element('span', { textContent: folder.path.join(' / ') || 'Outside any folder' }),
					element('span', { className: 'of', textContent: folder.count.toLocaleString() + (folder.count === 1 ? ' link' : ' links') }),
					label)
				list.append(item)
			}
		}
		if (!exports.length) {
			list.append(element('li', { textContent: noTabsNote() }))
		}
		view.append(list)
		card.append(view)
		return card
	}

	function noTabsNote() {
		return 'Put a bookmark export in /keeporsweep/tabs to start.'
	}

	async function saveTabFolders(boxes, changed) {
		const folders = boxes.filter(({ box }) => box.checked).map(({ path }) => path)
		try {
			await saveInTurn(urls.tabsFolders, { folders })
		} catch (e) {
			changed.checked = !changed.checked
			showError('Could not save which folders hold tabs.')
			return
		}
		try {
			await loadTabs()
			showError('')
		} catch (e) {
			showError('Your tabs could not be loaded. Reload to try again.')
			return
		}
		if (tabSettings) { // show what is saved now, not what was clicked
			const fresh = tabsSettingsCard(tabExports)
			tabSettings.replaceWith(fresh)
			tabSettings = fresh
			const again = [...fresh.querySelectorAll('input')].find((box) => box.dataset.path === changed.dataset.path)
			if (again) {
				again.focus()
			}
		}
	}

	function toggleTabSettings() {
		if (tabSettings) {
			tabSettings.remove()
			tabSettings = null
		} else {
			tabSettings = tabsSettingsCard(tabExports)
			stack.append(tabSettings)
		}
		tabButtons()
	}

	async function loadTabs() {
		await tabSaves // so the list has every decision made so far
		const response = await fetch(urls.tabsLinks, {
			headers: { requesttoken: document.head.dataset.requesttoken },
		})
		if (!response.ok) {
			throw new Error(response.status)
		}
		const result = await response.json()
		tabExports = result.exports
		const links = tabLinks(result.links)
		tabTotal = links.length
		const undecided = links.filter((link) => link.state === 'undecided')
		tabPile = shuffle(undecided.filter((link) => !tabSkipped.has(link.url)))
		tabSkippedCount = undecided.length - tabPile.length
		if (tabCurrent) {
			tabCurrent.card.remove()
			tabCurrent = null
		}
		nextTab()
	}

	function nextTab() {
		const link = tabPile.pop()
		tabCurrent = link ? { link, card: tabCard(link, tabPile.length + 1 + tabSkippedCount, tabTotal) } : null
		if (tabCurrent) {
			stack.prepend(tabCurrent.card) // under the settings card, if it is open
		}
		message.textContent = !tabExports.length
			? noTabsNote()
			: !tabExports.some((one) => one.folders.some((folder) => folder.chosen))
				? 'Choose the folders that hold your tabs under Settings.'
				: tabSkippedCount
					? 'That’s all for now. ' + tabSkippedCount.toLocaleString() + ' skipped: reload to see them again.'
					: 'That’s all!'
		tabButtons()
	}

	function tabButtons() {
		if (tabCurrent) {
			tabCurrent.card.inert = Boolean(tabSettings)
		}
		message.hidden = Boolean(tabCurrent || tabSettings)
		sweepButton.hidden = Boolean(tabSettings)
		skipButton.hidden = Boolean(tabSettings)
		keepButton.textContent = tabSettings ? 'Back' : 'Keep'
		enable(sweepButton, tabCurrent && !tabSettings)
		enable(skipButton, tabCurrent && !tabSettings)
		enable(keepButton, tabCurrent || tabSettings)
		const last = tabDecisions[tabDecisions.length - 1]
		enable(undoButton, last)
		undoButton.textContent = !last ? 'Undo'
			: last.state === 'swept' ? 'Undo Sweep' : last.state === 'skipped' ? 'Undo Skip' : 'Undo Keep'
	}

	// Lay the link on top of the pile and show it
	function putTabBack(link, choice) {
		link.state = 'undecided'
		if (tabCurrent) {
			tabCurrent.card.remove()
			tabPile.push(tabCurrent.link)
		}
		tabPile = tabPile.filter((other) => other.url !== link.url)
		tabPile.push(link)
		nextTab()
		if (choice) {
			tabCurrent.card.classList.add('back-' + choice)
		}
	}

	function decideTab(state) {
		if (tabSettings) {
			if (state === 'kept') { // Keep is Back here
				toggleTabSettings()
			}
			return
		}
		if (!tabCurrent) {
			return
		}
		const { link, card } = tabCurrent
		const decision = { link, state }
		tabDecisions.push(decision)
		link.state = state
		leave(card, state)
		nextTab()
		saveTabState(link.url, state).catch(() => {
			showError('Could not save your choice for ' + link.url + '. It is undecided again.')
			// Undone in the meantime: already back
			if (tabDecisions.includes(decision)) {
				tabDecisions = tabDecisions.filter((other) => other !== decision)
				putTabBack(link)
			}
		})
	}

	// Out of the pile until a reload; nothing is saved
	function skipTab() {
		if (tabSettings || !tabCurrent) {
			return
		}
		const { link, card } = tabCurrent
		tabDecisions.push({ link, state: 'skipped' })
		tabSkipped.add(link.url)
		tabSkippedCount++
		leave(card, 'skipped')
		nextTab()
	}

	function undoTab() {
		const decision = tabDecisions.pop()
		if (!decision) {
			return
		}
		const { link, state } = decision
		if (state === 'skipped') {
			tabSkipped.delete(link.url)
			tabSkippedCount--
			putTabBack(link, state)
			return
		}
		putTabBack(link, state)
		saveTabState(link.url, 'undecided').catch(() => {
			showError('Could not bring back ' + link.url + '. It is still ' + state + '.')
			// Decided again in the meantime: that decision stands
			if (link.state === 'undecided') {
				link.state = state
				tabPile = tabPile.filter((other) => other !== link)
				tabDecisions.push(decision)
				if (tabCurrent && tabCurrent.link === link) {
					tabCurrent.card.remove()
					nextTab()
				} else {
					tabButtons()
				}
			}
		})
	}

	function saveTabState(url, state) {
		return saveInTurn(urls.tabsState, { url, state })
	}

	// One after another, in the order made; a failed one does not hold up the rest
	function saveInTurn(url, body) {
		const saved = tabSaves.then(async () => {
			const response = await send('PUT', url, body)
			if (!response.ok) {
				throw new Error(response.status)
			}
		})
		tabSaves = saved.catch(() => {})
		return saved
	}

	async function start() {
		app = document.getElementById('keeporsweep')
		urls = app.dataset
		template = document.getElementById('keeporsweep-card')
		stack = app.querySelector('.stack')
		message = app.querySelector('.message')
		error = app.querySelector('.error')
		sweepButton = app.querySelector('.sweep')
		skipButton = app.querySelector('.skip')
		keepButton = app.querySelector('.keep')
		undoButton = app.querySelector('.undo')
		const settingsButton = app.querySelector('.settings')

		sweepButton.addEventListener('click', () => actions.sweep())
		skipButton.addEventListener('click', () => actions.skip())
		keepButton.addEventListener('click', () => actions.keep())
		undoButton.addEventListener('click', () => actions.undo())
		const dismissButton = error.querySelector('.dismiss')
		dismissButton.addEventListener('click', () => {
			showError('')
			dismissButton.blur() // back to the page, so the arrow keys work again
		})
		settingsButton.addEventListener('click', () => actions.settings())
		document.addEventListener('keydown', onKey)
		document.addEventListener('pointerdown', (event) => {
			if (menu && !menu.contains(event.target)) {
				closeMenu()
			}
		}, true)

		if (urls.mode === 'tabs') {
			actions = {
				keep: () => decideTab('kept'), sweep: () => decideTab('swept'), skip: skipTab, undo: undoTab, settings: toggleTabSettings,
			}
			try {
				await loadTabs()
			} catch (e) {
				message.textContent = 'Your tabs could not be loaded. Reload to try again.'
				return
			}
			settingsButton.disabled = false
			return
		}

		try {
			const response = await fetch(urls.files, {
				headers: { requesttoken: document.head.dataset.requesttoken },
			})
			if (!response.ok) {
				throw new Error(response.status)
			}
			const result = await response.json()
			icons = result.icons
			excluded = result.excluded
			chosen = result.folder
			subfolders = result.subfolders
			hasPlantKey = result.hasPlantKey
			settingsButton.disabled = false
			files = shuffle(result.files)
			known = new Set(files)
			setAside()
			followAddress()
			window.addEventListener('hashchange', () => {
				followAddress()
				if (!current) {
					next()
				}
			})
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
