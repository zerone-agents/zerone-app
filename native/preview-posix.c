#include <node_api.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#if defined(__APPLE__)
#include <copyfile.h>
#elif defined(__linux__)
#include <sys/xattr.h>
#endif

#ifdef PREVIEW_TEST_HOOK
static int preview_test_pause(const char *marker) {
  if (!getenv("ZERONE_PREVIEW_TEST_PAUSE")) return 0;
  size_t length = strlen(marker);
  char response;
  return write(STDERR_FILENO, marker, length) == (ssize_t)length && read(STDIN_FILENO, &response, 1) == 1 ? 0 : -1;
}
#endif

/* Returns an owned fd. The caller must close it on every path. */
static napi_value open_scoped(napi_env env, napi_callback_info info) {
  napi_value args[4], result;
  void *mode = NULL;
  size_t argc = 4, root_len = 0, path_len = 0, actual = 0;
  uint64_t expected_dev = 0, expected_ino = 0;
  bool lossless = false;
  char *root = NULL, *relative = NULL;
  int fd = -1;
  const char *error = "Invalid scoped file request";

  if (napi_get_cb_info(env, info, &argc, args, NULL, &mode) != napi_ok || argc != 4 ||
      napi_get_value_string_utf8(env, args[0], NULL, 0, &root_len) != napi_ok ||
      napi_get_value_string_utf8(env, args[1], NULL, 0, &path_len) != napi_ok ||
      !root_len || !path_len || root_len > 65535 || path_len > 65535) goto fail;
  root = malloc(root_len + 1);
  relative = malloc(path_len + 1);
  if (!root || !relative) { error = "Out of memory"; goto fail; }
  if (napi_get_value_string_utf8(env, args[0], root, root_len + 1, &actual) != napi_ok || actual != root_len || strlen(root) != root_len ||
      napi_get_value_string_utf8(env, args[1], relative, path_len + 1, &actual) != napi_ok || actual != path_len || strlen(relative) != path_len ||
      root[0] != '/' || relative[0] == '/' || relative[path_len - 1] == '/') goto fail;
  if (napi_get_value_bigint_uint64(env, args[2], &expected_dev, &lossless) != napi_ok || !lossless ||
      napi_get_value_bigint_uint64(env, args[3], &expected_ino, &lossless) != napi_ok || !lossless) goto fail;

  fd = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) { error = "Unable to open authorized root"; goto fail; }
  struct stat st;
  if (fstat(fd, &st) || !S_ISDIR(st.st_mode) || (uint64_t)st.st_dev != expected_dev || (uint64_t)st.st_ino != expected_ino) {
    error = "Authorized root changed"; goto fail;
  }
#ifdef PREVIEW_TEST_HOOK
  if (preview_test_pause("ROOT\n")) { error = "Test synchronization failed"; goto fail; }
#endif

  char *part = relative;
  while (part && *part) {
    char *separator = strchr(part, '/');
    if (separator) *separator = '\0';
    if (!*part || !strcmp(part, ".") || !strcmp(part, "..")) { error = "Unsafe path component"; goto fail; }
    int flags = (separator || !mode ? O_RDONLY : O_RDWR) | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | (separator ? O_DIRECTORY : 0);
    int child = openat(fd, part, flags);
    if (child < 0) { error = "Unable to open scoped file"; goto fail; }
    close(fd);
    fd = child;
#ifdef PREVIEW_TEST_HOOK
    if (separator && preview_test_pause("DIR\n")) { error = "Test synchronization failed"; goto fail; }
#endif
    part = separator ? separator + 1 : NULL;
  }
  if (fstat(fd, &st) || !S_ISREG(st.st_mode)) { error = "Not a regular file"; goto fail; }
  if (napi_create_int32(env, fd, &result) != napi_ok) { error = "Unable to return file handle"; goto fail; }
  free(root);
  free(relative);
  return result;

fail:
  if (fd >= 0) close(fd);
  free(root);
  free(relative);
  napi_throw_error(env, NULL, error);
  return NULL;
}

/* Copy metadata between already opened regular files; fail rather than drop it. */
static napi_value copy_metadata(napi_env env, napi_callback_info info) {
  napi_value args[2], result;
  size_t argc = 2;
  int32_t source, destination;
  struct stat src, dst;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 2 ||
      napi_get_value_int32(env, args[0], &source) != napi_ok ||
      napi_get_value_int32(env, args[1], &destination) != napi_ok ||
      fstat(source, &src) || fstat(destination, &dst) || !S_ISREG(src.st_mode) || !S_ISREG(dst.st_mode)) {
    napi_throw_error(env, NULL, "Invalid metadata file handles"); return NULL;
  }
#if defined(__APPLE__)
  if (fcopyfile(source, destination, NULL, COPYFILE_METADATA)) {
    napi_throw_error(env, NULL, "Unable to preserve file metadata"); return NULL;
  }
