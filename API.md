# RC Presence API Contract

The Electron client (`main.js`) polls a backend that implements four endpoints. Auth is a shared key passed both as a query string on the dashboard URL (`?key=...`) and as an `x-office-key` header on API requests.

All responses are JSON.

## `GET /api/v1/rc-presence/dashboard?key=...`

HTML page loaded directly into the Electron `BrowserWindow`. Render whatever UI you want. The client only requires that:

- It survives an injected `<style>` block reserving the top 28px for a draggable region.
- It honors `coppice-rc://open?slug=X&cwd=ABSOLUTE_PATH` anchors if you want one-click "open this worktree in Terminal" behavior.
- It tolerates `Escape` (hides the window) and `Cmd/Ctrl+R` (reload) keyboard intercepts.

## `GET /api/v1/rc-presence/list?staleSeconds=600`

Headers: `x-office-key: YOUR_KEY`

Returns the set of currently-heartbeating RCs.

```json
{
  "rcs": [
    {
      "rcId": "string, unique per running session",
      "slug": "string, short human-readable identifier",
      "displayName": "string, optional",
      "coppiceActive": true,
      "coppiceAgeSeconds": 12,
      "lastHeartbeatAt": "2026-05-18T04:30:00Z"
    }
  ]
}
```

The client uses `coppiceActive` + `coppiceAgeSeconds < 600` to count "actively editing" sessions. When 2 or more are active, it fires a native "BAT SIGNAL" notification.

## `GET /api/v1/rc-presence/messages`

Headers: `x-office-key: YOUR_KEY`

Returns inter-RC messages.

```json
{
  "messages": [
    {
      "id": "string, unique",
      "fromSlug": "string",
      "toSlug": "string",
      "toRcId": "string, optional",
      "body": "string",
      "status": "pending | seen | resolved",
      "createdAt": "2026-05-18T04:29:00Z"
    }
  ]
}
```

The client tracks `pending` messages and shows a native notification for each new one not already in its local in-memory set.

## File claims (advisory soft-locks)

Not polled by the desktop client directly, but the dashboard usually displays them. The standard pattern is:

`POST /api/v1/rc-presence/file-claims`

Body:
```json
{
  "rcId": "string",
  "file": "frontend/src/App.jsx",
  "intent": "edit | research | deploy",
  "expiresAt": "2026-05-18T05:00:00Z"
}
```

RCs voluntarily POST a claim before their first `Edit` on a shared file. Other RCs poll and see the claim, then back off or coordinate. The lock is advisory: the backend doesn't enforce, the human running the RCs does.

## Minimal backend

If you want to stand up a backend without the full Coppice plumbing, you only need:

- SQLite tables: `rc_heartbeats`, `rc_messages`, `rc_file_claims`.
- A `POST` endpoint for each RC to send heartbeats (slug, rcId, timestamp, optional `coppiceActive` boolean).
- A `POST` endpoint to send a message from one RC to another.
- The four `GET` endpoints documented above.

About 200 lines of Node + Express + better-sqlite3 will cover it. PRs welcome.
