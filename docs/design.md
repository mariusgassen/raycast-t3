# Design: approve T3 Code requests from Raycast

Status: proposed. Checked against T3 Code 0.1.17 (`7d83e0ca`), protocol 2.

## Modules

| Path                | Responsibility                                                                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/t3/`           | All T3 knowledge: discovery, token, RPC, decoding, thread ordering, responding. ESLint blocks Raycast imports here. No new runtime dependency. Exports one client with typed states; the rest of the app sees no wire types. |
| `src/inbox.tsx`     | The list. Renders the client's state.                                                                                                                                                                                        |
| `src/request.tsx`   | One request: full text, reason, warnings, actions.                                                                                                                                                                           |
| `src/connection.ts` | React hook that opens the client on mount and closes it on unmount.                                                                                                                                                          |

## Connecting

1. Read `~/.t3/userdata/server-runtime.json`. Require a live `pid`. Ignore its `origin` and always use `127.0.0.1` with its `port`.
2. `GET /.well-known/t3/environment`, refusing redirects. Its ID must equal `~/.t3/userdata/environment-id` and its protocol must be 2.
3. Only then run the CLI to issue a token. The order matters: with no server running, the CLI may migrate the database.
4. Exchange the token for a ticket and open `/ws?orchestrationProtocol=2&wsTicket=…`. Without that first parameter the server answers 426.
5. Call `subscribeShell`. Acknowledge every chunk. Apply updates by thread ID.

A `snapshot` that has `resolvedRepositoryIdentityRoots` only refreshes projects and has an empty thread list. It must never replace the threads.

## Token

- Scopes `orchestration:read` and `orchestration:operate`, 15 minutes, labelled "Raycast (unofficial)".
- Kept in memory only and never stored. Each opening of the command issues a new one, which took about 0.4 s on the Linux test server.
- Issued with `--json` instead of `--token-only`, because that also returns the session ID and expiry.
- Revoked on close when Raycast allows it. Otherwise it expires. T3 closes the socket at expiry, and the client then reconnects with a new token.
- The CLI adds a session row to T3's own database. The extension itself writes nothing there.
- CLI output and errors that could hold the token are never logged or shown.

## Screens

**Inbox.** Sections: Needs you, Running, Recent. Newest first within each. Archived threads are hidden, and idle subagents are left out. A subagent that is waiting appears under its own title with its parent's name. `↵` on an approval opens the request. `↵` on anything else opens the thread in T3 Code.

**Request.** Shows the complete prompt in a code block, then reason, app, push hooks, and warnings. Invisible and direction-changing characters are shown by name, because they can disguise a command.

- `↵` approves this once. A separate action declines. Another opens T3 Code.
- Approving needs two presses in total. The action appears only after the text is on screen, with a short delay so that a double press in the list cannot approve unseen.
- An option's warning is shown in the text and must be confirmed.
- Approve is missing, with the reason stated, when the prompt is missing, the request cannot be answered live, or T3 does not offer `accept`.
- "Allow for session" and "Always allow" are left out. They grant more than this POC needs.

**After answering.** The screen moves through these states, driven by the server:

1. _Sending_: waiting for the dispatch reply.
2. _Recorded_: T3 accepted the answer. This does not prove the agent received it.
3. _Agent continued_: `subscribeThread` shows new activity after the answer.

T3 can add "Answer delivery not confirmed" after step 2. That is shown as a failure.

## Error states

| State                                   | Shown as                                                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| No desktop app and no CLI               | T3 Code is not installed, with a link                                                         |
| App present, CLI missing                | Open T3 Code once so that it can install its command. Checks `~/.t3/bin`, then `~/.local/bin` |
| No runtime file, dead process, no reply | T3 Code is not running, with Open T3 Code. Retries while visible                              |
| Environment ID differs                  | Another program is using this port. No token is issued                                        |
| 401                                     | One new token, then "T3 Code rejected the token"                                              |
| Protocol is not 2                       | This version is not supported, naming both versions                                           |
| Socket drops                            | The list stays, marked as reconnecting, with answers disabled                                 |
| Request resolved, expired, cancelled    | Says which, then refreshes                                                                    |
| Connection lost while answering         | "Unknown". Reads the request again and never resends by itself                                |

## Tests

Vitest covers `src/t3/` against a fake WebSocket server: ordering, unknown fields and types, partial snapshots, streams, acknowledgements, disconnects, expired requests and lost replies. `npm run check` runs it. A manual script runs the same module against a real server, limited to one named throwaway project.

## Not verified yet

- Anything inside Raycast or on macOS. Development happens in a Linux container.
- A real approval item. None existed on the test server, so its shape comes from the contracts.
- Whether `t3code://` opens a subagent's thread.
