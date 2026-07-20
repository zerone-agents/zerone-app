# AskUserQuestion option text selection

## Goal

Allow users to select and copy an AskUserQuestion option's label and description without changing how options are chosen.

## Design

- Keep each option as the existing `Button`, including pointer/click and keyboard selection behavior.
- Apply Tailwind's `select-text` only to the inner label/description wrapper.
- Do not add a cursor utility. The button therefore retains its normal arrow cursor rather than showing a text caret.
- Do not alter option values, selection state, submit behavior, or the separate submit/dismiss controls.

## Validation

- Add a regression test that checks the option text wrapper has `select-text`.
- Verify the wrapper has no `cursor-text` class.
- Run the focused regression test, typecheck, lint, and the full unit suite.
