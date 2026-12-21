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

The file name opens the file in Files, or on an iPhone in the Nextcloud app. A long press or right-click on it brings up a menu: **Open**, or **Move…** to another folder with Nextcloud's folder picker; a move keeps the file and brings up the next one, as Keep does, so Undo brings it back on the card with its new path; nothing is overwritten if that folder already has a file with its name. A folder in its path brings up that folder, with what is in it and its total size: sweep it whole, exclude it, go to a file in it, or go back. The address always ends in the path of the open file, so you can reload, bookmark it, or type another path after the `#`. Under **Settings** you choose folders to leave alone: their files never come up and cannot be swept, not even as part of a folder above them. You can also pick one folder, or the top folder `/`, with **Use only this folder** on it, so that only its files come up; tick **Include subfolders** to add the files in the folders below it, or **Clear** to go back to your whole Nextcloud. Excluded folders stay excluded inside it, and a path in the address still opens a file outside it. Only files you are allowed to delete are shown. Swept files go to Nextcloud's deleted files, if that app is on, and Undo brings them back from there, after showing what was swept.

**Identify Plant**, on JPEG and PNG pictures, sends the original file to [Pl@ntNet](https://plantnet.org) and shows the three most likely species. It needs your own [API key](https://my.plantnet.org), saved under **Settings**. Workflows like this one are listed in `workflows` in `js/script.js`: a name, the files it fits, and what to run.

**Tabs** (server side only for now) reads bookmark exports, the `.html` files directly in `/keeporsweep/tabs`, and never changes them. You choose which folders in them hold tabs, by their path, so a later export with the same folder counts too. Every link directly in a chosen folder is remembered in `/keeporsweep/tabs/tabs.json` as undecided, kept or swept, and stays there when its export is gone. Only `http` and `https` links count. Routes: `GET /tabs`, `PUT /tabs/folders`, `PUT /tabs/state`.

**Keys:** → Space Enter to keep, ← Delete to sweep, Ctrl+Z to undo. While a player has focus, keys control the player.

## Install

Nextcloud 33 to 35. Put this folder in `apps/` or `custom_apps/` as `keeporsweep`, then run `occ app:enable keeporsweep`.

## Develop

There is no build step.

```
docker compose up -d
docker compose exec -u www-data nextcloud php occ app:enable keeporsweep
```

Open http://localhost:8091 and sign in as admin / admin.

Tests: `node --test tests/`, and `php tests/bookmark-reader.php` and `php tests/tabs-store.php` for Tabs.

## License

AGPL. Original app by Martin Stadler, Jan C. Borchardt and Camila Ayres.
