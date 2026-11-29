#!/bin/sh
# The image's entry point (the Dockerfile copies it to /usr/local/bin/coo-entrypoint.sh). Its arguments are the
# command to run: the image's CMD (`node build/index.js`) or whatever the container was given. POSIX sh; in the image
# it runs under BusyBox ash.
#
# A container of the image starts as root (the Dockerfile has no USER). This script gives the world folder to the
# service user, 1001:1001 (`nodeuser` in the image), and then replaces itself with the command, run as that user
# through su-exec. So the server process has no root rights, and the only part of /app it can write is the world
# folder. This script itself starts as root and gives root up at its `exec`; a `docker exec` and the image's health
# check still run as root. Started as root, it runs the command as 1001:1001 on every path that runs it at all:
# with no WORLD too. (A root shell in the image is `--entrypoint sh`, which does not come through here.)
#
#   the settings            WORLD and DB_URI are read as the server will read them, by
#                            /app/scripts/coo-world-folder.mjs (which says how): from the environment, and then from
#                            the .env files dotenv-flow finds (a mounted /app/.env), as the user the command will run
#                            as and with the command's own arguments. The image itself holds no .env file.
#   WORLD empty or unset     there and in the .env files alike: nothing is looked at or given, and the command is
#                            run at once (as 1001:1001 when this was started as root): the server says
#                            `[envs] WORLD not set` itself and exits 1. No default is made up.
#   the world folder         decided by /app/scripts/coo-world-folder.mjs (scripts/lib/worldFolder.mjs says how):
#                            WORLD joined to /app/ as the server joins it, then RESOLVED (links followed, as `mkdir`
#                            and `find` would follow them). The resolved folder is what is created, given away and
#                            chmodded: a world that is a link to a data folder is taken as that data folder.
#   a refused folder         `/`; /app; at or under /app/build, /app/node_modules, /app/src, /app/scripts; a folder
#                            that holds one of those; at or under a system tree (/usr, /etc, /bin, /lib, /var, /home,
#                            …); /tmp itself; something that is not a folder. Decided on the joined and on the
#                            resolved path, so a link in the path cannot lead into those. The decision says why, and
#                            the script exits 1, whoever started the container.
#   started as root          the folder is created if it is missing (as the server would create it), and decided
#                            again: it must be the same folder. Then, on EVERY start:
#                            - every entry at or under it that is not 1001:1001's is given to 1001:1001;
#                            - every file there that its owner cannot read and write gets u+rw, every folder that its
#                              owner cannot read, write and search gets u+rwx (a chown keeps the mode, and root used
#                              those files whatever their mode: a root-owned db.sqlite of mode 0400 worked before, and
#                              owned by 1001 with that mode it would open read-only, and nothing would be saved);
#                            - one line each says how many entries that were (0 included);
#                            - as 1001:1001 itself, the folder has to be writable and searchable, and db.sqlite, if it
#                              is there, readable and writable, in a folder that is writable and searchable (not
#                              tried when DB_URI names a PostgreSQL database: the server does not open it then; the
#                              walk above has still given that file to 1001 like any other entry).
#                            If any of that fails the script exits 1, naming the folder or the file: the command is
#                            never run as root, nor started where it could not save. Then `exec su-exec 1001:1001` it.
#   started as another user  (`docker run --user`, a platform that sets a uid) nothing can be given away or repaired.
#                            The same checks of db.sqlite are made as that user, if the file is there: a database
#                            it cannot read and write, or whose folder it cannot write, would open read-only, and
#                            the script exits 1 instead. Otherwise the command is run as that user, and the server's
#                            own start-up reports a world folder it cannot write
#                            (`[server] start-up failed; exiting with code 1: … EACCES …`).
#
# Why on every start, and not only when the top folder is someone else's: a file root wrote later under a folder that
# is already 1001's (a root shell in the container, a restore) would otherwise stay root's. A root-owned db.sqlite
# opens read-only: the server starts, /health answers, and no save is written.
#
# Names, links and mounts:
# - Every expansion that is a word of a command is quoted, so a WORLD with spaces, or one that begins with a dash,
#   is one word wherever it is used (an assignment needs no quotes; the one expansion that is split on purpose is
#   the fixed list of setting names).
# - This script assigns only to variables that begin `coo_`: an assignment to a name that came in with the
#   environment would change that variable for the command too. (What the shell keeps by itself, PWD for one, is
#   the shell's.) The folder is always an absolute path, so neither `mkdir` nor `find` can take it for an option, and the
#   names `find` hands to `chown` and `chmod` all begin with it.
# - `find` does not follow symbolic links (no -L, no -H), and `chown -h` changes a link itself, never what it points
#   to. So a link inside the world folder to something outside it gives nothing outside away. Modes are changed on
#   regular files and folders only (`-type f`, `-type d`: a link is neither), since `chmod` would follow a link.
# - `-xdev` keeps `find` on the device of the world folder. When the folder is a mount point (a volume), that is
#   the volume's, and everything on it is covered. What is mounted BELOW the world folder is entered or not by its
#   device number, which is all `-xdev` compares: another disk or a tmpfs is not entered (its top folder, the mount
#   point as seen from here, is given to 1001:1001, nothing on it is; if even that cannot be given away, mounted
#   read-only, the start stops like any failed chown). A bind mount or a Docker volume whose files are on the SAME
#   device as the world folder's is entered and given away like the rest of the world.
# - A file with a second name outside the world (a hard link) is one file under both names: its owner and mode
#   change there too.
# - The last checks are made on the resolved folder. A WORLD whose own spelling leads through a folder that only
#   root may search, which resolving takes out of the path (a link in it leads to the data folder), passes them,
#   and the server, which opens the path as written, stops at its start-up (EACCES).
# - The decision, the walk and the server's use of the path are not one atomic step: something writing the world's
#   file system in between could swap a link into it. What runs in the container before the server is this script
#   and what it starts: the image's own code, asked about the settings as 1001:1001 with an environment of its
#   own (once before the walk, in a process that has ended by then, and again after it), and the image's health
#   check. On a Fly volume attached to one machine nothing else writes the volume at that moment; another
#   container that shares the volume could. The container's environment itself is trusted: this script, as root,
#   runs under its PATH and whatever else of it the system's loader obeys.
#
# Every message starts with `[entrypoint]`; scripts/lib/imageCheck.mjs looks for them in a container's log.
# test/entrypoint.test.js runs this very file with stand-ins for `id`, `su-exec`, `chown` and `find`, and for `node`
# only to find coo-world-folder.mjs in the checkout; it reaches folders outside /app through `..` in WORLD, so the
# script has no switch of any kind for tests.
set -eu

