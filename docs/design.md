# Design: approve, answer and reply to T3 Code threads from Raycast

Status: approved. Checked against T3 Code 0.1.17 (`7d83e0ca`), protocol 2.

## Modules

| Path                   | Responsibility                                                                                                                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/t3/`              | All T3 knowledge: pairing, key proofs, renewal, RPC, decoding, thread ordering, responding. ESLint blocks Raycast imports here. No new runtime dependency. Exports one client with typed states; the rest of the app sees no wire types. |
| `src/threads.tsx`      | The list. Renders the client's state.                                                                                                                                                                                                    |
| `src/request.tsx`      | One request: full text, reason, warnings, actions.                                                                                                                                                                                       |
| `src/connection.ts`    | Loads and saves the pairing in Raycast storage. React hook that opens the client on mount and closes it on unmount.                                                                                                                      |
| `src/question.tsx`     | The form for an agent's questions.                                                                                                                                                                                                       |
| `src/pull-request.tsx` | A thread's pull requests: state, checks, comments and what can be done. `src/pull-request-form.tsx` writes comments and reviews.                                                                                                         |
| `src/reply.tsx`        | Sends messages without losing or doubling them, and the form for longer ones.                                                                                                                                                            |
| `src/conversation.tsx` | A thread with its messages and responses, as they happen, and the field to write in.                                                                                                                                                     |
| `src/drafts.ts`        | Keeps text that was not confirmed as sent in Raycast storage.                                                                                                                                                                            |
| `src/markdown.ts`      | Shows text from agents without letting it format, link, load images or run out of view.                                                                                                                                                  |
| `src/t3-app.tsx`       | Opens threads in the desktop app or the browser.                                                                                                                                                                                         |
| `src/pair.tsx`         | The Connect to Server form.                                                                                                                                                                                                              |

## Connecting

The extension connects to any reachable T3 Code server. It needs no T3 Code installation on the Mac: no CLI, no runtime file, no `~/.t3`. A server on the same Mac is paired like any other, with `localhost:3773`.

**Pairing (this POC).** The form takes a pairing link, or a hostname and a code. It accepts T3's direct links, `app.t3.codes` links and `t3code://pair` links. A hostname without a scheme means HTTPS, as in T3.

1. `GET /.well-known/t3/environment`, refusing redirects. Protocol must be 2.
2. Create a P-256 key pair. Exchange the code at `/oauth/token` with a DPoP proof, asking only for `orchestration:read`, `orchestration:operate` and `source-control:write`, even if the code allows more.
3. Save the pairing. Later openings go straight to step 4.
4. Exchange the token for a ticket at `/api/auth/websocket-ticket/rpc` and open `/ws?orchestrationProtocol=2&wsTicket=…&dpop=…`. Without the first parameter the server answers 426. Behind a proxy that marks sockets as `wss`, such as Traefik, T3 Code compares the proof with an `http` address, so a refused socket is tried once more with that form.
5. Call `subscribeShell` with `omitIdleSubagents` and `omitOlderSettled`, if the server advertises them. Acknowledge every chunk. Apply updates by thread ID.

A `snapshot` that has `resolvedRepositoryIdentityRoots` only refreshes projects and has an empty thread list. It must never replace the threads.

**Extension settings.** The address, which fills in the form, and those under "Settings" below. A code is not a setting: it works once and needs an answer on whether it worked, which settings cannot give.

**T3 Connect.** A server's T3 Connect hostname works with a pairing code, so machines behind it are reachable now. Signing in with a T3 Connect account is not included: the relay accepts only the client IDs `t3-web` and `t3-mobile`, and an unofficial client must not pose as either. It needs a client ID from the T3 team.

**One server for now.** Pairings are stored by environment ID, so that several servers can follow without a migration.

## Token

