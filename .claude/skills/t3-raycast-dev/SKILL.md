---
name: t3-raycast-dev
description: Build and maintain this unofficial Raycast extension for T3 Code. Use when changing commands, the T3 protocol client in src/t3, connection or token handling, or when planning later features such as new threads, the menu bar and linked machines.
---

# T3 Code Raycast extension

Read `README.md` and `docs/design.md` first. The design wins where this file is less specific.

## Reference

- T3 Code source: <https://github.com/pingdotgg/t3code>. Read the tag of the installed version, not `main`.
- Contracts: `packages/contracts/src/`. Client handshake: `packages/client-runtime/src/`.
- Remote access and pairing: `docs/user/remote-access.md`.

## Rules

- All T3 protocol code lives in `src/t3/`, without Raycast imports. Validate server data there and tolerate unknown fields and types.
- Tokens stay in memory. Never put them in preferences, `LocalStorage`, a cache or a log.
- Send a token only to a loopback server whose environment ID was verified.
- Never write to `~/.t3/userdata` or start a server against it.
- Never approve automatically or in the background. Show the full command first.
- Test approvals only in a throwaway project the user named.
- A thread needs the user when `pendingRuntimeRequest` is set. There is no `needsInput` field.
- Use no T3 logos and keep the extension clearly unofficial.
- Run `npm run check` after every change.

## Raycast conventions

- Stay close to T3's web and iOS apps in wording, status, order of information and rules. Check `apps/mobile/src/features/threads/` and `apps/web/src/components/` before inventing a pattern. Use Raycast's own components.
- Show commands, diffs and agent text as Markdown code blocks in a detail view.
- Use `@raycast/utils` for one-off loads. Live data comes from the client's subscription, not from polling.

## Roadmap, not in the current scope

Build these only when asked, each with its own design:

1. Replies and answers to questions.
2. `new-thread`: machine, project or worktree, provider and prompt.
3. `menubar-status`: a count of waiting threads. Raycast runs it at intervals, so it is not live.
4. AI tools with `@thread` mentions.
5. `connect-machine`: linked machines over T3 Connect, LAN or Tailscale. This breaks the loopback-only rule, so it needs a new token design first. `t3 status --json` prints local settings and does not issue pairing tokens; `t3 pair` does.
