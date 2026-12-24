# Starting without app scripts (`DISABLE_SERVER_SCRIPTS`)

For a world with an app whose script fails or misbehaves on the server. With `DISABLE_SERVER_SCRIPTS=true` the server starts and runs as usual, but runs no app's script, so the app can be disabled, mended or deleted. Any value but `true` and `false` stops the start-up; unset or empty is `false`.

- **What still works.** Joining, building, uploads, chat, the chat commands and saving. The apps are there with their models.
- **What does not.** Everything the apps' scripts do on the server: shared state, script storage (`world.set`), checks of a player's rank, token or NFT made there. Visitors can come in and see apps that do half of what they should.
- **What it changes in the world's data: nothing.** Apps keep their scripts and settings, and script storage is left as it is.
- **It is the server's setting.** An app's script runs in every browser too, and still does. To turn scripts off in your own browser, open the world with `?safemode` at the end of its address (`https://your.world/?safemode`, with or without a value). That is for that page only: other visitors' browsers and the server do not change.

## Steps

1. Make a [backup](backups.md).
2. Set `DISABLE_SERVER_SCRIPTS=true` and restart. The start-up log says `[scripts] DISABLE_SERVER_SCRIPTS is on`.
3. Open the world with `?safemode`. You need a builder's or an admin's rank: one your user has already, or `/admin <code>` in the chat (see [commands](../commands.md), also for a world without an admin code).
4. Find the app in the world or in the list of apps, and do one of these:
   - **Disable it**, the choice to start with: it can be undone. It holds for every copy of the app that is linked to it (the same blueprint), on the server and in browsers, until it is enabled again.
   - **Mend its script** in the script editor. The change is not tried on the server until step 6.
   - **Delete it.** Treat this as final. With `CLEAN=true` the next start also removes what no app uses any more, and whether a removed file can be brought back depends on the settings: see [clean-up](clean-up.md). The same goes for the old file of a script you changed.
   - The scene has no button to disable or delete it: mend its script, or replace the scene by dropping another scene's `.hyp` file into the world.
5. Let the world save: wait longer than `SAVE_INTERVAL` seconds, or stop the server with its normal stop signal, which saves too (`[network] final save complete` in the log). With `SAVE_INTERVAL=0` only the stop saves.
6. Unset `DISABLE_SERVER_SCRIPTS` and restart. The other apps' scripts run again; a disabled app stays disabled.