- An access token lasts one hour. The client renews it with its key while in use. After 30 idle days the server requires pairing again.
- Token and private key are kept in Raycast's `LocalStorage`, because a pairing code works only once. The token is useless without the key, but whoever can read both can act as the user on that server until the pairing is revoked.
- The pairing is listed as "T3 Threads (Raycast)" in T3 Code under Settings, Sharing & access, where it can be revoked. "Disconnect" in the extension deletes the local copy and says that revoking happens there.
- Every request goes only to the paired origin and refuses redirects. If the environment ID changes, the client stops.
- HTTPS is required. Plain HTTP is accepted only for loopback, private and Tailscale addresses, and the form warns that others on that network could read the traffic.
- Codes, tokens, keys, proofs and tickets are never logged or shown.

## Screens

The extension follows T3's web and iOS apps in wording, status, order of information and rules, using Raycast's own components. It uses no T3 logos.

**Threads.** One row per thread: title, project, server, pull requests, model, status, time.

- The thread list already carries the model and the pull requests, so a row needs no further request. T3 refreshes their state. Links the user removed are left out.
- As in T3's web app, one badge stands for all pull requests, with its colours and its rule for a common state. Raycast has no such icons, so `assets/pr-*.svg` are drawn for this extension. T3 shows the provider as a logo. This extension shows the model's name instead.
- A pull request that T3 only found by the thread's branch is not shown, because the list does not carry its state.

| Section   | Contents                                                 | Status label and colour                        |
| --------- | -------------------------------------------------------- | ---------------------------------------------- |
| Needs you | Waiting for approval or input. Always first              | Approval (amber), Input (indigo)               |
| Pinned    | Pinned in T3, also while they work                       | As in the other sections                       |
| Active    | Everything else that is not settled, snoozed or archived | Done, Failed (red), or none, by T3's own rules |
| Working   | Running, or waiting on subagents and background work     | Working (sky), Waiting (grey)                  |
| Snoozed   | Snoozed in T3                                            | When it returns                                |
| Settled   | Settled in T3                                            | As above                                       |

- Labels are those of the iOS app. T3 has no "Needs you" section: it keeps such threads in Active. A separate section puts them first, as this extension needs.
- The other sections stand in the order of T3's web app, where active threads have no title when nothing stands above them.
- Newest activity first within a section, settled threads by when they were settled, snoozed ones by when they return, and pinned ones in T3's order. T3's groups and the manual order of active threads are left out for now.
- A snoozed or settled thread that waits for an approval moves to "Needs you". The server sends the newest 25 settled threads. "Load Older Threads" asks `orchestration.getOlderSettledThreads` for 25 more. They are gone after a reconnect and can be loaded again.
- `⌘S` settles a thread or takes it back, without a question because it can be undone. It is only offered when the thread neither runs nor asks something, as T3 refuses it otherwise, and settling would stop background work.
- As in T3, a waiting subagent marks its parent thread. The request screen names the subagent.
- `↵` on an approval or a question opens the request. `↵` on anything else opens the conversation. "Open in Browser" uses the paired server's own web app, because the desktop app may not be connected to that server. The desktop app is a separate action.

**Request.** Follows the iOS approval card, top to bottom:

1. "Approval needed", then the app name or kind of request.
2. The complete prompt in a code block, or the push hook details. Invisible and direction-changing characters are shown by name, as T3 does, because they can disguise a command.
3. The reason, the full-access explanation, and any warning.
4. The options T3 sent, with T3's labels. Without any: "Allow once", "Allow session", "Decline".

- `↵` is always "Allow once". "Decline" is marked destructive. Broader grants such as "Allow session" sit further down, never on `↵`, and ask for confirmation.
- "Always allow in this project" is hidden, as T3 does for clients without the `settings:write` scope.
- Approving needs two presses in total. The action appears only after the text is on screen, with a short delay so that a double press in the list cannot approve unseen.
- An option's warning is shown in the text and must be confirmed.
- No option is offered when the prompt is missing or the provider can no longer be answered. The screen says why and offers T3 Code.

**After answering.** The screen moves through these states, driven by the server:

1. _Sending_: waiting for the dispatch reply.
2. _Recorded_: T3 accepted the answer. This does not prove the agent received it.
3. _Agent continued_: `subscribeThread` shows new activity after the answer.

T3 can add "Answer delivery not confirmed" after step 2. That is shown as a failure.

## Answer questions and reply

Status: approved and built. Checked in the source of 0.1.17.