#elif defined(__linux__)
  if ((src.st_uid != dst.st_uid || src.st_gid != dst.st_gid) && fchown(destination, src.st_uid, src.st_gid)) {
    napi_throw_error(env, NULL, "Unable to preserve file ownership"); return NULL;
  }
  if (fchmod(destination, src.st_mode & 07777)) {
    napi_throw_error(env, NULL, "Unable to preserve file mode"); return NULL;
  }
  ssize_t names_length = flistxattr(source, NULL, 0);
  if (names_length < 0 || names_length > 1048576) {
    napi_throw_error(env, NULL, "Unable to list file attributes"); return NULL;
  }
  if (names_length > 0) {
    char *names = malloc((size_t)names_length);
    if (!names || flistxattr(source, names, (size_t)names_length) != names_length) {
      free(names); napi_throw_error(env, NULL, "Unable to read file attributes"); return NULL;
    }
    for (ssize_t offset = 0; offset < names_length;) {
      size_t length = strnlen(names + offset, (size_t)(names_length - offset));
      if (!length || offset + (ssize_t)length >= names_length) {
        free(names); napi_throw_error(env, NULL, "Invalid file attribute list"); return NULL;
      }
      const char *name = names + offset;
      ssize_t value_length = fgetxattr(source, name, NULL, 0);
      if (value_length < 0 || value_length > 1048576) {
        free(names); napi_throw_error(env, NULL, "Unable to size file attribute"); return NULL;
      }
      void *value = malloc(value_length ? (size_t)value_length : 1);
      if (!value || fgetxattr(source, name, value, (size_t)value_length) != value_length ||
          fsetxattr(destination, name, value, (size_t)value_length, 0)) {
        free(value); free(names); napi_throw_error(env, NULL, "Unable to preserve file attribute"); return NULL;
      }
      free(value);
      offset += (ssize_t)length + 1;
    }
    free(names);
  }
#else
  napi_throw_error(env, NULL, "File metadata preservation is unsupported"); return NULL;
#endif
  if (napi_get_undefined(env, &result) != napi_ok) return NULL;
  return result;
}

/* Keep a directory handle for all staging operations so path swaps cannot redirect them. */
static napi_value open_scoped_directory(napi_env env, napi_callback_info info) {
  napi_value args[4], result;
  size_t argc = 4, root_len = 0, path_len = 0, actual = 0;
  uint64_t device, inode;
  bool lossless;
  char *root = NULL, *relative = NULL;
  int fd = -1;
  struct stat st;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 4 ||
      napi_get_value_string_utf8(env, args[0], NULL, 0, &root_len) != napi_ok ||
      napi_get_value_string_utf8(env, args[1], NULL, 0, &path_len) != napi_ok ||
      !root_len || root_len > 65535 || path_len > 65535 ||
      napi_get_value_bigint_uint64(env, args[2], &device, &lossless) != napi_ok || !lossless ||
      napi_get_value_bigint_uint64(env, args[3], &inode, &lossless) != napi_ok || !lossless) goto fail;
  root = malloc(root_len + 1); relative = malloc(path_len + 1);
  if (!root || !relative ||
      napi_get_value_string_utf8(env, args[0], root, root_len + 1, &actual) != napi_ok || actual != root_len || strlen(root) != root_len ||
      napi_get_value_string_utf8(env, args[1], relative, path_len + 1, &actual) != napi_ok || actual != path_len || strlen(relative) != path_len ||
      root[0] != '/' || (path_len && (relative[0] == '/' || relative[path_len - 1] == '/'))) goto fail;
  fd = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0 || fstat(fd, &st) || !S_ISDIR(st.st_mode) || (uint64_t)st.st_dev != device || (uint64_t)st.st_ino != inode) goto fail;
  char *part = relative;
  while (*part) {
    char *separator = strchr(part, '/');
    if (separator) *separator = '\0';
    if (!*part || !strcmp(part, ".") || !strcmp(part, "..")) goto fail;
    int child = openat(fd, part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (child < 0) goto fail;
    close(fd); fd = child;
    if (!separator) break;
    part = separator + 1;
  }
  if (napi_create_int32(env, fd, &result) != napi_ok) goto fail;
  free(root); free(relative); return result;
fail:
  if (fd >= 0) close(fd);
  free(root); free(relative);
  napi_throw_error(env, NULL, "Unable to open scoped directory"); return NULL;
}

static bool child_name(napi_env env, napi_value value, char *name, size_t capacity) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, name, capacity, &length) != napi_ok ||
      !length || length >= capacity - 1 || strlen(name) != length || strchr(name, '/') ||
      !strcmp(name, ".") || !strcmp(name, "..")) return false;
  return true;
}

static bool staging_name(const char *name) {
  const char *prefix = ".zerone-preview-";
  if (strncmp(name, prefix, strlen(prefix))) return false;
  name += strlen(prefix);
  if (strlen(name) != 32) return false;
  for (; *name; name++) if (!((*name >= '0' && *name <= '9') || (*name >= 'a' && *name <= 'f'))) return false;
  return true;
}

