# Workspace identity is canonical-path scoped

A Workspace Identity is derived from its canonical absolute directory path. Moving or cloning a directory creates a different workspace and does not transfer or associate its memory, because isolation is more important than automatically preserving project continuity across ambiguous filesystem changes.