say() {
  printf '[entrypoint] %s\n' "$*"
}
die() {
  printf '[entrypoint] %s\n' "$*" >&2
  exit 1
}

[ "$#" -gt 0 ] || die "no command to run"

# Who the command will run as. `try` runs a command as that user, and $coo_who names them in the messages.
coo_uid="$(id -u)" || die "could not tell which user this runs as"
if [ "$coo_uid" = 0 ]; then
  coo_who=1001:1001
  try() {
    su-exec 1001:1001 "$@"
  }
else
  coo_who="uid $coo_uid"
  try() {
    "$@"
  }
fi

# A question to coo-world-folder.mjs about the server's settings ($1: --world or --database; then the command's
# words), asked as the user the command will run as. That process gets PATH as its whole environment, and on its
# standard input the settings that decide the answer, each only if it is set (an empty one as empty), as
# `NAME=value` records that end in a NUL byte, and an `end` record after the last: WORLD, DB_URI, the variables dotenv-flow reads, and one name
# dotenv-flow trips over (it calls `process.env.hasOwnProperty`, so a variable of that name changes what it does,
# for the server and so for this). On standard input, not as words of the command: DB_URI may hold a password, and
# a process's words can be read by others. Nothing else of the environment: what the rest could make node load
# before it runs the helper (NODE_OPTIONS, NODE_COMPILE_CACHE, OPENSSL_CONF, …) is the server's business. The walk
# below relies on nothing else writing the world, and code that the service user can write, run here, could leave
# a process behind that renames folders under it. The helper answers on descriptor 3, which is what `$(...)`
# takes from the callers below, and its stdout goes to stderr: whatever else writes to stdout in that process
# (dotenv-flow's debug lines) is not taken for the answer.
# (a PATH for the processes started with an environment of their own, should this one have none)
coo_path="${PATH:-/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"
coo_settings="WORLD DB_URI NODE_ENV DEFAULT_NODE_ENV DOTENV_FLOW_PATH DOTENV_FLOW_PATTERN DOTENV_FLOW_ENCODING DOTENV_FLOW_PURGE_DOTENV DOTENV_FLOW_DEBUG DOTENV_FLOW_SILENT hasOwnProperty"
settings() {
  # (the names are the fixed ones above; a value is never read as shell text: `eval` only spells `value=$NAME`)
  for coo_name in $coo_settings; do
    if eval "[ -n \"\${$coo_name+set}\" ]"; then
      eval "coo_value=\$$coo_name"
      printf '%s=%s\0' "$coo_name" "$coo_value" || return 1
    fi
  done
  # the end record, written only when every record before it was: the helper takes nothing without it (a writer
  # that stopped half-way, or before its first record, must not look like a container with no settings)
  printf 'end\0'
}
ask() {
  coo_question="$1"
  shift
  settings | try env -i PATH="$coo_path" node /app/scripts/coo-world-folder.mjs "$coo_question" -- "$@" 3>&1 1>&2
}

