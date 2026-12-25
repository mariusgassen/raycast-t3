# T3 Threads

Unofficial [Raycast](https://www.raycast.com) extension for reaching your [T3 Code](https://github.com/pingdotgg/t3code) threads. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

**Status:** early. The thread list, approvals, questions and replies are built and tested against a simulated server. Replying has been tried in Raycast on a real thread, approving has not.

## Commands

| Command      | What it does                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Threads      | Lists your threads live, those that need you first. Approve or decline requests, answer questions, read the conversation and reply. |
| New Thread   | Starts a thread with the project, model and reasoning you choose.                                                                   |
| Open T3 Code | Opens the T3 Code desktop app or brings it to the front.                                                                            |

## Requirements

- macOS with Raycast 2
- A T3 Code server you can reach, on this Mac or elsewhere (checked with 0.1.17). Threads open in the browser, in that server's own web app. The desktop app is the second choice (`⌘O`), and it must be connected to the same server.
- Node.js 22.22.2 or later for development (`.nvmrc` selects 26, which matches Raycast's runtime)

## Connect to your server

1. Open **Threads** in Raycast and enter the address you open T3 Code with. A T3 Connect hostname works too. For a server on this Mac, enter `localhost:3773`.
2. Press `⌘⇧C` to copy the pairing command, and run it where your server runs.
3. Paste the link or the code it prints. A code works once, for 5 minutes.

A code from `t3 pair` works as well.

You can set the address in the extension settings, so that it is already filled in.

The pairing lets the extension read your threads, answer requests, send messages and change pull requests **as you**. T3 Code has no permission for pull requests alone, so the pairing covers everything it may change in repositories. Raycast stores it on your Mac, and it is only sent to the server you paired. Addresses outside your own network need HTTPS. To revoke it, open Settings, Sharing & access in T3 Code.

## Threads

The list has T3 Code's sections: pinned, active, working, snoozed and settled. Threads that need you stand on top. `⌘S` settles a thread or takes it back, and "Load Older Threads" at the end shows more settled ones.

Each row shows the project, the server, linked pull requests, the model, the status and the time. The pull request's icon and color show whether it is open, a draft, closed or merged. Point at it for titles and checks. With several, it shows how many there are. The search also finds servers, models and pull request numbers.

## Start a thread

**New Thread** is a command of its own, and `⌘N` opens it from the thread list. Write your message and press `⌘↵`.

- You choose the project, model, mode (build or plan), access, and whether the agent works in the current checkout or a new worktree. Each model brings its own options, such as reasoning.
- The defaults are those of T3 Code. If it has no default model, the last one you used is filled in.
- What you typed is kept when you close the window or starting fails.

## Answer and reply

- `↵` on a thread marked **Input** shows the agent's questions. `⌘↵` sends your answers.
- `↵` on any other thread opens the conversation, newest first. `⌘R` does so everywhere. Each entry shows your message as a quote and the agent's formatted response below it, as it is written.
- Type in the search field and press `↵` to send. `⌘R` opens a larger field for several lines. If the agent is working, the message joins the running turn, and "Send After This Turn" waits instead. While the thread waits for an approval or an answer, the message always waits and the request stays open.
- `⌘Y` shows an entry in full width, `⌘L` loads older messages, and `⌘B` opens the thread in the browser.
- Links are shown with their address but cannot be clicked, and images are not loaded.
- If sending fails, your text is kept.

## Change or stop a thread

- `⌘E` changes the model, its reasoning, the mode and the access of a thread. While the agent works, some changes only count from the next turn. T3 Code may refuse new access until then, and another provider can be chosen once the agent is done.
- `⌘⇧.` stops the agent. Queued messages wait.

## Pull requests

`⌘⇧P` on a thread shows its pull request, or a list if there are several: checks with failed ones first, reviews, conflicts, the description and the newest comments.

- `↵` opens it in the browser, and `⌘⇧K` lists the checks to open one.
- `⌘⇧M` merges with the method you choose, after a confirmation that names failed checks and missing reviews. Nothing is merged if there are commits you have not seen. Auto-merge works the same way.
- `⌘N` writes a comment, `⌘⇧R` a review. What you typed is kept until it is sent.
- You can also update the branch, switch between draft and ready, close and reopen.
- Only what the host and your rights allow is offered. Stacks, diffs, comments on lines and labels stay in T3 Code.

Paired before this was added? Then you can only read pull requests. Choose "Change Server" in the thread list and pair again with the new command. The old connection can be revoked in T3 Code.

## Settings

"Open Settings" in the thread list leads here. The first choice is the default.

| Setting                | Choices                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation           | Messages and responses share a row, or each has its own                                                                                            |
| Steps                  | Show all, hide successful, hide all, or only final answers. While the agent works, the last one mostly shows the status. Errors always show        |
| Messages While Working | `↵` joins the running turn, or waits in the queue. `⌘⇧↵` does the other. While the thread waits for you, messages always wait                      |
| ↵ on a Thread          | Opens the conversation, the browser or the desktop app. Approvals and questions still open first                                                   |
| Time Format            | System, 12-hour or 24-hour                                                                                                                         |
| Sections               | Working, Snoozed and Settled. Without Working, those threads stand under Active. The others are hidden, also from the search, unless they need you |

The settings apply to this extension only. T3 Code keeps its own.

T3 Code requires each message to name one of its own sources and has none for other clients. Messages from this extension are stored as `web`.

Not possible yet: attachments, and using several servers at once.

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