**Question form.** `↵` on a thread with "Input" opens a form, if T3 sent a question. An "Input" that has no question, such as a background task waiting for a sign-in, still opens in the browser. As with approvals, a subagent's question opens from its parent thread and names the subagent.

| T3's question               | In the form                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------- |
| Question, header            | Plain text above the field, complete. Raycast does not render links there          |
| One choice                  | A dropdown that starts on "Choose an answer"                                       |
| Several choices             | One checkbox per option. T3's minimum number of choices is enforced                |
| Descriptions of options     | A text list below the question, because dropdowns cannot show them                 |
| Previews of options         | "Show Previews" opens them as code blocks                                          |
| Own answer, if T3 allows it | "Write my own answer" shows a text field. As in T3, it replaces the chosen options |
| No options                  | Only the text field, filled with T3's suggested text if there is one               |

- All questions of a request are in one form, as on iOS. Nothing is chosen in advance. `⌘↵` sends them together. Optional questions are marked and can be left empty.
- T3 answers a `live` question inside the waiting turn. For a `message` question it sends the answer to the thread as a message. The form is the same, and only `message` questions get "Dismiss Without Answering", with a confirmation.
- `not_resumable`, missing or unreadable questions cannot be answered here. The screen says why and offers T3 Code.
- After sending, the screen shows the same steps as an approval: sending, recorded, agent continued. Then it becomes the conversation. Failures, "already answered" and "expired" are named as they are there.

**Reply.** The search field of the conversation is where messages are written, because Raycast has no other input next to text. `⌘R` there opens a form for several lines and takes along what was typed. The message always goes to the listed thread, never to a subagent.

| Thread                                        | What the reply does                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Not running                                   | Starts a new turn                                                                           |
| Running                                       | "Send" uses T3's `auto`: it joins the turn if the agent supports that, otherwise T3 decides |
| Running, second action "Send After This Turn" | Waits in T3's queue                                                                         |
| Waiting for an approval or an answer          | Always queued. The view says that the request stays open and offers to open it              |

- T3's apps join the running turn by default too. In them, a message during an approval also declines that approval. This extension never does that.
- `auto` restarts the turn only for an agent that supports neither joining nor queueing. No agent adapter found in 0.1.17 is like that.
- After sending, the message appears in the conversation, with what T3 did with it as its status.

**Conversation.** `↵` on a thread opens it, unless the thread waits for an approval or an answer. `⌘R` opens it from every view.

- One row for each message of the user, newest first, because Raycast cannot scroll to the end by itself. Next to it stand the message as a quote and the agent's response below. Tool calls in a row become one line with their number. The row shows how long ago something last happened, and both headings show their time. A setting gives messages and responses their own rows, with the response above its message.
- Raycast draws lists, forms and Markdown only. Bubbles, colors behind text and text on the right are not possible. Bubbles drawn as an image would lose selectable text, so they are not used.
- Rows are grouped into "Queued", "Latest Round" with its status, and "Earlier". Messages that joined the running turn belong to the same round. Only the latest round has colored icons, apart from failures.
- The newest response keeps its row ID, so it stays selected while the agent writes. An open request stands above it.
- "Load Older Messages" reads the pages before the loaded part from `/api/orchestration/threads/:id/history` with T3's cursor.
- A subagent's thread can only be read.
- A queued message shows "Queued" until its turn starts.
- The client asks `subscribeThread` for `acceptTextDeltas` and places each piece by its `offset`. If a piece is missing, it reads the thread again instead of showing text with a gap. The view redraws a few times per second at most.

**Formatting.** The agent's messages are shown with headings, lists, emphasis, quotes, tables and code blocks. They stay untrusted:

- Images and HTML are shown as text and never load. Links are not clickable and show their full address next to their text.
- Hidden characters are named, as in approvals. An unfinished code block is closed while the text is still arriving.
- Approvals keep showing commands exactly as text, without any formatting.

**When sending fails.** The text stays where it was typed. Text is also saved in Raycast's storage before sending and deleted once T3 confirms it, so that closing the window does not lose it. After a lost reply the client looks for the message by its ID. If it cannot be found, the user can press Send again. Unchanged text keeps its command ID, which T3 carries out only once, so it cannot arrive twice. Nothing is sent again by itself.

