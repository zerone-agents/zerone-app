{
  "conditions": [
    ["OS=='mac' and dev_web_auth==1", {
      "targets": [{
        "target_name": "dev_web_auth",
        "sources": ["dev-web-auth.m"],
        "xcode_settings": {
          "CLANG_ENABLE_OBJC_ARC": "YES",
          "MACOSX_DEPLOYMENT_TARGET": "11.0"
        },
        "libraries": ["-framework AppKit", "-framework AuthenticationServices"]
      }]
    }]
  ],
  "variables": { "dev_web_auth%": 0 },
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