/* mode 0 opens an existing file; mode 1 creates a private staging file. */
static napi_value open_child(napi_env env, napi_callback_info info) {
  napi_value args[3], result;
  size_t argc = 3;
  int32_t directory, mode;
  char name[256];
  struct stat st;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 3 ||
      napi_get_value_int32(env, args[0], &directory) != napi_ok ||
      !child_name(env, args[1], name, sizeof(name)) || napi_get_value_int32(env, args[2], &mode) != napi_ok ||
      (mode != 0 && mode != 1) || (mode == 1 && !staging_name(name))) goto fail;
  int fd = openat(directory, name, (mode ? O_RDWR | O_CREAT | O_EXCL : O_RDONLY) | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0600);
  if (fd < 0) goto fail;
  if (fstat(fd, &st) || !S_ISREG(st.st_mode) || napi_create_int32(env, fd, &result) != napi_ok) { close(fd); goto fail; }
  return result;
fail:
  napi_throw_error(env, NULL, "Unable to open scoped child"); return NULL;
}

/* The caller must compare target identity and contents before replacement. */
static napi_value replace_child(napi_env env, napi_callback_info info) {
  napi_value args[5], result;
  size_t argc = 5;
  int32_t directory, staged_fd, target_fd;
  char staged[256], target[256];
  struct stat staged_path, staged_handle, target_path, target_handle;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 5 ||
      napi_get_value_int32(env, args[0], &directory) != napi_ok ||
      !child_name(env, args[1], staged, sizeof(staged)) || !staging_name(staged) ||
      !child_name(env, args[2], target, sizeof(target)) ||
      napi_get_value_int32(env, args[3], &staged_fd) != napi_ok || napi_get_value_int32(env, args[4], &target_fd) != napi_ok ||
      fstat(staged_fd, &staged_handle) || fstat(target_fd, &target_handle) ||
      fstatat(directory, staged, &staged_path, AT_SYMLINK_NOFOLLOW) || fstatat(directory, target, &target_path, AT_SYMLINK_NOFOLLOW) ||
      !S_ISREG(staged_path.st_mode) || !S_ISREG(target_path.st_mode) ||
      staged_path.st_dev != staged_handle.st_dev || staged_path.st_ino != staged_handle.st_ino ||
      target_path.st_dev != target_handle.st_dev || target_path.st_ino != target_handle.st_ino) {
    napi_throw_error(env, "SCOPED_FILE_CHANGED", "Scoped file changed before replacement"); return NULL;
  }
  if (renameat(directory, staged, directory, target)) {
    napi_throw_error(env, NULL, "Unable to replace scoped file"); return NULL;
  }
  napi_get_undefined(env, &result); return result;
}

static napi_value remove_staged_child(napi_env env, napi_callback_info info) {
  napi_value args[2], result;
  size_t argc = 2;
  int32_t directory;
  char name[256];
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 2 ||
      napi_get_value_int32(env, args[0], &directory) != napi_ok ||
      !child_name(env, args[1], name, sizeof(name)) || !staging_name(name) || unlinkat(directory, name, 0)) {
    napi_throw_error(env, NULL, "Unable to remove staged file"); return NULL;
  }
  napi_get_undefined(env, &result); return result;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_value function;
  if (napi_create_function(env, "openScoped", NAPI_AUTO_LENGTH, open_scoped, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "openScoped", function) != napi_ok) {
    napi_throw_error(env, NULL, "Unable to initialize scoped file access");
    return NULL;
  }
  if (napi_create_function(env, "openScopedWrite", NAPI_AUTO_LENGTH, open_scoped, (void *)1, &function) != napi_ok ||
      napi_set_named_property(env, exports, "openScopedWrite", function) != napi_ok) {
    napi_throw_error(env, NULL, "Unable to initialize scoped file writing");
    return NULL;
  }
  if (napi_create_function(env, "copyMetadata", NAPI_AUTO_LENGTH, copy_metadata, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "copyMetadata", function) != napi_ok) {
    napi_throw_error(env, NULL, "Unable to initialize metadata preservation"); return NULL;
  }
  if (napi_create_function(env, "openScopedDirectory", NAPI_AUTO_LENGTH, open_scoped_directory, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "openScopedDirectory", function) != napi_ok ||
      napi_create_function(env, "openChild", NAPI_AUTO_LENGTH, open_child, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "openChild", function) != napi_ok ||
      napi_create_function(env, "replaceChild", NAPI_AUTO_LENGTH, replace_child, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "replaceChild", function) != napi_ok ||
      napi_create_function(env, "removeStagedChild", NAPI_AUTO_LENGTH, remove_staged_child, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "removeStagedChild", function) != napi_ok) {
    napi_throw_error(env, NULL, "Unable to initialize scoped staging"); return NULL;
  }
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
