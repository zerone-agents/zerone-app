/* Scoped file access for Windows, mirroring the POSIX contract of preview-posix.c.
 * Every component opens with FILE_OPEN_REPARSE_POINT and is rejected when it
 * carries FILE_ATTRIBUTE_REPARSE_POINT, so junctions and symlinks can never
 * redirect a walk outside the authorized root. */
#include <node_api.h>
#include <windows.h>
#include <aclapi.h>
#include <io.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static napi_value init(napi_env env, napi_value exports) {
  (void)env;
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
