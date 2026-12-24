# Starting without app scripts (`DISABLE_SERVER_SCRIPTS`)

For a world with an app whose script fails or misbehaves on the server. With `DISABLE_SERVER_SCRIPTS=true` the server starts and runs as usual, but runs no app's script, so the app can be disabled, mended or deleted. Unset, empty or `false`: scripts run. Any other value stops the start-up.

- **What still works.** Joining, building, uploads, chat, the chat commands and saving. The apps are there with their models. (Not one whose model or script file cannot be loaded, as at any start.)
- **What does not.** Everything the apps' scripts do on the server: shared state, script storage (`world.set`), checks of a player's rank, token or NFT made there. Visitors can come in and see apps that do half of what they should.
- **What it changes in the world's data: nothing.** Apps keep their scripts and settings, and script storage is left as it is. The start-up clean-up (`CLEAN`) runs as at any start.
- **It is the server's setting.** An app's script runs in every browser too, and still does. To turn scripts off in your own browser, open the world with `?safemode` at the end of its address (`https://your.world/?safemode`, with or without a value). That is for that page only: other visitors' browsers and the server do not change.

## Steps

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