**If a question closes first.** An answer that was typed but not sent is kept as a reply draft for the thread, as T3's apps do.

**Who sent it.** T3 stores two fields with each message:

- `createdBy` is always set to `user` by the server for this connection.
- `creationSource` must be `web`, `mobile`, `mcp`, `provider` or `server`. There is no value for other clients, and `message.dispatch` is refused without one. An answer may leave it out, and the server then stores `web`.

The user chose `web`, so that replies behave as in T3's own app: they also resume a queue that Stop has paused. No T3 screen was found that shows this field for a user's message. The connection itself stays listed as "T3 Threads (Raycast)". If T3 adds a value for other clients, use that.

## New thread

Status: approved and built. A command of its own, and `⌘N` in the list. Both show the same form.

- Projects come from the thread list, those with the newest activity first. Models, their options and the defaults come from `server.getConfig`, branches from `vcs.listRefs`. The two `orchestration` scopes are enough.
- Only providers that are ready are offered, without models hidden in T3 and in the user's order there.
- A model's options are drawn from its descriptors, so new ones need no change here. An option with a single choice is left out. So is "Ultrathink", because T3's apps write it into the prompt instead of sending it.
- Defaults follow T3's order: the project's setting, the server's, the last used model, then the provider's. Only options that somebody set are sent. A mode the provider does not support becomes its most careful one, as in T3.
- T3 keeps a project that was just created by name in its own checkout until its first thread. This form shows the general default instead.
- `orchestration.launchThread` runs with fixed IDs. After a lost reply the client looks for the thread, and an unchanged form keeps its IDs, so it cannot start twice. The whole form is saved as it changes and deleted once T3 has the thread.
- `creationSource` is `web`, for the reasons under "Who sent it".

## Change and stop a thread

Status: approved and built. `⌘E` and `⌘⇧.` in the list and in the conversation.

- The form shares its fields with New Thread. It starts from the thread's own values and sends nothing before "Save", then only what differs: `thread.model-selection.set`, `thread.runtime-mode.set`, `thread.interaction-mode.set`.
- These are separate commands. If T3 refuses one, those before it stay, the form shows T3's reason, and saving again sends only the rest.
- Another provider replaces the session. While work runs or a request is open, only the same provider's models are offered.
- A thread's model that is not on offer is shown as such, never as another one. Options the form does not know stay as they are.
- `thread.stop` ends the turn, its background work and delegated tasks, and holds the queue. It asks first, with a choice not to ask again. It needs the server's `threadStop` capability.

## Pull requests

Status: approved and built. `⌘⇧P` in the list and in the conversation. `⌘P` is reserved by Raycast.

- Reading uses `pullRequests.detail` and `pullRequests.activity`. The view reads again when the thread list reports a change of the pull request. "Refresh" first calls `pullRequests.invalidate`, so that T3 asks the host.
- Changes need `source-control:write`, which covers everything T3 may change in repositories. The user chose that every new pairing asks for it. T3 grants the part of the request that the code allows, so older codes still work and can only read pull requests.
- What is offered follows T3's web app: the host's capabilities, the user's rights, and for merging the repository's methods. A conflict, a draft or a merge queue hides merging. T3 checks all of it again.
- Merging, auto-merge and reviews send the newest commit the user was shown as `expectedHeadSha`, and T3 refuses if it is no longer the newest. Without that ID, no merge is offered.
- As in T3, a pull request in a native stack has no merge of its own. Merging a stack is left out, and so is merging when T3 cannot tell.
- Merging, turning on auto-merge and closing ask first. The rest can be undone or is written by the user.
- T3 has no ID against sending a change twice. After a lost reply the result is "unknown", nothing is sent again by itself, and the text stays.
- Comments on code are read from their threads. Resolved ones are left out. Titles, descriptions and comments can come from anyone, so they go through `src/markdown.ts`, and only plain web addresses can be opened.
- Left out: diffs, comments on lines, labels, reviewers, reverting, deleting branches. No way to restart checks was found in T3's client API.

