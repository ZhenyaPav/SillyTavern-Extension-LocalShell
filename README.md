# SillyTavern-Extension-LocalShell

SillyTavern frontend extension that registers a `run_shell` function tool backed by [SillyTavern-Plugin-LocalShell](https://github.com/ZhenyaPav/SillyTavern-Plugin-LocalShell) (`bubblewrap`).

## Features
- **Plain-text tool results (zero JSON-escaping token bloat)**: Returns raw `stdout` strings directly so SillyTavern's `ToolManager` skips `JSON.stringify` and preserves real newlines (`\n\n`) without inflating token counts.
- **Per-character `/home/<char>` & group workspaces**: Supports `char-and-shared` (character home + `/shared`), `group-only`, and `char-only` modes.
- **Progressive-disclosure skills (`SKILL.md`)**: Injects a compact `<available_skills>` index into the system prompt; the model reads full skill files on demand via `run_shell`.
- **Visible, KV-cache-stable `bootstrap.sh`**: Optionally runs `/home/<char>/bootstrap.sh` once on the character's first turn in a chat and saves the output as a collapsible `run_shell` tool call in chat history (off by default in group chats).
- **Configurable approval**: Auto-run by default, or toggle a confirmation popup before each command.

## Installation
1. Install the companion server plugin: [SillyTavern-Plugin-LocalShell](https://github.com/ZhenyaPav/SillyTavern-Plugin-LocalShell).
2. In SillyTavern, open **Extensions → Install Extension** and paste:
   ```text
   https://github.com/ZhenyaPav/SillyTavern-Extension-LocalShell
   ```
3. Enable **Function Calling** in your Chat Completion settings, and check **Extensions → Local Shell → Status**.
