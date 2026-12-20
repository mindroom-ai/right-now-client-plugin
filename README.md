# Right now for MindRoom Chat

Right now adds a temporary status for your agents to the MindRoom Chat account menu and shows verified receipts on the replies that changed it.
For example, set “Start with one example” until tonight, or ask a permitted agent to set it for 30 minutes.

## Install and configure

Install the companion [Right now server plugin](https://github.com/mindroom-ai/right-now) on your MindRoom server first.
The client plugin requires a custom [MindRoom Chat](https://github.com/mindroom-ai/mindroom-chat) build with client SDK 92 or later.
The instructions use the Chat source revision tested in CI; they do not assume a compatible release of Chat or the server is available.

```sh
git clone https://github.com/mindroom-ai/right-now-client-plugin.git
cd right-now-client-plugin
npm ci
plugin="$PWD"

cd /path/to/mindroom-chat
git checkout --detach b54ab60b9dd2eb3823762ac1e183e9b93ffd0476
npm ci
bundled=$(node scripts/bundled-plugins.mjs)
export MINDROOM_CLIENT_PLUGINS="${bundled:+$bundled,}$plugin"
npm run build
```

`MINDROOM_CLIENT_PLUGINS` replaces the default bundle list, so the command includes the normally bundled plugins as well.
For a custom macOS desktop build, use `npm run build:desktop` with the same variable in place of `npm run build`.
For iOS, use `npm run build:ios` with the variable still set, then follow the [Chat iOS build instructions](https://github.com/mindroom-ai/mindroom-chat/blob/b54ab60b9dd2eb3823762ac1e183e9b93ffd0476/docs/development.md#native-shells) to sync and build the bundled app.
The plugin cannot be added to an already installed desktop or iOS app.

Merge these fields into Chat's existing `config.json`, keeping unrelated settings, and set `mindroom.computers.apiUrl` to your MindRoom server's HTTPS origin.
Replace the entire default `homeserverList` with absolute Matrix client base URLs for trusted homeservers, not bare domains.
Every entry must be valid, and one must exactly match the signed-in account's Matrix client base URL apart from a trailing slash.

```json
{
  "homeserverList": ["https://matrix.example.org"],
  "mindroom": {
    "computers": {
      "apiUrl": "https://mindroom.example.org"
    }
  }
}
```

Chat uses that configured server for the signed-in account, not a server discovered in a room.

## Opt in and use

Right now starts off for every account; turn it on under **Settings → Plugins**.
Open the account menu to set, edit, extend, or clear a status.
Use **Audience and models** to select destinations in verified private chats, and separately turn on **Let agents set my status** if you want those agents to set it when it is empty.
Enabling the client plugin does not consent to either of those permissions.
Without an eligible route for the signed-in account, the plugin shows no account controls and makes no status requests, even when enabled in Settings.
If an eligible route is configured but Chat cannot verify the server state, use **Check again** after checking the server setup.

Select only agents and model providers you trust: the status may be sent to the selected models, and normal model usage charges may apply.
Do not put sensitive information in the status.
Turning off the client plugin hides its UI but does not clear server state or revoke access; clear the status, remove the audience, or turn off agent updates separately as needed.

## Development

Link the installed Chat checkout as `.mindroom-chat` in this repository to run `npm run typecheck`, `npm run strict`, and `npm run lint`.
The unit tests share React Testing Library with the installed Chat checkout.
Run the unit tests from Chat with `MINDROOM_CLIENT_PLUGINS` pointing at this repository and `MINDROOM_CLIENT_PLUGIN_TESTS_ONLY=1 npx vitest run`.
See the [Chat plugin development guide](https://github.com/mindroom-ai/mindroom-chat/blob/b54ab60b9dd2eb3823762ac1e183e9b93ffd0476/docs/development.md#a-client-plugin-in-its-own-repository) for the Playwright harness.

[MIT](LICENSE), copyright 2026 MindRoom.
