# loupe

A jeweller's magnifier for code. Scores how easy your code is to read and change, from 1 to 10. Use it from the terminal, or let an AI agent use it.

Your code is never uploaded: every check runs on your machine.

Works with JavaScript, TypeScript, Rust, Python, Go, Java and Lua.

## Install

You need Node 24 or newer, and Git.

```sh
git clone https://github.com/crisecheverria/loupe.git
cd loupe
npm install
npm link      # adds the `loupe` command
```

## Everyday use

| I want to... | Run |
|---|---|
| Check a file | `loupe src/app.ts` |
| Check my work before a commit | `loupe --changed` |
| Check my branch before a pull request | `loupe --branch origin/main` |
| Review someone else's branch | `loupe --pr feature/search` |
| Find what to refactor first | `loupe --hotspots` |
| Find code copied between files | `loupe --duplicates` |
| Find code nothing uses | `loupe --unused` |
| Find circular or forbidden imports | `loupe --architecture` |
| See which worktrees change the same files | `loupe --overlap` |

Checking a file lists the costliest problems first, each with a suggested fix.

Add `--json` for JSON output. `loupe --help` lists every option.

`--changed` and `--branch` fail when a file gets worse or a new file scores below 9. `--pr` fetches the branch and checks it in a temporary folder, so your own files aren't touched.

It looks like this:

```
$ loupe src/checkout.js
src/checkout.js:1: Score 8.95, 412 lines of code
src/checkout.js:1: Long function costs 0.6 in 2 places. Move each step into its own named function...
src/checkout.js:1: Complex function costs 0.45 in 1 place. Move groups of related branches into...
src/checkout.js:88: [Long function] placeOrder: 140 lines of code (limit 70) (-0.36)
...
```

## Use it with an AI agent

**Claude Code**, from the loupe folder:

```sh
claude mcp add --scope user loupe -- node "$PWD/src/server.js"
```

**Other agents that support MCP** start the same local server. Many use a config like this one; check your agent's docs for where it goes:

```json
{
  "mcpServers": {
    "loupe": { "command": "node", "args": ["/path/to/loupe/src/server.js"] }
  }
}
```

**Agents without MCP** can run the command. `loupe --changed --json` is easy for them to read.

Agents don't always check their work on their own, so tell them to in `AGENTS.md`, `CLAUDE.md` or similar:

> Before you finish, run `loupe --changed`. If a file got worse, fix it and run it again.

loupe never uploads your code, but the agent you use may send it to its own AI service.

## What lowers a score

A file starts at 10 and loses points for:

- long, complex or deeply nested functions
- conditions with many `&&` and `||`
- functions with too many parameters
- repeated code, and functions that nearly copy another one
- very long files

Aim for 10. Treat findings as advice: two similar functions can be clearer than one with many options.

## Settings

Optional. Put a `.loupe.json` at the root of the repository you check:

```json
{
  "limits": { "complexity": 12, "functionLoc": 90 },
  "ignore": ["legacy/", "**/*.stories.tsx"],
  "hotspots": { "excludeTests": true },
  "architecture": { "forbidden": [{ "from": "packages/ui/", "to": "packages/app/" }] },
  "unused": { "entries": ["src/worker.ts"] }
}
```

## Development

```sh
npm test
npm run study    # compares our scores with a published CodeScene study
```

The first `npm run study` downloads the study's data to `~/.cache/loupe`.

## Credits

The idea of scoring code this way comes from [CodeScene](https://codescene.com) and its Code Health metric. loupe is a separate project with its own scoring, and isn't connected to CodeScene or endorsed by them. Its scores are not Code Health scores.

It builds on [ESLint](https://eslint.org), [eslint-plugin-sonarjs](https://github.com/SonarSource/SonarJS) and [tree-sitter](https://tree-sitter.github.io).

## License

[MIT](LICENSE)
