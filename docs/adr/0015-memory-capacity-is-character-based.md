# Memory capacity is character-based

Memory Injection Sets use fixed character budgets, not token budgets. This makes capacity independent of the selected LLM and avoids runtime tokenizer dependencies; UI usage and admission decisions use the same measurement.
