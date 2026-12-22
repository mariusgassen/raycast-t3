# T3 Threads

Unofficial [Raycast](https://www.raycast.com) extension for reaching your [T3 Code](https://github.com/pingdotgg/t3code) threads. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

**Status:** early. The thread list and approvals are built and tested against a simulated server. They have not been tried in Raycast with a real approval yet.

## Commands

| Command      | What it does                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------- |
| Threads      | Lists your threads live, those that need you first. Review a request, then approve or decline it. |
| Open T3 Code | Opens the T3 Code desktop app or brings it to the front.                                          |

## Requirements

- macOS with Raycast 2
- A T3 Code server you can reach, on this Mac or elsewhere (checked with 0.1.17). Threads open in the browser, in that server's own web app. The desktop app is the second choice (`⌘O`), and it must be connected to the same server.
- Node.js 22.22.2 or later for development (`.nvmrc` selects 26, which matches Raycast's runtime)

## Connect to your server

Run this where your T3 Code server runs:

```sh
t3 pair --scope orchestration:read --scope orchestration:operate --label "Raycast (unofficial)"
```

Open **Threads** in Raycast and enter the server's address and the code, or paste the pairing link. You can also enter both in the extension settings: the next time you open **Threads**, it connects and replaces the previous server. The code works once, for 5 minutes. A T3 Connect hostname works too.

In a container or behind a reverse proxy, `t3 pair` prints an internal address, because it only knows the server's own network. Enter the address you open T3 Code with and the printed token instead, or create a link with the right address:

```sh
t3 auth pairing create --base-url https://t3.example.com --scope orchestration:read --scope orchestration:operate --ttl 5m --label "Raycast (unofficial)"
```

For a server on this Mac, enter `localhost:3773`.

The pairing lets the extension read your threads and answer approvals **as you**. Raycast stores it on your Mac, and it is only sent to the server you paired. Addresses outside your own network need HTTPS. To revoke it, open Settings, Sharing & access in T3 Code.

Not possible yet: replying, answering an agent's questions, starting threads, and using several servers at once. A thread that waits for a question opens in T3 Code.

## Development

```sh
npm install
npm run dev
```

`npm run dev` adds the extension to Raycast and reloads it when you save.

| Script               | Purpose                                                                    |
| -------------------- | -------------------------------------------------------------------------- |
| `npm run check`      | Lint, build, type-check and test. Run this before committing.              |
| `npm run fix`        | Apply ESLint and Prettier fixes.                                           |
| `npm run lint:store` | Raycast's Store validation. Looks up the manifest `author` on Raycast.com. |

TypeScript stays on 6.0 because `@raycast/eslint-config` does not support 7 yet. `@types/node` and `@types/react` are pinned to the exact versions `@raycast/api` asks for.

### T3 Code source

For reference while developing, clone T3 Code into the git-ignored `.deps` folder:

```sh
git clone https://github.com/pingdotgg/t3code.git .deps/t3code
```

## License

[MIT](LICENSE). T3 Code is a trademark of T3 Tools, Inc.
