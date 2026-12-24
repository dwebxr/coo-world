// e2e probe for server-scripts.mjs: says in the server's log that this app's script ran there, by its `mark` prop
if (world.isServer) console.log('E2E_SERVER_MARK ' + props.mark)
