# When an app's script misbehaves on the server

- [The server ended itself because of a script](#a-script-that-keeps-the-server-from-running-script_watchdog_s): `SCRIPT_WATCHDOG_S`
- [Starting the server without app scripts](#starting-without-app-scripts-disable_server_scripts): `DISABLE_SERVER_SCRIPTS`

## A script that keeps the server from running (`SCRIPT_WATCHDOG_S`)

App scripts run on the server's main thread, and the server waits for each. When it has not run at all for `SCRIPT_WATCHDOG_S` seconds (30 unless set, 5 to 600), a watchdog looks which script it is in, five times, a second apart. When each look finds the server in one and the same call into a script, it writes that script down, says so in the log and ends the server, about five seconds after the limit. From its next start on the server runs every script but that one. `SCRIPT_WATCHDOG_S=0` turns all of this off.

- **Something has to start the server again.** It ends with exit code 1; one that does not answer at all is killed. With Docker, `--restart unless-stopped` or `--restart on-failure`; with systemd, `Restart=on-failure`; Fly does it unless `fly.toml` sets another `[[restart]]` policy. Give the container `--init` as well ([DOCKER.md](../../DOCKER.md)).
- **What was not saved yet is kept.** As the server ends, it goes into `unsaved-changes.json` in the world's folder, and the next start saves it before the world loads (`[unsaved] saved now, …` in the log). So the world's folder has to outlive the restart, with `DB_URI` too. A server that has to be killed cannot do that: then what changed since the last save (`SAVE_INTERVAL`) is lost.
  - The file is for the database as the server left it. When you put a backup of the database in its place, remove the file too, if there is one.
  - When the file does not fit the database, or the database refuses one of the changes, the log says so and the file stays as `unsaved-changes.json.not-applied-…`, which the server does not read again.
- **What counts is the script's text.** Every app with that script is covered, linked copies or not. The log names them (`[scripts] not run on the server: …`) at each start. Browsers still run it.
- **When scripts call each other,** the log line about the end names the others too (`with it: …`). If the stopped one looks harmless, look at those: its caller may be the one to mend.
- **To get the app back,** give it a mended script: that is another script, and it runs at once. To have the same one run again, remove its entry from `script-stops.json` in the world's folder and restart.
- **When the looks do not agree,** the server gets four times the limit: a long piece of work may end by itself. Then it is ended all the same, with the script that every look found, or with none to name. (Many short calls in a row are such work. What a script does after an `await` is not told apart like that: one piece after the other without a pause counts as one call.) After three ends without a name within a day, a start runs no app script at all, as with `DISABLE_SERVER_SCRIPTS=true`, and says so in the log. Disable the app that was added or changed last, then stop the server normally: the next start runs the scripts again. That is a trial: for a day after the stop, one more end without a name is enough, and the start after it is without scripts again. (It does not matter how long the server ran between such ends. Any other normal stop starts the count anew. What the watchdog remembers of them is in `script-watchdog.json` in the world's folder; removing that file before a start does the same as a normal stop, without the trial.)
- **A platform that is quicker.** If a health check restarts the server before the limit and about ten seconds more have passed, no script is named. Give the check more time, or set a lower limit.
- **`Waiting for the debugger to disconnect...`** in the log is part of such an end. The watchdog asks Node's own debugger inside the process and opens no port. A server started with `--inspect` is not watched.

## Starting without app scripts (`DISABLE_SERVER_SCRIPTS`)

For a world with an app whose script fails or misbehaves on the server. With `DISABLE_SERVER_SCRIPTS=true` the server starts and runs as usual, but runs no app's script, so the app can be disabled, mended or deleted. Unset, empty or `false`: scripts run. Any other value stops the start-up.

- **What still works.** Joining, building, uploads, chat, the chat commands and saving. The apps are there with their models. (Not one whose model or script file cannot be loaded, as at any start.)
- **What does not.** Everything the apps' scripts do on the server: shared state, script storage (`world.set`), checks of a player's rank, token or NFT made there. Visitors can come in and see apps that do half of what they should.
- **What it changes in the world's data: nothing.** Apps keep their scripts and settings, and script storage is left as it is. The start-up clean-up (`CLEAN`) runs as at any start.
- **It is the server's setting.** An app's script runs in every browser too, and still does. To turn scripts off in your own browser, open the world with `?safemode` at the end of its address (`https://your.world/?safemode`, with or without a value). That is for that page only: other visitors' browsers and the server do not change.

### Steps

1. Make a [backup](backups.md).
2. Set `DISABLE_SERVER_SCRIPTS=true` and restart. The start-up log says `[scripts] DISABLE_SERVER_SCRIPTS is on`.
3. Open the world with `?safemode`. You need a builder's or an admin's rank: one your user has already, or `/admin <code>` in the chat (see [commands](../commands.md), also for a world without an admin code).
4. Find the app in the world or in the list of apps, and do one of these:
   - **Disable it**, the choice to start with: it can be undone. It holds for every copy of the app that is linked to it (the list of apps shows them as one row, and how many there are with its rocket button on), on the server and in browsers, until it is enabled again.
   - **Mend its script** in the script editor, and save it there. This too holds for every linked copy. The change is not tried on the server until step 6. For an app that was already disabled when the page loaded, the editor does not have the source: enable the app first, while the server is still in this mode, and save only once the source is there.
   - **Delete it.** This removes one copy: delete each, or the ones that are left run the script again. Treat it as final. With `CLEAN=true` the next start can also remove files that nothing in the world names any more, and whether one can be brought back depends on the settings: see [clean-up](clean-up.md). The same goes for the old file of a script you changed.
   - The scene has no button to disable or delete it: mend its script, or replace the scene by dropping another scene's `.hyp` file into the world.
5. Check that the change reached the server: reload the page, still with `?safemode`, and see that it is there. A new script or scene is sent only once its files are uploaded, and a reload or a stop before that loses it: give it time, and if it is not there after the reload, make the change again.
6. Stop the server with its normal stop signal (`SIGTERM`), which saves the world, and look for `[network] final save complete` in the log. Unset `DISABLE_SERVER_SCRIPTS` and start it. The other apps' scripts run again; a disabled app stays disabled.
