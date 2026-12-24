# loupe

A jeweller's magnifier for code. Scores how easy your code is to read and change, from 1 to 10. Use it from the terminal, or let Claude use it through MCP.

Your code is never uploaded: every check runs on your machine.

Works with JavaScript, TypeScript, Rust, Python, Go, Java and Lua.

## Install

You need Node 24 and Git.

```sh
npm install
npm link      # adds the `loupe` command
```

To let Claude Code use it:

```sh
claude mcp add --scope user loupe -- node "$PWD/src/server.js"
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

The idea of a Code Health score, the names of several problems and the names of some MCP tools come from [CodeScene](https://codescene.com). The scoring here is written from scratch, and this project isn't connected to CodeScene or endorsed by them.
