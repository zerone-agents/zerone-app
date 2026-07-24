# SQLite is the memory authority

Memory Records are authoritative in SQLite; `MEMORY.md`, `USER.md`, and workspace Markdown are read-only, human-readable Memory Projections. The UI changes records through revision-aware structured commands rather than editing Markdown. This replaces file-as-database storage so the system can preserve stable identities, revisions, atomic writes, and complete provenance while retaining local, inspectable files.

## Considered Options

- Keep Markdown files authoritative and add locks/metadata.
- Make SQLite authoritative and treat Markdown as read-only projections.

The first option preserves the current file model but cannot reliably provide record identity, conflict detection, or multi-writer consistency. The second has a migration cost but establishes those guarantees.
