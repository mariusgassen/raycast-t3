# Threads for T3 Code

Unofficial [Raycast](https://www.raycast.com) extension for reaching your [T3 Code](https://github.com/pingdotgg/t3code) threads. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

**Status:** early scaffold. The extension can open the desktop app. Thread access is not built yet.

## Commands

| Command      | What it does                                             |
| ------------ | -------------------------------------------------------- |
| Open T3 Code | Opens the T3 Code desktop app or brings it to the front. |

## Requirements

- macOS with Raycast 2
- The T3 Code desktop app
- Node.js 22.22.2 or later for development (`.nvmrc` selects 26, which matches Raycast's runtime)

## Development

```sh
npm install
npm run dev
```

`npm run dev` adds the extension to Raycast and reloads it when you save.

| Script               | Purpose                                                                    |
| -------------------- | -------------------------------------------------------------------------- |
| `npm run check`      | Lint, build and type-check. Run this before committing.                    |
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
