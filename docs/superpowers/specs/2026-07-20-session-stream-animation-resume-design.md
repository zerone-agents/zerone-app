# Session Stream Animation Resume Design

## Goal

Prevent an active response from replaying its accumulated text animation when
the user returns to its session, while preserving animation for text that
arrives after the chat view is visible.

## Approach

`ChatView` records whether its first stream snapshot was already active when
the view mounted. That response remains an active stream for controls and
status, but it supplies `animateStreamingText: false` to `MessageList` until
the response finishes. A new response started while the view is mounted still
uses the existing animated Markdown rendering.

The stream session store, WebSocket subscription, and backend event replay are
unchanged. This scopes the behavior to the presentation boundary, where the
replay occurs.

## Testing

Add a focused unit regression test that verifies an existing active snapshot
disables animated text on initial render, and that normal live streaming still
passes the animation flag through to `StreamingMessage`.