# The server's WORLD (--world: exit 3 when there is none). The trailing dot keeps a line break at the end of the
# value through `$(...)`, which drops trailing line breaks.
effective_world() {
  ask --world "$@" && printf .
}
coo_status=0
coo_world="$(effective_world "$@")" || coo_status=$?
case "$coo_status" in
  0) ;;
  3)
    # no WORLD: nothing to give, and the server will say so itself. Not as root all the same
    if [ "$coo_uid" = 0 ]; then
      exec su-exec 1001:1001 "$@"
    fi
    exec "$@"
    ;;
  *) die "not starting: the server's WORLD could not be read (exit code $coo_status of the reading; why: above)" ;;
esac
coo_world="${coo_world%.}"

# The folder for that WORLD, or exit 1 with the reason (coo-world-folder.mjs --folder, as this script's own user:
# root sees every folder on the way). That process gets WORLD and PATH and nothing else of the environment
# (`env -i`): what the container's settings would make node load or write is the server's business, as 1001:1001,
# not this one's as root. The answer on descriptor 3 and the dot as above.
world_folder() {
  { env -i PATH="$coo_path" WORLD="$coo_world" node /app/scripts/coo-world-folder.mjs --folder 3>&1 1>&2; } && printf .
}
coo_status=0
coo_dir="$(world_folder)" || coo_status=$?
case "$coo_status" in
  0) ;;
  1) die "not starting: WORLD names no folder that may be given to 1001:1001 (why: above)" ;;
  *) die "not starting: the world folder could not be worked out (exit code $coo_status of the decision; why: above)" ;;
esac
coo_dir="${coo_dir%.}"
[ -n "$coo_dir" ] || die "not starting: no world folder was worked out from WORLD"

