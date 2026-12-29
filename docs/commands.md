# Commands

There are a few commands that can be used by entering them in the chat.

### `/admin <code>`

If your world has an admin code set, the only way to become an admin is to use this command with your code (see your .env file). Entering the code again gives admin up. An admin's rank is stored with their user, so the code is needed once per browser, not on every visit.

A wrong code is answered with "Wrong admin code." After three wrong codes, further attempts from the same user or network address have to wait (10 seconds, growing to a minute), and a connection that keeps trying is closed. This only slows guessing down: what protects a world is the code itself. Use 16 or more random characters, without spaces (the command is split on spaces) and no more than 493 (what a chat line leaves after `/admin `).

If your .env doesn't have an ADMIN_CODE set:

- outside production (`NODE_ENV` is not `production`), or with `ADMIN_OPEN=true`, all players are treated as an admin;
- in production without `ADMIN_OPEN=true`, nobody becomes admin with a code and the server says so in its log at start-up. Users whose rank is already stored keep it.

### Kick and mute (players pane)

A player who outranks another (an admin over builders and visitors, a builder over visitors) can mute or kick them
from the players pane. In a world where everyone is an admin (no admin code), nobody outranks anybody, so nobody can.

- **Mute.** The voice server ends that player's voice and screen share and takes nothing more from them, and every client
  stops playing and showing them. The player is told, and their microphone button in the voice room is red. The mute
  holds across their reconnects until it is lifted or the server restarts. Once it is lifted, the player turns the
  microphone on again (and starts a share anew). If the voice server cannot be reached the clients follow the mute all
  the same, and the server asks it again later.
- **Kick.** The player is disconnected, leaves the voice room, and their user is kept out for `KICK_MINUTES` (10 by
  default; `0`: only disconnected). This is a delay, not a ban: a player who clears their browser's storage comes
  back as a new user. With `KICK_BY_ADDRESS=true`, after an admin's kick new users from that player's network address
  wait too. So does everyone else who is new behind that address, and behind a proxy that does not pass client
  addresses that is every new user. Returning users are not affected. At most 4,096 kicked users and 4,096 addresses
  are held: a kick past that lets the oldest back in before its minutes are over. A restart forgets who was kicked,
  and there is no other way to lift a kick. The server itself takes the player out of the voice room, as it does with
  everyone who leaves the world. If the voice server cannot be reached the kick is made all the same, and the server
  asks it again later.

### `/spawn set`

Sets the spawn point for all future players entering the world, to the current position and direction you are facing. Requires builder rank.

### `/spawn clear`

Resets the spawn point back to origin. Requires builder rank.

### `/name <name>`

Sets your player name.

### `/chat clear`

Clears all chat messages. Requires builder rank. 