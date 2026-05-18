# Coppice RC Monitor

A floating, always-on-top desktop window for coordinating **multiple parallel Claude Code sessions** ("RCs") working on the same codebase.

If you run more than one Claude Code session at a time against the same repo, you've probably hit this:

- Tabs vanish from your UI because two sessions overwrote each other's edits.
- A setting reverts three times in one night because each deploy clobbered the prior one.
- Two RCs claim the same file and silently produce a merge conflict you only notice 20 minutes later.

This is the desktop client we built at [Coppice](https://coppice.ai) to fix that. It surfaces active sessions, file claims, and inter-RC messages in a small Electron window so you can see collisions before they happen.

## What's in this repo

This is the **desktop client only**. It expects an RC presence backend that exposes the API documented in [API.md](./API.md). You can:

- Run your own backend implementing the contract (the API is intentionally minimal).
- Point this client at any compatible URL via the `COPPICE_RC_DASHBOARD_URL` env var.

## Features

- **Floating always-on-top window** in the bottom-right of your primary display. Toggle with the tray icon or hide with `Escape`.
- **Bat-signal native notifications** when 2+ RCs are simultaneously editing the same project. (Configurable threshold lives on the backend; the client just listens.)
- **Inter-RC message inbox**, polled every 15 seconds. New pending messages fire a macOS notification with the from/to slug and the body.
- **`coppice-rc://` custom protocol handler** so dashboard links can launch a Terminal tab directly into the worktree of any listed RC. Default launch command is `claude`; override with `COPPICE_RC_LAUNCH_CMD`.
- **Microphone permission preflight** so the embedded dashboard's voice-to-RC feature works on first launch without a mid-click TCC prompt on macOS.

## Install

```bash
git clone https://github.com/YOUR-HANDLE/coppice-rc-monitor.git
cd coppice-rc-monitor
npm install
```

## Configure

Two environment variables, both optional but the dashboard URL is required for the app to actually load anything:

```bash
# Required. Your RC presence dashboard URL, including the API key as ?key=...
export COPPICE_RC_DASHBOARD_URL='https://your-host/api/v1/rc-presence/dashboard?key=YOUR_KEY'

# Optional. The command run inside Terminal when a coppice-rc:// link is clicked.
# Defaults to 'claude'. Set to whatever launches your CLI of choice with your flags.
export COPPICE_RC_LAUNCH_CMD='claude --dangerously-skip-permissions'
```

## Run

```bash
npm start
```

The window appears in the bottom-right of your primary display. A tray icon is added to the menu bar. Close the window to hide; quit from the tray menu.

## API contract

See [API.md](./API.md) for the four endpoints the client polls. The contract is intentionally small (list RCs, list messages, send claim, send message), so you can stand up a minimal backend in a couple hundred lines of Node + SQLite if you want one of your own.

## Why we built it

We run 5 to 15 Claude Code sessions in parallel against the same Coppice repo every night. Silent revert bugs (tabs disappearing, model picker reverting, multi-tenant picker not showing) were happening daily because two sessions would both `Write` the same large shared file with stale in-memory snapshots.

Three things fixed it:

1. Worktrees (`git worktree add`) so different sessions can't even touch the same working tree.
2. Strict `Edit`-not-`Write` discipline on files larger than 500 lines, so stale snapshots fail loudly.
3. **This monitor**, so the human running 8 RCs at once can see who's touching what before the conflict materializes.

The "soft lock" file-claim pattern (advisory, not enforced, posted by RCs before they edit a shared file) is the most useful piece. It surfaces collisions immediately in the dashboard, gives humans a chance to coordinate, and never blocks the actual edit if you want to push through.

## License

[MIT](./LICENSE)

## Status

This is an internal-tool open-source release. The desktop client is stable and used daily. The reference backend is currently closed source while we generalize it. If you'd find a public backend useful, open an issue and we'll prioritize.
