# Discard legacy Markdown memory on cutover

The SQLite cutover starts with an empty Memory Record store and does not import existing Markdown memory. Legacy Markdown files are deprecated and discarded through a visible, explicit migration step rather than being heuristically parsed into potentially incorrect records.
