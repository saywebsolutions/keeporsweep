# Keep or Sweep

Declutter your Nextcloud one random file at a time: look at it, then keep it or sweep it.

A fork of [keeporsweep/keeporsweep](https://github.com/keeporsweep/keeporsweep) that shows files in place, so you can check what a file is before you decide.

| File | Shown as |
| --- | --- |
| Images | The picture; GIF and WebP move |
| Video, audio | A player, for formats the browser can play |
| PDF | Nextcloud's PDF viewer |
| Text, Markdown, CSV, code, HTML source | The first 64 KB, as plain text |
| Word documents (.docx) | The first 64 KB of their text, as plain text |
| OpenDocument spreadsheets (.ods) | The first 64 KB of their text, as plain text: one line per row, a tab between cells |
| Anything else | Nextcloud's preview if it has one, otherwise an icon |

The file name opens the file in Files, or on an iPhone in the Nextcloud app. In Brave on iPhone, a "Cannot Open Page" alert shows after the file has opened in the Nextcloud app; it comes from Brave and can be dismissed. A long press or right-click on it brings up a menu: **Open**, or **Move…** to another folder with Nextcloud's folder picker; a move keeps the file and brings up the next one, as Keep does, so Undo brings it back on the card with its new path; nothing is overwritten if that folder already has a file with its name. A folder in its path brings up that folder, with what is in it and its total size: sweep it whole, exclude it, go to a file in it, or go back. The address always ends in the path of the open file, so you can reload, bookmark it, or type another path after the `#`. Under **Settings** you choose folders to leave alone: their files never come up and cannot be swept, not even as part of a folder above them. You can also pick one folder, or the top folder `/`, with **Use only this folder** on it, so that only its files come up; tick **Include subfolders** to add the files in the folders below it, or **Clear** to go back to your whole Nextcloud. Excluded folders stay excluded inside it, and a path in the address still opens a file outside it. Only files you are allowed to delete are shown. Swept files go to Nextcloud's deleted files, if that app is on, and Undo brings them back from there, after showing what was swept.

**Identify Plant**, on JPEG and PNG pictures, sends the original file to [Pl@ntNet](https://plantnet.org) and shows the three most likely species. It needs your own [API key](https://my.plantnet.org), saved under **Settings**. Workflows like this one are listed in `workflows` in `js/script.js`: a name, the files it fits, and what to run.

**Tabs** works through your tab links the way the app works through files. The **Tabs** button next to **Settings** goes to Tabs, and in Tabs a **Files** button there goes back (Tabs has no Settings); Tabs has its own address, `/apps/keeporsweep/tabs`, so a reload stays there. Save a bookmark export in `/keeporsweep/tabs`, and every `http` or `https` link in it is a tab, whatever folder it is in, or none; there is nothing to set up. Every `.html` file directly in that folder is read, and never changed; a link in two exports is one link. One random undecided link comes up at a time: its title, or the site name if it has none, the whole link, which opens the page in a new tab, and how many are left, for example "1,204 of 1,616 undecided". When it comes, a preview of the page joins the card: its image, its description, and its title for a link without one. The app reads the page itself, through your Nextcloud: the page's `og:title` or `<title>`, its `og:description` or meta description, and its `og:image`, which your Nextcloud passes on so the browser never loads it from the other site. Only links in `tabs.json` are read, at most once a day each (answers are kept in Nextcloud's cache for a day), and only from public `http` or `https` addresses; `tabs.json` is not changed, and a link whose page cannot be read looks as before. Keep and Sweep only mark the link kept or swept, Undo sets it back to undecided, and the same keys work as for files. **Skip**, between them, or the Down arrow, brings up the next link and leaves the skipped one undecided: nothing is saved, the count stays, and it does not come up again until you reload the page. Undo steps back over a skip too. Every link is remembered in `/keeporsweep/tabs/tabs.json` as undecided, kept or swept, and stays there when its export is gone, but comes up only while an export holds it. With no export, or nothing left undecided, a short note says so, with how many were skipped if any.

Routes for Tabs: `GET /tabs` (the page), `GET /tabs/links`, `PUT /tabs/state`, `GET /tabs/preview?url=…` (title, description and whether there is an image, for a link in `tabs.json`), `GET /tabs/preview/image?url=…` (that image: JPEG, PNG, WebP or GIF only).

**Keys:** → Space Enter to keep, ← Delete to sweep, ↓ to skip in Tabs, Ctrl+Z to undo. While a player has focus, keys control the player.

## Install

Nextcloud 33 to 35. Put this folder in `apps/` or `custom_apps/` as `keeporsweep`, then run `occ app:enable keeporsweep`.

## Develop

There is no build step.

```
docker compose up -d
docker compose exec -u www-data nextcloud php occ app:enable keeporsweep
```

Open http://localhost:8091 and sign in as admin / admin.

Tests: `node --test tests/*.test.js`, and `php tests/bookmark-reader.php`, `php tests/tabs-store.php`, `php tests/page-reader.php` and `php tests/link-previews.php` for Tabs.

## License

AGPL. Original app by Martin Stadler, Jan C. Borchardt and Camila Ayres.
