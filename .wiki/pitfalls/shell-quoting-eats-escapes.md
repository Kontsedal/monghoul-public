---
title: Do not send backticks or backslashes through the shell
type: pitfall
covers:
  - src/renderer/features/modals/users/__tests__/shellCommand.client.test.ts @1555569fe550
last_verified: 2026-12-22
confidence: high
---

# Do not send backticks or backslashes through the shell

This page is for a person or a coding agent who writes files from a shell script. Text piped through
a shell can change with no error.

| Vehicle | What is lost | How it shows |
|---|---|---|
| `python3 -c "…"` | a pair of backticks and the word between them | a word is blank in the file |
| `bash <<'EOF'` | one of two backslashes | `PARSE_ERROR: Invalid escape sequence` before any test runs |
| `python3 <<'PY'` | one of two backslashes | an escaped newline becomes a real one: `Unterminated string` |

A quoted heredoc is meant to be literal, but some Windows shell setups still eat a backslash. More
escaping levels only move the layer that eats it.

## What to do instead

- Write content with backslashes or backticks with the editor. It passes through no shell.
- To append, use `cat file >> target`, so the content is never a shell argument.
- In generated JavaScript or TypeScript, build the character: `String.fromCharCode(92)` for a
  backslash. A broken escape in a test of escaping makes the file fail to parse, so zero tests run
  and it looks like a tooling fault.
- Read the written line again after you write it.

## An assertion that needs no backslashes

The case "escapes a name that would otherwise break the literal" in `shellCommand.client.test.ts`
proves that a username with a quote and a backslash survives into valid JavaScript. It does not
assert the escaped string. It parses the emitted literal with `JSON.parse` and compares the result
with the input. That is also the better test: it pins the value, and not one spelling of it.
