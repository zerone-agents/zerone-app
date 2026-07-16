# Remote Agent Default Design

## Goal

Make the remote Agent catalog the single source of truth for the Agent selector's
name, icon, default choice, and persisted session ID.

## Problem

The selector currently hides the remote `general` Agent and injects a local
`null` choice labelled "易万助手". New chats also map an empty selection to the
hard-coded `general` ID. Therefore a remote default such as "办公助手" can be
selected and executed while the popup offers a different local default label.

## Behavior

- The selector renders every activated remote Agent, including `general`.
- It does not render a locally named "易万助手" default row.
- A remote Agent with `isDefault: true` is the default option shown in the
  selector and selected for a new chat.
- New sessions persist the remote default Agent's real ID.
- Existing sessions whose stored Agent ID is empty or `general` retain their
  historical behavior but display the matching remote Agent when it exists.
- If the catalog is unavailable or no remote default is provided, the selector
  uses a neutral "Default Agent" loading fallback and does not persist a local
  synthetic Agent ID.

## Scope

- Update Agent selection resolution in the chat composer and new-chat page.
- Remove the selector's hard-coded Yiwan default presentation.
- Add focused unit coverage for default-Agent resolution and selector source
  constraints.

## Non-goals

- Change the remote Agent API, agent activation workflow, or database schema.
- Rewrite historical session Agent IDs in the database.