## Settings

Status: approved and built. The names and values are those of T3's `ClientSettingsSchema` where it has them. T3 keeps these in each client, so this extension has its own. T3's defaults are the defaults.

| Preference                                  | Values                                                | Rule                                                                                   |
| ------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `toolCallVisibility`                        | `showAll`, `hideSuccessful`, `hideAll`, `zen`         | `turnsOf` filters the entries                                                          |
| `followUpBehavior`                          | `steer`, `queue`                                      | `replyModes` puts the main action first. While a request is open there is only `queue` |
| `timestampFormat`                           | `locale`, `12-hour`, `24-hour`                        | Written times only. Raycast writes "5m ago" itself                                     |
| `threadOpenTarget`                          | `conversation`, `browser`, `desktop`                  | Not in T3. Order of the actions. A request still comes first                           |
| `showWorking`, `showSnoozed`, `showSettled` | Checkboxes. The first is `sidebarWorkingShelfEnabled` | `rowsInSections`, only for the list, so that open views still find their thread        |

- As in T3, only commands, file changes, searches and tool calls can be hidden. Thoughts, plans, subagents and errors stay, except that `zen` leaves only answers, proposed plans, compactions and errors.
- A step is successful when its status is `completed`, its exit code is 0 or absent, and T3 did not mark its output as a failure. An unknown status stays visible. T3 also searches the output for signs of failure. This client does not, so it can hide a step that T3 shows.
- With `zen`, the answer is the last text of a finished run, or text the provider marked as final. A note before a message that joined the run is not an answer.
- Left out: fonts, colours, panels, browser and voice, because Raycast decides them or they do nothing here. The send key too, as Raycast sets it. Auto-settle and snooze times belong to the server.

## Error states

| State                                 | Shown as                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------ |
| Not paired                            | The Connect to Server form, with a command to copy and run on the server |
| Address cannot be reached             | Which host failed, with Retry and Change Server. Retries while visible   |
| Not a T3 Code server, or it redirects | Says so. No code is sent. A paired server is tried again                 |
| Code wrong, used or expired           | Create a new code. Codes last 5 minutes by default and work once         |
| Code lacks `orchestration:operate`    | The list works, but this connection cannot respond to approvals          |
| Code lacks `source-control:write`     | Pull requests can only be read, with a hint to pair again                |
| Environment ID differs                | A different server answers at this address. Nothing is sent              |
| 401                                   | One renewal, then "Pair again"                                           |
| Clock differs by over 5 minutes       | Check this Mac's clock, because key proofs are timed                     |
| Protocol is not 2                     | This version is not supported, naming both versions                      |
| Socket is refused                     | Says that a proxy may not support WebSockets. Retries while visible      |
| Socket drops                          | The list stays, marked as reconnecting, with answers disabled            |
| Request resolved, expired, cancelled  | Says which, then refreshes                                               |
| Connection lost while answering       | "Unknown". Reads the request again and never resends by itself           |

## Tests

Vitest covers `src/t3/` against a fake server: link parsing, key proofs, pairing, renewal, ordering, unknown fields and types, partial snapshots, streams, acknowledgements, disconnects, expired requests, lost replies, questions, messages, following a thread and making agent Markdown harmless. `npm run check` runs it.

## Verified against 0.1.17, read-only

Over loopback and over a T3 Connect hostname: pairing with a key, renewal, refusal of a used code, refusal of the token without its key, the socket and the thread list. Live updates were seen over loopback only. With a read-only pairing over loopback: following a working thread, loading older messages and reading an answered question. Text that grows piece by piece was not seen there, only in tests.

In a test project: starting threads in the checkout and in a worktree with a chosen model and reasoning, sending the same launch twice, and settling a thread and taking it back. Also stopping a running thread, changing its reasoning while it runs, T3's refusal to change its access then, and changing access, mode and provider afterwards.

## Not verified yet

- Approvals and settling inside Raycast. Development happens in a Linux container, so only the user can try it there. The conversation, replies and the thread list were tried.
- A real approval item. None existed on the test server, so its shape comes from the contracts.
- Whether links to a subagent's thread open correctly.
