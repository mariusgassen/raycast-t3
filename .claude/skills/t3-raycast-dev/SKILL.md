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
- The pairing (token and private key) lives only in Raycast's `LocalStorage`. Never put it in preferences, a cache or a log.
- Send credentials only to the paired origin, after checking its environment ID. Refuse redirects. Require HTTPS except on loopback, private and Tailscale addresses.
- Do not depend on a local T3 Code installation. Never use the client IDs `t3-web` or `t3-mobile`.
- Never write to `~/.t3/userdata` or start a server against it.
- Never approve, answer or send automatically or in the background. Show the full request first.
- Show agent text only through `plain`, `codeBlock` or `formatted` in `src/markdown.ts`.
- Test approvals, answers and messages only in a throwaway project the user named.
- A thread needs the user when `pendingRuntimeRequest` is set. There is no `needsInput` field.
- Use no T3 logos and keep the extension clearly unofficial.
- Run `npm run check` after every change.

## Raycast conventions

- Stay close to T3's web and iOS apps in wording, status, order of information and rules. Check `apps/mobile/src/features/threads/` and `apps/web/src/components/` before inventing a pattern. Use Raycast's own components.
- Show commands, diffs and agent text as Markdown code blocks in a detail view.
- Use `@raycast/utils` for one-off loads. Live data comes from the client's subscription, not from polling.

## Roadmap, not in the current scope

Build these only when asked, each with its own design:

1. Settings of an existing thread: model, reasoning, mode and access. Then pull request actions.
2. `menubar-status`: a count of waiting threads. Raycast runs it at intervals, so it is not live.
3. AI tools with `@thread` mentions.
4. Several servers at once.
5. T3 Connect account sign-in. Blocked until the T3 team provides a client ID. A pairing code already works over a T3 Connect hostname.
