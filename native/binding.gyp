{
  "targets": [
    {
      "target_name": "preview_scoped",
      "sources": ["preview-posix.c"],
      "cflags": ["-std=c11", "-Wall", "-Wextra"],
      "conditions": [
        ["OS=='linux'", { "defines": ["_GNU_SOURCE"] }],
        ["OS=='win'", {
          "sources": ["preview-win32.c"],
          "sources!": ["preview-posix.c"],
          "cflags!": ["-std=c11", "-Wall", "-Wextra"]
        }]
      ]
    }
  ]
}