# What the server needs of db.sqlite before it can save, tried as the user the command will run as. A database that
# cannot be written, or one in a folder that cannot, loads all the same, and then no change is saved: the server is
# not started on one. Not tried when the server would open PostgreSQL instead (its own decision, on the settings as
# that user reads them: coo-world-folder.mjs --database). Its arguments are the command's.
check_database() {
  coo_db="$coo_dir/db.sqlite"
  if [ -e "$coo_db" ] || [ -L "$coo_db" ]; then
    coo_kind="$(ask --database "$@")" ||
      die "could not tell which database the server would open; not starting"
    case "$coo_kind" in
      sqlite) ;;
      postgres)
        say "DB_URI names a PostgreSQL database: whether $coo_who can read and write $coo_db is not checked (the server does not open it)"
        return 0
        ;;
      *) die "could not tell which database the server would open (got: $coo_kind); not starting" ;;
    esac
    { try test -r "$coo_db" && try test -w "$coo_db"; } ||
      die "$coo_who cannot read and write $coo_db; not starting"
    # SQLite keeps its journal beside the database it has open, which is beside the file a link leads to when
    # db.sqlite is one.
    coo_db_real=$(readlink -f "$coo_db") || die "$coo_db cannot be resolved; not starting"
    # (the folder by cutting the name off, not by `dirname` in a command substitution: that would drop a newline a
    # folder's name ends with, and the check would look at another folder)
    coo_db_dir=${coo_db_real%/*}
    [ -n "$coo_db_dir" ] || coo_db_dir=/
    { try test -w "$coo_db_dir" && try test -x "$coo_db_dir"; } ||
      die "$coo_who cannot write or search $coo_db_dir, the folder of the database ($coo_db): SQLite keeps its journal there; not starting"
  fi
}

if [ "$coo_uid" != 0 ]; then
  say "started as uid $coo_uid, not as root: nothing under $coo_dir changes owner, and the command runs as that user"
  check_database "$@"
  exec "$@"
fi

mkdir -p "$coo_dir" || die "could not create $coo_dir; not starting"
[ -d "$coo_dir" ] || die "$coo_dir is not a folder; not starting"
# decided again, now that the folder exists: it has to be the same one
coo_again="$(world_folder)" || die "not starting: after it was made, $coo_dir may not be given to 1001:1001 (why: above)"
[ "${coo_again%.}" = "$coo_dir" ] || die "not starting: the world folder changed while it was made ($coo_dir, then ${coo_again%.})"

# One dot for each entry the `find` arguments after "$coo_dir" select. Counted in dots, not in lines of names, so that a
# name with a line break in it counts once. `find` runs `printf` with as many names as fit on a command line; the
# format is used once per name, and `%.0s` prints nothing of the name.
count() {
  find "$coo_dir" -xdev "$@" -exec printf '.%.0s' {} +
}

# Owners: what is not 1001:1001's
not_theirs() {
  count \( ! -user 1001 -o ! -group 1001 \)
}
coo_given="$(not_theirs)" || die "could not look through $coo_dir; not starting"
if [ -n "$coo_given" ]; then
  find "$coo_dir" -xdev \( ! -user 1001 -o ! -group 1001 \) -exec chown -h 1001:1001 {} + ||
    die "could not give $coo_dir to 1001:1001 (a read-only volume, or a file system on which root may not change owners); not starting as root"
  # an exit code of 0 from `find` is not taken as proof that every `chown` worked (BusyBox find reports only the
  # last batch of names): what is left is counted again
  coo_left="$(not_theirs)" || die "could not look through $coo_dir after the chown; not starting"
  [ -z "$coo_left" ] ||
    die "could not give $coo_dir to 1001:1001: ${#coo_left} of ${#coo_given} entries are still not theirs after the chown; not starting as root"
fi
say "entries given to 1001:1001 under $coo_dir: ${#coo_given}"

# Modes: files the owner cannot read and write, folders it cannot read, write and search. `-perm -600`: all of the
# bits of 0600 are set (BusyBox find's `-perm -MODE`); `! -perm -600`: one of them is missing.
lacking() {
  count \( -type f ! -perm -600 -o -type d ! -perm -700 \)
}
coo_modes="$(lacking)" || die "could not look through $coo_dir; not starting"
if [ -n "$coo_modes" ]; then
  { find "$coo_dir" -xdev -type f ! -perm -600 -exec chmod u+rw {} + &&
    find "$coo_dir" -xdev -type d ! -perm -700 -exec chmod u+rwx {} +; } ||
    die "could not give the owner read and write under $coo_dir (a read-only volume?); not starting"
  coo_left="$(lacking)" || die "could not look through $coo_dir after the chmod; not starting"
  [ -z "$coo_left" ] ||
    die "could not give the owner read and write under $coo_dir: ${#coo_left} of ${#coo_modes} entries still lack it after the chmod; not starting"
fi
say "entries given u+rw (files) or u+rwx (folders) under $coo_dir: ${#coo_modes}"

# The server's WORLD once more, now that 1001:1001 owns the world and can read what is in it: it has to be the one
# the folder was prepared for. (A .env file the service user could not read before, because it is or leads into
# the world, would otherwise give the server another WORLD than the one read above.)
# (a reading that fails or finds no WORLD leaves no dot behind, and so is not the same either)
coo_world_now="$(effective_world "$@")" || coo_world_now=
[ "$coo_world_now" = "$coo_world." ] ||
  die "not starting: the server's WORLD is not the same after $coo_dir was given to 1001:1001 as before (a .env file inside the world?)"

# Last, as 1001:1001 itself: what the server needs before it can save. Whatever the reason this fails (a folder above
# the world folder that 1001 may not search, a db.sqlite that is a link to a root-owned file elsewhere), a server
# started now would run without saving: it is not started.
{ try test -w "$coo_dir" && try test -x "$coo_dir"; } ||
  die "1001:1001 cannot write or search $coo_dir (can it reach it: is every folder above it searchable?); not starting"
check_database "$@"

exec su-exec 1001:1001 "$@"
