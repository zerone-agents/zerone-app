{
  "targets": [
    {
      "target_name": "preview_scoped_race",
      "sources": ["preview-posix.c"],
      "defines": ["PREVIEW_TEST_HOOK"],
      "cflags": ["-std=c11", "-Wall", "-Wextra"],
      "conditions": [["OS=='linux'", { "defines": ["_GNU_SOURCE"] }]]
    }
  ]
}
