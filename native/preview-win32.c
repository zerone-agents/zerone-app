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
#include <wchar.h>

/* ---- NT plumbing (dynamic; no extra link dependencies) ---- */

typedef LONG NTSTATUS;
#define NT_SUCCESS(s) ((NTSTATUS)(s) >= 0)

typedef struct _UNICODE_STRING_L {
  USHORT Length;
  USHORT MaximumLength;
  PWSTR Buffer;
} UNICODE_STRING_L;

typedef struct _OBJECT_ATTRIBUTES_L {
  ULONG Length;
  HANDLE RootDirectory;
  UNICODE_STRING_L *ObjectName;
  ULONG Attributes;
  PVOID SecurityDescriptor;
  PVOID SecurityQualityOfService;
} OBJECT_ATTRIBUTES_L;

typedef struct _IO_STATUS_BLOCK_L {
  union { NTSTATUS Status; PVOID Pointer; } Status;
  ULONG_PTR Information;
} IO_STATUS_BLOCK_L;

typedef NTSTATUS (NTAPI *PNtCreateFile)(PHANDLE, ACCESS_MASK, OBJECT_ATTRIBUTES_L *, IO_STATUS_BLOCK_L *,
                                        PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);
typedef NTSTATUS (NTAPI *PNtSetInformationFile)(HANDLE, IO_STATUS_BLOCK_L *, PVOID, ULONG, ULONG);
typedef NTSTATUS (NTAPI *PNtQueryInformationFile)(HANDLE, IO_STATUS_BLOCK_L *, PVOID, ULONG, ULONG);

static PNtCreateFile nt_create_file;
static PNtSetInformationFile nt_set_information_file;
static PNtQueryInformationFile nt_query_information_file;
static int nt_loaded;

static int nt_init(void) {
  if (nt_loaded) return nt_create_file && nt_set_information_file && nt_query_information_file ? 0 : -1;
  nt_loaded = 1;
  HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
  if (!ntdll) return -1;
  nt_create_file = (PNtCreateFile)(void *)GetProcAddress(ntdll, "NtCreateFile");
  nt_set_information_file = (PNtSetInformationFile)(void *)GetProcAddress(ntdll, "NtSetInformationFile");
  nt_query_information_file = (PNtQueryInformationFile)(void *)GetProcAddress(ntdll, "NtQueryInformationFile");
  return nt_create_file && nt_set_information_file && nt_query_information_file ? 0 : -1;
}

#define FILE_DIRECTORY_FILE_L          0x00000001
#define FILE_SYNCHRONOUS_IO_NONALERT_L 0x00000020
#define FILE_OPEN_REPARSE_POINT_L      0x00200000
#define FILE_OPEN_L                    1
#define FILE_CREATE_L                  2
#define OBJ_CASE_INSENSITIVE_L         0x00000040L

#define INIT_OBJECT_ATTRIBUTES(p, n, a, r, s) do { \
  (p)->Length = sizeof(OBJECT_ATTRIBUTES_L);       \
  (p)->RootDirectory = (r);                        \
  (p)->ObjectName = (n);                           \
  (p)->Attributes = (a);                           \
  (p)->SecurityDescriptor = (s);                   \
  (p)->SecurityQualityOfService = NULL;            \
} while (0)

typedef struct _FILE_RENAME_INFORMATION_L {
  union { BOOLEAN ReplaceIfExists; ULONG Flags; } Flags;
  HANDLE RootDirectory;
  ULONG FileNameLength;
  WCHAR FileName[1];
} FILE_RENAME_INFORMATION_L;

/* These information-class structures live in winternl.h in the SDK; declare
 * local equivalents instead of pulling in winternl.h. */
typedef struct _FILE_ATTRIBUTE_TAG_INFORMATION_L {
  ULONG FileAttributes;
  ULONG ReparseTag;
} FILE_ATTRIBUTE_TAG_INFORMATION_L;

typedef struct _FILE_STANDARD_INFORMATION_L {
  LARGE_INTEGER AllocationSize;
  LARGE_INTEGER EndOfFile;
  ULONG NumberOfLinks;
  BOOLEAN DeletePending;
  BOOLEAN Directory;
} FILE_STANDARD_INFORMATION_L;

typedef struct _FILE_BASIC_INFORMATION_L {
  LARGE_INTEGER CreationTime;
  LARGE_INTEGER LastAccessTime;
  LARGE_INTEGER LastWriteTime;
  LARGE_INTEGER ChangeTime;
  ULONG FileAttributes;
} FILE_BASIC_INFORMATION_L;

#define FileRenameInformationExClass      65
#define FileDispositionInformationExClass 64
#define FILE_RENAME_FLAG_REPLACE_IF_EXISTS_L         0x00000001
#define FILE_RENAME_FLAG_POSIX_SEMANTICS_L           0x00000002
#define FILE_RENAME_FLAG_IGNORE_READONLY_ATTRIBUTE_L 0x00000080
#define FILE_DISPOSITION_FLAG_DELETE_L               0x00000001
#define FILE_DISPOSITION_FLAG_POSIX_SEMANTICS_L      0x00000002

#ifdef PREVIEW_TEST_HOOK
static int preview_test_pause(const char *marker) {
  if (!getenv("ZERONE_PREVIEW_TEST_PAUSE")) return 0;
  size_t length = strlen(marker);
  char response;
  return _write(2, marker, (unsigned)length) == (int)length && _read(0, &response, 1) == 1 ? 0 : -1;
}
#endif

/* ---- Shared helpers ---- */

#define MAX_PATH_BYTES 65535   /* root and relative, UTF-8, mirroring preview-posix.c */
#define MAX_COMPONENT_UNITS 255 /* NTFS per-component limit in UTF-16 units */

static void throw_error(napi_env env, const char *message) {
  napi_throw_error(env, NULL, message);
}

static int utf8_to_utf16(const char *input, size_t length, wchar_t **out, size_t *out_units) {
  if (!input || !length || length > MAX_PATH_BYTES) return -1;
  int units = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input, (int)length, NULL, 0);
  if (units <= 0 || (size_t)units > 32767) return -1;
  wchar_t *buffer = (wchar_t *)malloc(sizeof(wchar_t) * (size_t)units);
  if (!buffer) return -1;
  if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, input, (int)length, buffer, units) != units) {
    free(buffer);
    return -1;
  }
  *out = buffer;
  *out_units = (size_t)units;
  return 0;
}

static int is_reserved_component(const wchar_t *name, size_t units) {
  static const wchar_t *const names[] = {
    L"CON", L"PRN", L"AUX", L"NUL",
    L"COM0", L"COM1", L"COM2", L"COM3", L"COM4", L"COM5", L"COM6", L"COM7", L"COM8", L"COM9",
    L"LPT0", L"LPT1", L"LPT2", L"LPT3", L"LPT4", L"LPT5", L"LPT6", L"LPT7", L"LPT8", L"LPT9",
    L"COM\x00B9", L"COM\x00B2", L"COM\x00B3", L"LPT\x00B9", L"LPT\x00B2", L"LPT\x00B3",
  };
  if (units == 0 || units > 5) return 0;
  for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
    const wchar_t *candidate = names[i];
    size_t j = 0;
    for (; j < units; j++) {
      wchar_t upper = name[j];
      if (upper >= L'a' && upper <= L'z') upper = upper - L'a' + L'A';
      if (upper != candidate[j]) break;
    }
    if (j == units && candidate[j] == L'\0') return 1;
  }
  return 0;
}

/* Mirrors child_name() in preview-posix.c plus Windows-specific hazards. */
static int valid_component(const wchar_t *name, size_t units) {
  if (units == 0 || units > MAX_COMPONENT_UNITS) return 0;
  if (wcscmp(name, L".") == 0 || wcscmp(name, L"..") == 0) return 0;
  for (size_t i = 0; i < units; i++) {
    wchar_t c = name[i];
    if (c < 0x20 || c == L'"' || c == L'*' || c == L'<' || c == L'>' || c == L'?' || c == L'|' || c == L':') return 0;
  }
  if (name[units - 1] == L'.' || name[units - 1] == L' ') return 0;
  if (is_reserved_component(name, units)) return 0;
  return 1;
}

/* Builds an NT absolute path: C:\x -> \??\C:\x ; \\srv\share -> \??\UNC\srv\share . */
static int build_root_ntpath(const wchar_t *root, size_t units, wchar_t **out, size_t *out_units) {
  if (units == 0 || units > 32760) return -1;
  if (root[0] == L'\\' && root[1] == L'\\' && root[2] == L'?' && root[3] == L'\\') return -1; /* non-canonical \\?\ form */
  const wchar_t *suffix;
  size_t prefix_units;
  if (root[0] == L'\\' && root[1] == L'\\') {
    if (units < 3) return -1;
    suffix = root + 2;
    prefix_units = 8; /* \??\UNC\ */
  } else {
    if (units < 3) return -1;
    wchar_t drive = root[0];
    if (!((drive >= L'A' && drive <= L'Z') || (drive >= L'a' && drive <= L'z')) || root[1] != L':') return -1;
    if (root[2] != L'\\' && root[2] != L'/') return -1;
    suffix = root;
    prefix_units = 4; /* \??\ */
  }
  size_t total = prefix_units + units + 1;
  wchar_t *buffer = (wchar_t *)malloc(sizeof(wchar_t) * total);
  if (!buffer) return -1;
  if (prefix_units == 8) {
    memcpy(buffer, L"\\??\\UNC\\", sizeof(wchar_t) * 8);
    memcpy(buffer + 8, suffix, sizeof(wchar_t) * (units - 2));
    buffer[8 + units - 2] = L'\0';
  } else {
    memcpy(buffer, L"\\??\\", sizeof(wchar_t) * 4);
    memcpy(buffer + 4, suffix, sizeof(wchar_t) * units);
    buffer[4 + units] = L'\0';
  }
  for (size_t i = 0; buffer[i]; i++) if (buffer[i] == L'/') buffer[i] = L'\\';
  *out = buffer;
  *out_units = prefix_units == 8 ? 8 + units - 2 : 4 + units;
  return 0;
}

/* dev/ino from the same source libuv uses for fs.stat({bigint:true}): FileIdInfo
 * first (ReFS-safe, 128-bit id truncated to low 64), BY_HANDLE fallback (NTFS). */
static int query_identity(HANDLE handle, uint64_t *device, uint64_t *inode) {
  FILE_ID_INFO file_id;
  if (GetFileInformationByHandleEx(handle, FileIdInfo, &file_id, sizeof(file_id))) {
    /* VolumeSerialNumber is a ULONGLONG but only the low DWORD is written by
     * the kernel; truncate like libuv does so dev matches fs.stat({bigint:true}).
     * FileId is 128-bit; the low 64 bits are what libuv exposes as ino. */
    *device = (uint64_t)(DWORD)file_id.VolumeSerialNumber;
    memcpy(inode, file_id.FileId.Identifier, sizeof(uint64_t));
    return 0;
  }
  BY_HANDLE_FILE_INFORMATION info;
  if (!GetFileInformationByHandle(handle, &info)) return -1;
  *device = (uint64_t)info.dwVolumeSerialNumber;
  *inode = ((uint64_t)info.nFileIndexHigh << 32) | (uint64_t)info.nFileIndexLow;
  return 0;
}

/* Full 128-bit identity (volume serial + FileId) for binding opened streams to
 * their trusted file object; empirically stream handles report the parent file's
 * FileIdInfo on NTFS. Anything else (ReFS stream ids, query failure) is treated
 * as unbindable and fails closed. */
typedef struct { uint64_t volume; BYTE id[16]; } file_id_key;

static int query_full_id(HANDLE handle, file_id_key *out) {
  FILE_ID_INFO info;
  if (!GetFileInformationByHandleEx(handle, FileIdInfo, &info, sizeof(info))) return -1;
  out->volume = (uint64_t)info.VolumeSerialNumber;
  memcpy(out->id, info.FileId.Identifier, sizeof(out->id));
  return 0;
}

static int full_id_matches(const file_id_key *left, const file_id_key *right) {
  return left->volume == right->volume && memcmp(left->id, right->id, sizeof(left->id)) == 0;
}

static int reject_reparse(HANDLE handle) {
  FILE_ATTRIBUTE_TAG_INFORMATION_L tag;
  if (!GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &tag, sizeof(tag))) return -1;
  return (tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ? -1 : 0;
}

static int query_is_directory(HANDLE handle, int *is_directory) {
  FILE_STANDARD_INFORMATION_L standard;
  if (!GetFileInformationByHandleEx(handle, FileStandardInfo, &standard, sizeof(standard))) return -1;
  *is_directory = standard.Directory ? 1 : 0;
  return 0;
}

/* Bridge a kernel handle into a CRT fd so Node's fs.read/fstat/close work unchanged. */
static int handle_to_fd(HANDLE handle, int writable) {
  int fd = _open_osfhandle((intptr_t)handle, (writable ? _O_RDWR : _O_RDONLY) | _O_BINARY);
  if (fd < 0) {
    CloseHandle(handle);
    return -1;
  }
  return fd;
}

static HANDLE open_by_ntpath(const wchar_t *ntpath, size_t units, int want_directory) {
  UNICODE_STRING_L name;
  name.Buffer = (PWSTR)ntpath;
  name.Length = (USHORT)(units * sizeof(wchar_t));
  name.MaximumLength = name.Length;
  OBJECT_ATTRIBUTES_L attributes;
  INIT_OBJECT_ATTRIBUTES(&attributes, &name, OBJ_CASE_INSENSITIVE_L, NULL, NULL);
  IO_STATUS_BLOCK_L status_block;
  HANDLE handle = NULL;
  ACCESS_MASK access = GENERIC_READ | GENERIC_EXECUTE | SYNCHRONIZE;
  NTSTATUS status = nt_create_file(&handle, access, &attributes, &status_block, NULL, 0,
                                   FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, FILE_OPEN_L,
                                   FILE_OPEN_REPARSE_POINT_L | FILE_SYNCHRONOUS_IO_NONALERT_L | (want_directory ? FILE_DIRECTORY_FILE_L : 0),
                                   NULL, 0);
  return NT_SUCCESS(status) ? handle : NULL;
}

static HANDLE open_child_by_name(HANDLE parent, const wchar_t *name, size_t units, int want_directory,
                                 ACCESS_MASK extra_access, ULONG disposition, SECURITY_DESCRIPTOR *security_descriptor) {
  UNICODE_STRING_L child;
  child.Buffer = (PWSTR)name;
  child.Length = (USHORT)(units * sizeof(wchar_t));
  child.MaximumLength = child.Length;
  OBJECT_ATTRIBUTES_L attributes;
  INIT_OBJECT_ATTRIBUTES(&attributes, &child, OBJ_CASE_INSENSITIVE_L, parent, security_descriptor);
  IO_STATUS_BLOCK_L status_block;
  HANDLE handle = NULL;
  ACCESS_MASK access = GENERIC_READ | SYNCHRONIZE | extra_access;
  NTSTATUS status = nt_create_file(&handle, access, &attributes, &status_block, NULL, 0,
                                   FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, disposition,
                                   FILE_OPEN_REPARSE_POINT_L | FILE_SYNCHRONOUS_IO_NONALERT_L | (want_directory ? FILE_DIRECTORY_FILE_L : 0),
                                   NULL, 0);
  return NT_SUCCESS(status) ? handle : NULL;
}

/* ---- openRootHandle ---- */

/* Anchoring helper: open a root directory with reparse rejection, no identity expectation. */
static napi_value open_root_handle(napi_env env, napi_callback_info info) {
  napi_value args[1], result;
  size_t argc = 1, root_len = 0, actual = 0;
  char *root = NULL;
  wchar_t *wide = NULL, *ntpath = NULL;
  size_t wide_units = 0, nt_units = 0;
  HANDLE handle = NULL;
  int is_directory = 0;
  if (nt_init() != 0) { throw_error(env, "Unable to initialize scoped file access"); return NULL; }
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 1 ||
      napi_get_value_string_utf8(env, args[0], NULL, 0, &root_len) != napi_ok || !root_len || root_len > MAX_PATH_BYTES) {
    throw_error(env, "Invalid scoped root request"); return NULL;
  }
  root = (char *)malloc(root_len + 1);
  if (!root ||
      napi_get_value_string_utf8(env, args[0], root, root_len + 1, &actual) != napi_ok || actual != root_len ||
      utf8_to_utf16(root, root_len, &wide, &wide_units) != 0 ||
      build_root_ntpath(wide, wide_units, &ntpath, &nt_units) != 0) {
    free(root); free(wide); free(ntpath);
    throw_error(env, "Invalid scoped root request"); return NULL;
  }
  handle = open_by_ntpath(ntpath, nt_units, 1);
  if (!handle || reject_reparse(handle) != 0 || query_is_directory(handle, &is_directory) != 0 || !is_directory) {
    if (handle) CloseHandle(handle);
    free(root); free(wide); free(ntpath);
    throw_error(env, "Unable to open authorized root"); return NULL;
  }
  int fd = handle_to_fd(handle, 0);
  free(root); free(wide); free(ntpath);
  if (fd < 0) { throw_error(env, "Unable to return file handle"); return NULL; }
  if (napi_create_int32(env, fd, &result) != napi_ok) { _close(fd); return NULL; }
  return result;
}

/* ---- openScoped / openScopedWrite ---- */

/* Walks `relative` beneath an already-verified root handle. Every component
 * (including the final one) opens with FILE_OPEN_REPARSE_POINT and is rejected
 * when it is a reparse point; intermediates must be directories. `relative` is
 * mutated transiently (NUL-splitting) and must not be reused by the caller. */
static int walk_relative(HANDLE root, wchar_t *relative, size_t units, int write_final,
                         HANDLE *out_final, const char **error) {
  HANDLE current = root;
  int owns_current = 0;
  size_t index = 0;
  while (index < units) {
    size_t end = index;
    while (end < units && relative[end] != L'\\' && relative[end] != L'/') end++;
    size_t length = end - index;
    wchar_t saved = relative[end];
    relative[end] = L'\0';
    wchar_t *component = relative + index;
    int bad = length == 0 || length > MAX_COMPONENT_UNITS ||
              wcscmp(component, L".") == 0 || wcscmp(component, L"..") == 0 ||
              !valid_component(component, length);
    relative[end] = saved;
    if (bad) { *error = "Unsafe path component"; goto fail; }
    int has_more = end < units;
    /* WRITE_DAC | WRITE_OWNER are required by SetSecurityInfo in copyMetadata;
     * GENERIC_WRITE alone does not include them. */
    HANDLE child = open_child_by_name(current, component, length, has_more,
                                      has_more ? 0 : (write_final ? (GENERIC_WRITE | DELETE | WRITE_DAC | WRITE_OWNER) : 0),
                                      FILE_OPEN_L, NULL);
    if (!child) { *error = "Unable to open scoped file"; goto fail; }
    if (reject_reparse(child) != 0) { CloseHandle(child); *error = "Unable to open scoped file"; goto fail; }
    int is_directory = 0;
    if (query_is_directory(child, &is_directory) != 0) { CloseHandle(child); *error = "Unable to open scoped file"; goto fail; }
    if (has_more) {
      if (!is_directory) { CloseHandle(child); *error = "Unable to open scoped file"; goto fail; }
      if (owns_current) CloseHandle(current);
      current = child;
      owns_current = 1;
#ifdef PREVIEW_TEST_HOOK
      if (preview_test_pause("DIR\n") != 0) { *error = "Test synchronization failed"; goto fail; }
#endif
    } else {
      if (is_directory) { CloseHandle(child); *error = "Not a regular file"; goto fail; }
      *out_final = child;
      /* Close the parent directory handle on success too, so only the final
       * file handle remains open (mirrors the POSIX close(fd) descent). */
      if (owns_current) CloseHandle(current);
      return 0;
    }
    index = end + 1;
  }
  *error = "Unsafe path component";
fail:
  if (owns_current) CloseHandle(current);
  return -1;
}

static napi_value open_scoped(napi_env env, napi_callback_info info) {
  napi_value args[4], result;
  void *mode = NULL;
  size_t argc = 4, root_len = 0, path_len = 0, actual = 0;
  uint64_t expected_dev = 0, expected_ino = 0, device = 0, inode = 0;
  bool lossless = false;
  char *root = NULL, *relative = NULL;
  wchar_t *root_wide = NULL, *ntpath = NULL, *relative_wide = NULL;
  size_t root_units = 0, nt_units = 0, relative_units = 0;
  HANDLE handle = NULL;
  const char *error = "Invalid scoped file request";
  int is_directory = 0;
  if (nt_init() != 0) { throw_error(env, "Unable to initialize scoped file access"); return NULL; }
  if (napi_get_cb_info(env, info, &argc, args, NULL, &mode) != napi_ok || argc != 4 ||
      napi_get_value_string_utf8(env, args[0], NULL, 0, &root_len) != napi_ok ||
      napi_get_value_string_utf8(env, args[1], NULL, 0, &path_len) != napi_ok ||
      !root_len || !path_len || root_len > MAX_PATH_BYTES || path_len > MAX_PATH_BYTES ||
      napi_get_value_bigint_uint64(env, args[2], &expected_dev, &lossless) != napi_ok || !lossless ||
      napi_get_value_bigint_uint64(env, args[3], &expected_ino, &lossless) != napi_ok || !lossless) {
    throw_error(env, error); return NULL;
  }
  root = (char *)malloc(root_len + 1);
  relative = (char *)malloc(path_len + 1);
  if (!root || !relative ||
      napi_get_value_string_utf8(env, args[0], root, root_len + 1, &actual) != napi_ok || actual != root_len ||
      napi_get_value_string_utf8(env, args[1], relative, path_len + 1, &actual) != napi_ok || actual != path_len ||
      utf8_to_utf16(root, root_len, &root_wide, &root_units) != 0 ||
      utf8_to_utf16(relative, path_len, &relative_wide, &relative_units) != 0 ||
      relative_wide[0] == L'\\' || relative_wide[0] == L'/' ||
      relative_wide[relative_units - 1] == L'\\' || relative_wide[relative_units - 1] == L'/' ||
      build_root_ntpath(root_wide, root_units, &ntpath, &nt_units) != 0) {
    goto fail;
  }
  handle = open_by_ntpath(ntpath, nt_units, 1);
  if (!handle || reject_reparse(handle) != 0 || query_is_directory(handle, &is_directory) != 0 || !is_directory ||
      query_identity(handle, &device, &inode) != 0 || device != expected_dev || inode != expected_ino) {
    error = "Authorized root changed";
    goto fail;
  }
#ifdef PREVIEW_TEST_HOOK
  if (preview_test_pause("ROOT\n") != 0) { error = "Test synchronization failed"; goto fail; }
#endif
  {
    HANDLE final_handle = NULL;
    if (walk_relative(handle, relative_wide, relative_units, mode == (void *)1, &final_handle, &error) != 0) goto fail;
    CloseHandle(handle);
    handle = NULL;
    int fd = handle_to_fd(final_handle, mode == (void *)1);
    if (fd < 0) { error = "Unable to return file handle"; goto fail; }
    free(root); free(relative); free(root_wide); free(ntpath); free(relative_wide);
    if (napi_create_int32(env, fd, &result) != napi_ok) { _close(fd); return NULL; }
    return result;
  }
fail:
  if (handle) CloseHandle(handle);
  free(root); free(relative); free(root_wide); free(ntpath); free(relative_wide);
  throw_error(env, error);
  return NULL;
}

/* ---- Scoped I/O verbs ----
 * libuv >= 1.49 (Node 23+) keeps its own fd table on Windows and rejects CRT
 * fds with EBADF, so every stat/read/write/fsync/close on a scoped handle goes
 * through these exports. The fd returned by the scoped-open exports is an
 * internal token: never hand it to node:fs. */

#define PREVIEW_EPOCH_100NS 116444736000000000ULL

static int fd_to_handle(int32_t fd, HANDLE *out) {
  intptr_t raw = _get_osfhandle(fd);
  if (raw == -1 || raw == (intptr_t)INVALID_HANDLE_VALUE) return -1;
  *out = (HANDLE)raw;
  return 0;
}

typedef struct { const char *name; uint64_t number; } stat_number_entry;

static napi_value stat_scoped(napi_env env, napi_callback_info info) {
  napi_value args[1], result = NULL, value;
  size_t argc = 1;
  int32_t fd;
  HANDLE handle = NULL;
  uint64_t device = 0, inode = 0;
  FILE_STANDARD_INFORMATION_L standard;
  FILE_BASIC_INFORMATION_L basic;
  stat_number_entry numbers[6];
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 1 ||
      napi_get_value_int32(env, args[0], &fd) != napi_ok || fd_to_handle(fd, &handle) != 0 ||
      query_identity(handle, &device, &inode) != 0 ||
      !GetFileInformationByHandleEx(handle, FileStandardInfo, &standard, sizeof(standard)) ||
      !GetFileInformationByHandleEx(handle, FileBasicInfo, &basic, sizeof(basic))) {
    throw_error(env, "Unable to stat scoped file");
    return NULL;
  }
  if (napi_create_object(env, &result) != napi_ok) { throw_error(env, "Unable to stat scoped file"); return NULL; }
  numbers[0].name = "dev"; numbers[0].number = device;
  numbers[1].name = "ino"; numbers[1].number = inode;
  numbers[2].name = "size"; numbers[2].number = (uint64_t)standard.EndOfFile.QuadPart;
  numbers[3].name = "mtimeNs"; numbers[3].number = ((uint64_t)basic.LastWriteTime.QuadPart - PREVIEW_EPOCH_100NS) * 100ULL;
  numbers[4].name = "ctimeNs"; numbers[4].number = ((uint64_t)basic.ChangeTime.QuadPart - PREVIEW_EPOCH_100NS) * 100ULL;
  numbers[5].name = "nlink"; numbers[5].number = (uint64_t)standard.NumberOfLinks;
  for (size_t i = 0; i < sizeof(numbers) / sizeof(numbers[0]); i++) {
    if (napi_create_bigint_uint64(env, numbers[i].number, &value) != napi_ok ||
        napi_set_named_property(env, result, numbers[i].name, value) != napi_ok) {
      throw_error(env, "Unable to stat scoped file");
      return NULL;
    }
  }
  if (napi_get_boolean(env, standard.Directory ? 1 : 0, &value) != napi_ok ||
      napi_set_named_property(env, result, "isDirectory", value) != napi_ok ||
      napi_get_boolean(env, standard.Directory ? 0 : 1, &value) != napi_ok ||
      napi_set_named_property(env, result, "isFile", value) != napi_ok) {
    throw_error(env, "Unable to stat scoped file");
    return NULL;
  }
  return result;
}

static napi_value read_scoped(napi_env env, napi_callback_info info) {
  napi_value args[5], result;
  size_t argc = 5;
  int32_t fd;
  napi_typedarray_type type;
  size_t byte_length = 0;
  void *data = NULL;
  uint32_t buffer_offset = 0, length = 0;
  int64_t position = -1;
  HANDLE handle = NULL;
  DWORD transferred = 0;
  BOOL ok;
  OVERLAPPED overlapped;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 5 ||
      napi_get_value_int32(env, args[0], &fd) != napi_ok || fd_to_handle(fd, &handle) != 0 ||
      napi_get_typedarray_info(env, args[1], &type, &byte_length, &data, NULL, NULL) != napi_ok || !data ||
      type != napi_uint8_array ||
      napi_get_value_uint32(env, args[2], &buffer_offset) != napi_ok ||
      napi_get_value_uint32(env, args[3], &length) != napi_ok ||
      napi_get_value_int64(env, args[4], &position) != napi_ok ||
      (uint64_t)buffer_offset + (uint64_t)length > byte_length) {
    throw_error(env, "Unable to read scoped file");
    return NULL;
  }
  ZeroMemory(&overlapped, sizeof(overlapped));
  if (position >= 0) {
    overlapped.Offset = (DWORD)((uint64_t)position & 0xFFFFFFFFULL);
    overlapped.OffsetHigh = (DWORD)((uint64_t)position >> 32);
    ok = ReadFile(handle, (BYTE *)data + buffer_offset, length, &transferred, &overlapped);
  } else {
    ok = ReadFile(handle, (BYTE *)data + buffer_offset, length, &transferred, NULL);
  }
  if (!ok) { throw_error(env, "Unable to read scoped file"); return NULL; }
  if (napi_create_uint32(env, transferred, &result) != napi_ok) { throw_error(env, "Unable to read scoped file"); return NULL; }
  return result;
}

static napi_value write_scoped(napi_env env, napi_callback_info info) {
  napi_value args[5], result;
  size_t argc = 5;
  int32_t fd;
  napi_typedarray_type type;
  size_t byte_length = 0;
  void *data = NULL;
  uint32_t buffer_offset = 0, length = 0;
  int64_t position = -1;
  HANDLE handle = NULL;
  DWORD transferred = 0;
  BOOL ok;
  OVERLAPPED overlapped;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 5 ||
      napi_get_value_int32(env, args[0], &fd) != napi_ok || fd_to_handle(fd, &handle) != 0 ||
      napi_get_typedarray_info(env, args[1], &type, &byte_length, &data, NULL, NULL) != napi_ok || !data ||
      type != napi_uint8_array ||
      napi_get_value_uint32(env, args[2], &buffer_offset) != napi_ok ||
      napi_get_value_uint32(env, args[3], &length) != napi_ok ||
      napi_get_value_int64(env, args[4], &position) != napi_ok ||
      (uint64_t)buffer_offset + (uint64_t)length > byte_length) {
    throw_error(env, "Unable to write scoped file");
    return NULL;
  }
  ZeroMemory(&overlapped, sizeof(overlapped));
  if (position >= 0) {
    overlapped.Offset = (DWORD)((uint64_t)position & 0xFFFFFFFFULL);
    overlapped.OffsetHigh = (DWORD)((uint64_t)position >> 32);
    ok = WriteFile(handle, (BYTE *)data + buffer_offset, length, &transferred, &overlapped);
  } else {
    ok = WriteFile(handle, (BYTE *)data + buffer_offset, length, &transferred, NULL);
  }
  if (!ok) { throw_error(env, "Unable to write scoped file"); return NULL; }
  if (napi_create_uint32(env, transferred, &result) != napi_ok) { throw_error(env, "Unable to write scoped file"); return NULL; }
  return result;
}

static napi_value fsync_scoped(napi_env env, napi_callback_info info) {
  napi_value args[1], result;
  size_t argc = 1;
  int32_t fd;
  HANDLE handle = NULL;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 1 ||
      napi_get_value_int32(env, args[0], &fd) != napi_ok || fd_to_handle(fd, &handle) != 0 ||
      !FlushFileBuffers(handle)) {
    throw_error(env, "Unable to flush scoped file");
    return NULL;
  }
  if (napi_get_undefined(env, &result) != napi_ok) return NULL;
  return result;
}

static napi_value close_scoped(napi_env env, napi_callback_info info) {
  napi_value args[1], result;
  size_t argc = 1;
  int32_t fd;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 1 ||
      napi_get_value_int32(env, args[0], &fd) != napi_ok ||
      _close(fd) != 0) {
    throw_error(env, "Unable to close scoped file");
    return NULL;
  }
  if (napi_get_undefined(env, &result) != napi_ok) return NULL;
  return result;
}

/* ---- copyMetadata ---- */

#define FileBasicInformationClass 4
#define FileNameInformationClass 9
#define FileStreamInformationClass 22
#define FILE_OPEN_IF_L 3
#define FILE_NON_DIRECTORY_FILE_L 0x00000040
#define STREAM_MAX_COUNT 64
#define STREAM_MAX_BYTES (4 * 1024 * 1024)

typedef struct _FILE_NAME_INFORMATION_L {
  ULONG FileNameLength;
  WCHAR FileName[1];
} FILE_NAME_INFORMATION_L;

typedef struct _FILE_STREAM_INFORMATION_L {
  ULONG NextEntryOffset;
  ULONG StreamNameLength;
  LARGE_INTEGER StreamSize;
  LARGE_INTEGER StreamAllocationSize;
  WCHAR StreamName[1];
} FILE_STREAM_INFORMATION_L;

/* Absolute NT path (e.g. \??\C:\...) for an open handle. FileNameInformation
 * returns a device-relative path for handles opened through a parent directory,
 * so resolve the final path through Win32 instead and re-prefix it. */
static int query_nt_path(HANDLE handle, wchar_t **out, size_t *out_units) {
  wchar_t buffer[32768];
  DWORD length = GetFinalPathNameByHandleW(handle, buffer, 32768, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  if (length == 0 || length >= 32768) return -1;
  const wchar_t *path = buffer;
  if (wcsncmp(path, L"\\\\?\\", 4) == 0) path += 4;
  else if (wcsncmp(path, L"\\??\\", 4) == 0) path += 4;
  size_t units = wcslen(path);
  wchar_t *copy = (wchar_t *)malloc(sizeof(wchar_t) * (units + 5));
  if (!copy) return -1;
  memcpy(copy, L"\\??\\", 4 * sizeof(wchar_t));
  memcpy(copy + 4, path, (units + 1) * sizeof(wchar_t));
  *out = copy;
  *out_units = units + 4;
  return 0;
}

static HANDLE open_stream_path(const wchar_t *ntpath, size_t units, ACCESS_MASK access, ULONG disposition) {
  UNICODE_STRING_L name;
  name.Buffer = (PWSTR)ntpath;
  name.Length = (USHORT)(units * sizeof(wchar_t));
  name.MaximumLength = name.Length;
  OBJECT_ATTRIBUTES_L attributes;
  INIT_OBJECT_ATTRIBUTES(&attributes, &name, OBJ_CASE_INSENSITIVE_L, NULL, NULL);
  IO_STATUS_BLOCK_L status_block;
  HANDLE handle = NULL;
  NTSTATUS status = nt_create_file(&handle, access | SYNCHRONIZE, &attributes, &status_block, NULL, FILE_ATTRIBUTE_NORMAL,
                                   FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, disposition,
                                   FILE_SYNCHRONOUS_IO_NONALERT_L | FILE_NON_DIRECTORY_FILE_L, NULL, 0);
  return NT_SUCCESS(status) ? handle : NULL;
}

/*
 * Preserve named data streams (e.g., Zone.Identifier). POSIX transfers these via
 * xattrs; on NTFS each stream must be copied explicitly. Stream names come from
 * a trusted handle enumeration, but a stream can only be opened by path: every
 * opened stream handle is therefore bound by comparing its full FileIdInfo to
 * the trusted file's, before any read occurs and before the destination stream
 * is created. The caller double-checks the file identities afterwards.
 */
static int copy_named_streams(HANDLE source, HANDLE destination, const char **error) {
  int result = -1;
  const ULONG list_size = 65536;
  BYTE *list = (BYTE *)malloc(list_size);
  BYTE *data = (BYTE *)malloc(STREAM_MAX_BYTES);
  wchar_t *source_path = NULL, *destination_path = NULL;
  wchar_t *source_stream_path = NULL, *destination_stream_path = NULL;
  size_t source_units = 0, destination_units = 0;
  IO_STATUS_BLOCK_L status_block;
  file_id_key source_id, destination_id;
  size_t copied = 0;
#ifdef PREVIEW_TEST_HOOK
  int hook_pending = 1;
#endif
  if (!list || !data) { *error = "Out of memory for stream copy"; goto done; }
  NTSTATUS status = nt_query_information_file(source, &status_block, list, list_size, FileStreamInformationClass);
  if (!NT_SUCCESS(status)) { *error = "Unable to list file streams"; goto done; }
  if (query_nt_path(source, &source_path, &source_units) != 0 ||
      query_nt_path(destination, &destination_path, &destination_units) != 0) {
    *error = "Unable to locate file for stream copy"; goto done;
  }
  if (query_full_id(source, &source_id) != 0 || query_full_id(destination, &destination_id) != 0) {
    *error = "Unable to bind file streams"; goto done;
  }
  for (ULONG offset = 0; ; ) {
    FILE_STREAM_INFORMATION_L *entry = (FILE_STREAM_INFORMATION_L *)(list + offset);
    size_t name_capacity = (size_t)entry->StreamNameLength / sizeof(wchar_t);
    size_t name_units = 0;
    /* StreamNameLength may include the terminating NUL; trim it. */
    while (name_units < name_capacity && entry->StreamName[name_units] != L'\0') name_units++;
    /* Skip the unnamed default stream; it carries the main content. */
    int is_default = name_units == 7 && entry->StreamName[0] == L':' && entry->StreamName[1] == L':' &&
                     entry->StreamName[2] == L'$' && entry->StreamName[3] == L'D' &&
                     entry->StreamName[4] == L'A' && entry->StreamName[5] == L'T' &&
                     entry->StreamName[6] == L'A';
    if (!is_default) {
      /* Only copy $DATA-type streams; skip exotic types ($OBJECTID, etc.). */
      int is_data_type = name_units >= 6 && entry->StreamName[name_units - 6] == L':' && entry->StreamName[name_units - 5] == L'$' &&
                         entry->StreamName[name_units - 4] == L'D' && entry->StreamName[name_units - 3] == L'A' &&
                         entry->StreamName[name_units - 2] == L'T' && entry->StreamName[name_units - 1] == L'A';
      if (is_data_type) {
      if (++copied > STREAM_MAX_COUNT) { *error = "Too many named streams"; goto done; }
      if (entry->StreamSize.QuadPart < 0 || entry->StreamSize.QuadPart > STREAM_MAX_BYTES) {
        *error = "Named stream too large"; goto done;
      }
      if (name_units == 0 || name_units > MAX_COMPONENT_UNITS) { *error = "Unsafe stream name"; goto done; }
      for (size_t i = 0; i < name_units; i++) {
        if (entry->StreamName[i] == L'\\' || entry->StreamName[i] < 0x20) { *error = "Unsafe stream name"; goto done; }
      }
      /* The enumerated name already carries the full :stream:$DATA form. */
      source_stream_path = (wchar_t *)malloc(sizeof(wchar_t) * (source_units + name_units + 1));
      destination_stream_path = (wchar_t *)malloc(sizeof(wchar_t) * (destination_units + name_units + 1));
      if (!source_stream_path || !destination_stream_path) { *error = "Out of memory for stream copy"; goto done; }
      memcpy(source_stream_path, source_path, source_units * sizeof(wchar_t));
      memcpy(source_stream_path + source_units, entry->StreamName, name_units * sizeof(wchar_t));
      source_stream_path[source_units + name_units] = L'\0';
      memcpy(destination_stream_path, destination_path, destination_units * sizeof(wchar_t));
      memcpy(destination_stream_path + destination_units, entry->StreamName, name_units * sizeof(wchar_t));
      destination_stream_path[destination_units + name_units] = L'\0';
            /* Bind each opened stream to the trusted file object: names come from a
       * trusted enumeration, but streams can only be opened by path, so verify
       * the opened handle's full FileIdInfo against the trusted file captured
       * before this loop. A swap between path resolution and open is caught
       * before any read, and before the destination stream is created. */
#ifdef PREVIEW_TEST_HOOK
      if (hook_pending) {
        if (preview_test_pause("STREAM\n") != 0) { *error = "Test synchronization failed"; goto done; }
        hook_pending = 0;
      }
#endif
      HANDLE source_stream = open_stream_path(source_stream_path, source_units + name_units, GENERIC_READ, FILE_OPEN_L);
      HANDLE destination_stream = NULL;
      file_id_key opened_id;
      int copy_failed = 0;
      if (!source_stream) { *error = "Unable to open named stream"; copy_failed = 1; }
      else if (query_full_id(source_stream, &opened_id) != 0 || !full_id_matches(&opened_id, &source_id)) {
        *error = "Named stream does not belong to the trusted file"; copy_failed = 1;
      } else {
        /* FILE_CREATE fails if the stream already exists, so a foreign file
         * carrying its own stream is never touched. If a race still lets us
         * create an empty stream on the wrong file, undo it through the open
         * handle (identity-bound deletion) before refusing the save. */
        destination_stream = open_stream_path(destination_stream_path, destination_units + name_units, GENERIC_WRITE | DELETE, FILE_CREATE_L);
        if (!destination_stream) { *error = "Unable to open named stream"; copy_failed = 1; }
        else if (query_full_id(destination_stream, &opened_id) != 0 || !full_id_matches(&opened_id, &destination_id)) {
          *error = "Named stream does not belong to the trusted file";
          struct { ULONG Flags; } disposition;
          IO_STATUS_BLOCK_L delete_block;
          disposition.Flags = FILE_DISPOSITION_FLAG_DELETE_L | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS_L;
          /* Undo the empty stream I just created through the open handle. The
           * status is checked: if the undo itself fails, surface that the
           * foreign file could not be left untouched rather than hide it. */
          NTSTATUS undo_status = nt_set_information_file(destination_stream, &delete_block, &disposition, sizeof(disposition), FileDispositionInformationExClass);
          if (!NT_SUCCESS(undo_status)) *error = "Named stream binding failed and its creation could not be undone";
          copy_failed = 1;
        }
      }
      if (!copy_failed) {
        DWORD total = (DWORD)entry->StreamSize.QuadPart;
        if (total > 0) {
          DWORD got = 0, put = 0;
          OVERLAPPED overlapped;
          ZeroMemory(&overlapped, sizeof(overlapped));
          if (!ReadFile(source_stream, data, total, &got, &overlapped) || got != total) {
            *error = "Unable to read named stream"; copy_failed = 1;
          } else {
            ZeroMemory(&overlapped, sizeof(overlapped));
            if (!WriteFile(destination_stream, data, got, &put, &overlapped) || put != got) {
              *error = "Unable to write named stream"; copy_failed = 1;
            }
          }
        }
      }
      if (source_stream) CloseHandle(source_stream);
      if (destination_stream) CloseHandle(destination_stream);
      free(source_stream_path); source_stream_path = NULL;
      free(destination_stream_path); destination_stream_path = NULL;
      if (copy_failed) goto done;
      }
    }
    if (entry->NextEntryOffset == 0) break;
    offset += entry->NextEntryOffset;
  }
  result = 0;
done:
  free(list);
  free(data);
  free(source_path);
  free(destination_path);
  free(source_stream_path);
  free(destination_stream_path);
  return result;
}

static napi_value copy_metadata(napi_env env, napi_callback_info info) {
  napi_value args[2], result;
  size_t argc = 2;
  int32_t source_fd, destination_fd;
  PSID owner = NULL, group = NULL;
  PACL dacl = NULL, sacl = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL, sacl_descriptor = NULL;
  FILETIME creation, access, write_time;
  FILE_BASIC_INFORMATION_L basic;
  IO_STATUS_BLOCK_L status_block;
  int has_sacl = 0;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 2 ||
      napi_get_value_int32(env, args[0], &source_fd) != napi_ok ||
      napi_get_value_int32(env, args[1], &destination_fd) != napi_ok) {
    throw_error(env, "Invalid metadata file handles"); return NULL;
  }
  if (nt_init() != 0) { throw_error(env, "Unable to initialize scoped file access"); return NULL; }
  HANDLE source, destination;
  if (fd_to_handle(source_fd, &source) != 0 || fd_to_handle(destination_fd, &destination) != 0) {
    throw_error(env, "Invalid metadata file handles"); return NULL;
  }
  if (GetSecurityInfo(source, SE_FILE_OBJECT,
                      OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                      &owner, &group, &dacl, NULL, &descriptor) != ERROR_SUCCESS) {
    throw_error(env, "Unable to read file metadata"); return NULL;
  }
  if (GetSecurityInfo(source, SE_FILE_OBJECT, SACL_SECURITY_INFORMATION,
                      NULL, NULL, NULL, &sacl, &sacl_descriptor) == ERROR_SUCCESS && sacl) {
    has_sacl = 1; /* Requires SE_SECURITY_NAME; silently skipped otherwise. */
  }
  SECURITY_INFORMATION to_set = OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION |
                                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION |
                                (has_sacl ? SACL_SECURITY_INFORMATION : 0);
  if (SetSecurityInfo(destination, SE_FILE_OBJECT, to_set, owner, group, dacl, has_sacl ? sacl : NULL) != ERROR_SUCCESS) {
    LocalFree(descriptor); if (sacl_descriptor) LocalFree(sacl_descriptor);
    char buf[128];
    snprintf(buf, sizeof(buf), "Unable to preserve file metadata (error %lu)", GetLastError());
    throw_error(env, buf); return NULL;
  }
  LocalFree(descriptor);
  if (sacl_descriptor) LocalFree(sacl_descriptor);
  if (!GetFileTime(source, &creation, &access, &write_time) ||
      !SetFileTime(destination, &creation, &access, &write_time)) {
    throw_error(env, "Unable to preserve file timestamps"); return NULL;
  }
  if (GetFileInformationByHandleEx(source, FileBasicInfo, &basic, sizeof(basic))) {
    FILE_BASIC_INFORMATION_L patch;
    ZeroMemory(&patch, sizeof(patch));
    patch.FileAttributes = basic.FileAttributes; /* zero timestamps mean "leave unchanged" */
    if (!NT_SUCCESS(nt_set_information_file(destination, &status_block, &patch, sizeof(patch), FileBasicInformationClass))) {
      throw_error(env, "Unable to preserve file attributes"); return NULL;
    }
  }
  {
    /* Named streams (Zone.Identifier, app metadata) are part of the file's
     * state; POSIX preserves the equivalents as xattrs. enumerate from the
     * trusted handle, copy by path, then re-verify identities so a path swap
     * during the copy aborts the save instead of leaking foreign stream data. */
    uint64_t source_dev = 0, source_ino = 0, destination_dev = 0, destination_ino = 0;
    const char *stream_error = "Unable to preserve file streams";
    if (query_identity(source, &source_dev, &source_ino) != 0 ||
        query_identity(destination, &destination_dev, &destination_ino) != 0 ||
        copy_named_streams(source, destination, &stream_error) != 0) {
      throw_error(env, stream_error); return NULL;
    }
    uint64_t after_dev = 0, after_ino = 0;
    if (query_identity(source, &after_dev, &after_ino) != 0 ||
        after_dev != source_dev || after_ino != source_ino ||
        query_identity(destination, &after_dev, &after_ino) != 0 ||
        after_dev != destination_dev || after_ino != destination_ino) {
      throw_error(env, "File identity changed during metadata copy"); return NULL;
    }
  }
  if (napi_get_undefined(env, &result) != napi_ok) return NULL;
  return result;
}

/* ---- staging ---- */

static int staging_name(const char *name) {
  const char *prefix = ".zerone-preview-";
  if (strncmp(name, prefix, strlen(prefix))) return 0;
  name += strlen(prefix);
  if (strlen(name) != 32) return 0;
  for (; *name; name++) if (!((*name >= '0' && *name <= '9') || (*name >= 'a' && *name <= 'f'))) return 0;
  return 1;
}

static int child_name_valid(napi_env env, napi_value value, char *narrow, size_t capacity,
                            wchar_t **wide_out, size_t *units_out) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, narrow, capacity, &length) != napi_ok ||
      !length || length >= capacity - 1 || strlen(narrow) != length ||
      strchr(narrow, '/') || strchr(narrow, '\\') ||
      strcmp(narrow, ".") == 0 || strcmp(narrow, "..") == 0) return 0;
  if (utf8_to_utf16(narrow, length, wide_out, units_out) != 0) return 0;
  if (!valid_component(*wide_out, *units_out)) { free(*wide_out); *wide_out = NULL; return 0; }
  return 1;
}

/* Owner-only DACL mirroring POSIX mode 0600: grant GENERIC_ALL to the directory
 * owner and protect the DACL from inheritance. Lifetime: free after NtCreateFile. */
struct private_sd { PSECURITY_DESCRIPTOR descriptor; PACL dacl; };

static int build_private_sd(HANDLE directory_handle, struct private_sd *out) {
  PSID owner = NULL;
  PSECURITY_DESCRIPTOR owner_descriptor = NULL;
  EXPLICIT_ACCESS_W entry;
  PACL dacl = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  ZeroMemory(&entry, sizeof(entry));
  if (GetSecurityInfo(directory_handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION,
                      &owner, NULL, NULL, NULL, &owner_descriptor) != ERROR_SUCCESS) return -1;
  entry.grfAccessPermissions = GENERIC_ALL;
  entry.grfAccessMode = GRANT_ACCESS;
  entry.grfInheritance = NO_INHERITANCE;
  entry.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  entry.Trustee.TrusteeType = TRUSTEE_IS_USER;
  entry.Trustee.ptstrName = (LPWSTR)owner;
  if (SetEntriesInAclW(1, &entry, NULL, &dacl) != ERROR_SUCCESS) { LocalFree(owner_descriptor); return -1; }
  descriptor = (PSECURITY_DESCRIPTOR)malloc(SECURITY_DESCRIPTOR_MIN_LENGTH);
  if (!descriptor || !InitializeSecurityDescriptor(descriptor, SECURITY_DESCRIPTOR_REVISION) ||
      !SetSecurityDescriptorDacl(descriptor, TRUE, dacl, FALSE)) {
    free(descriptor); LocalFree(dacl); LocalFree(owner_descriptor); return -1;
  }
  SetSecurityDescriptorControl(descriptor, SE_DACL_PROTECTED, SE_DACL_PROTECTED);
  LocalFree(owner_descriptor); /* the ACE copies the SID */
  out->descriptor = descriptor;
  out->dacl = dacl;
  return 0;
}

static void free_private_sd(struct private_sd *sd) {
  if (sd->dacl) LocalFree(sd->dacl);
  free(sd->descriptor);
}

static int walk_directory_relative(HANDLE root, wchar_t *relative, size_t units, HANDLE *out_final, const char **error) {
  HANDLE current = root;
  int owns_current = 0;
  size_t index = 0;
  while (index < units) {
    size_t end = index;
    while (end < units && relative[end] != L'\\' && relative[end] != L'/') end++;
    size_t length = end - index;
    wchar_t saved = relative[end];
    relative[end] = L'\0';
    wchar_t *component = relative + index;
    int bad = length == 0 || length > MAX_COMPONENT_UNITS ||
              wcscmp(component, L".") == 0 || wcscmp(component, L"..") == 0 ||
              !valid_component(component, length);
    relative[end] = saved;
    if (bad) { *error = "Unsafe path component"; goto fail; }
    HANDLE child = open_child_by_name(current, component, length, 1, 0, FILE_OPEN_L, NULL);
    if (!child) { *error = "Unable to open scoped directory"; goto fail; }
    if (reject_reparse(child) != 0) { CloseHandle(child); *error = "Unable to open scoped directory"; goto fail; }
    int is_directory = 0;
    if (query_is_directory(child, &is_directory) != 0 || !is_directory) { CloseHandle(child); *error = "Unable to open scoped directory"; goto fail; }
    if (owns_current) CloseHandle(current);
    current = child;
    owns_current = 1;
#ifdef PREVIEW_TEST_HOOK
    if (preview_test_pause("DIR\n") != 0) { *error = "Test synchronization failed"; goto fail; }
#endif
    index = end + 1;
  }
  *out_final = current;
  return 0;
fail:
  if (owns_current) CloseHandle(current);
  return -1;
}

static napi_value open_scoped_directory(napi_env env, napi_callback_info info) {
  napi_value args[4], result;
  size_t argc = 4, root_len = 0, path_len = 0, actual = 0;
  uint64_t expected_dev = 0, expected_ino = 0, device = 0, inode = 0;
  bool lossless = false;
  char *root = NULL, *relative = NULL;
  wchar_t *root_wide = NULL, *ntpath = NULL, *relative_wide = NULL;
  size_t root_units = 0, nt_units = 0, relative_units = 0;
  HANDLE handle = NULL;
  const char *error = "Unable to open scoped directory";
  int is_directory = 0;
  if (nt_init() != 0) { throw_error(env, "Unable to initialize scoped file access"); return NULL; }
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 4 ||
      napi_get_value_string_utf8(env, args[0], NULL, 0, &root_len) != napi_ok ||
      napi_get_value_string_utf8(env, args[1], NULL, 0, &path_len) != napi_ok ||
      !root_len || root_len > MAX_PATH_BYTES || path_len > MAX_PATH_BYTES ||
      napi_get_value_bigint_uint64(env, args[2], &expected_dev, &lossless) != napi_ok || !lossless ||
      napi_get_value_bigint_uint64(env, args[3], &expected_ino, &lossless) != napi_ok || !lossless) {
    throw_error(env, error); return NULL;
  }
  root = (char *)malloc(root_len + 1);
  relative = (char *)malloc(path_len + 1);
  if (!root || !relative ||
      napi_get_value_string_utf8(env, args[0], root, root_len + 1, &actual) != napi_ok || actual != root_len ||
      (path_len && napi_get_value_string_utf8(env, args[1], relative, path_len + 1, &actual) != napi_ok) ||
      (path_len && actual != path_len) ||
      utf8_to_utf16(root, root_len, &root_wide, &root_units) != 0 ||
      (path_len && utf8_to_utf16(relative, path_len, &relative_wide, &relative_units) != 0) ||
      (relative_units && (relative_wide[0] == L'\\' || relative_wide[0] == L'/' ||
                          relative_wide[relative_units - 1] == L'\\' || relative_wide[relative_units - 1] == L'/')) ||
      build_root_ntpath(root_wide, root_units, &ntpath, &nt_units) != 0) {
    goto fail;
  }
  handle = open_by_ntpath(ntpath, nt_units, 1);
  if (!handle || reject_reparse(handle) != 0 || query_is_directory(handle, &is_directory) != 0 || !is_directory ||
      query_identity(handle, &device, &inode) != 0 || device != expected_dev || inode != expected_ino) {
    goto fail;
  }
  if (!path_len) {
    int fd = handle_to_fd(handle, 0);
    handle = NULL;
    if (fd < 0) goto fail;
    free(root); free(relative); free(root_wide); free(ntpath); free(relative_wide);
    if (napi_create_int32(env, fd, &result) != napi_ok) { _close(fd); return NULL; }
    return result;
  }
#ifdef PREVIEW_TEST_HOOK
  if (preview_test_pause("ROOT\n") != 0) { error = "Test synchronization failed"; goto fail; }
#endif
  {
    HANDLE final_handle = NULL;
    if (walk_directory_relative(handle, relative_wide, relative_units, &final_handle, &error) != 0) goto fail;
    if (final_handle != handle) CloseHandle(handle);
    handle = NULL;
    int fd = handle_to_fd(final_handle, 0);
    if (fd < 0) goto fail;
    free(root); free(relative); free(root_wide); free(ntpath); free(relative_wide);
    if (napi_create_int32(env, fd, &result) != napi_ok) { _close(fd); return NULL; }
    return result;
  }
fail:
  if (handle) CloseHandle(handle);
  free(root); free(relative); free(root_wide); free(ntpath); free(relative_wide);
  throw_error(env, error);
  return NULL;
}

/* mode 0 opens an existing file; mode 1 creates a private staging file. */
static napi_value open_child(napi_env env, napi_callback_info info) {
  napi_value args[3], result;
  size_t argc = 3;
  int32_t directory, mode;
  char name[256];
  wchar_t *name_wide = NULL;
  size_t name_units = 0;
  HANDLE child = NULL;
  struct private_sd private = { NULL, NULL };
  int is_directory = 0;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 3 ||
      napi_get_value_int32(env, args[0], &directory) != napi_ok ||
      !child_name_valid(env, args[1], name, sizeof(name), &name_wide, &name_units) ||
      napi_get_value_int32(env, args[2], &mode) != napi_ok ||
      (mode != 0 && mode != 1) || (mode == 1 && !staging_name(name))) {
    free(name_wide);
    throw_error(env, "Unable to open scoped child"); return NULL;
  }
  HANDLE parent;
  if (fd_to_handle(directory, &parent) != 0) { free(name_wide); throw_error(env, "Unable to open scoped child"); return NULL; }
  if (mode == 1 && build_private_sd(parent, &private) != 0) { free(name_wide); throw_error(env, "Unable to create private staging file"); return NULL; }
  child = open_child_by_name(parent, name_wide, name_units, 0,
                             mode ? (GENERIC_WRITE | DELETE | WRITE_DAC | WRITE_OWNER) : 0,
                             mode ? FILE_CREATE_L : FILE_OPEN_L,
                             mode ? private.descriptor : NULL);
  free(name_wide);
  if (mode == 1) free_private_sd(&private);
  if (!child || reject_reparse(child) != 0 ||
      query_is_directory(child, &is_directory) != 0 || is_directory) {
    if (child) CloseHandle(child);
    throw_error(env, "Unable to open scoped child"); return NULL;
  }
  int fd = handle_to_fd(child, mode);
  if (fd < 0) { throw_error(env, "Unable to return file handle"); return NULL; }
  if (napi_create_int32(env, fd, &result) != napi_ok) { _close(fd); return NULL; }
  return result;
}

static napi_value replace_child(napi_env env, napi_callback_info info) {
  napi_value args[5], result;
  size_t argc = 5;
  int32_t directory, staged_fd, target_fd;
  char staged_narrow[256], target_narrow[256];
  wchar_t *staged_wide = NULL, *target_wide = NULL;
  size_t staged_units = 0, target_units = 0;
  HANDLE staged_reopened = NULL, target_reopened = NULL;
  uint64_t dev_a = 0, ino_a = 0, dev_b = 0, ino_b = 0;
  IO_STATUS_BLOCK_L status_block;
  void *rename_buffer = NULL;
  int is_directory = 0;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 5 ||
      napi_get_value_int32(env, args[0], &directory) != napi_ok ||
      !child_name_valid(env, args[1], staged_narrow, sizeof(staged_narrow), &staged_wide, &staged_units) || !staging_name(staged_narrow) ||
      !child_name_valid(env, args[2], target_narrow, sizeof(target_narrow), &target_wide, &target_units) ||
      napi_get_value_int32(env, args[3], &staged_fd) != napi_ok ||
      napi_get_value_int32(env, args[4], &target_fd) != napi_ok) {
    free(staged_wide); free(target_wide);
    napi_throw_error(env, "SCOPED_FILE_CHANGED", "Scoped file changed before replacement"); return NULL;
  }
  HANDLE parent, staged_handle, target_handle;
  if (fd_to_handle(directory, &parent) != 0 || fd_to_handle(staged_fd, &staged_handle) != 0 ||
      fd_to_handle(target_fd, &target_handle) != 0) {
    free(staged_wide); free(target_wide);
    napi_throw_error(env, "SCOPED_FILE_CHANGED", "Scoped file changed before replacement"); return NULL;
  }
  staged_reopened = open_child_by_name(parent, staged_wide, staged_units, 0, 0, FILE_OPEN_L, NULL);
  target_reopened = open_child_by_name(parent, target_wide, target_units, 0, 0, FILE_OPEN_L, NULL);
  if (!staged_reopened || !target_reopened ||
      reject_reparse(staged_reopened) != 0 || reject_reparse(target_reopened) != 0 ||
      query_is_directory(staged_reopened, &is_directory) != 0 || is_directory ||
      query_is_directory(target_reopened, &is_directory) != 0 || is_directory ||
      query_identity(staged_reopened, &dev_a, &ino_a) != 0 || query_identity(staged_handle, &dev_b, &ino_b) != 0 ||
      dev_a != dev_b || ino_a != ino_b ||
      query_identity(target_reopened, &dev_a, &ino_a) != 0 || query_identity(target_handle, &dev_b, &ino_b) != 0 ||
      dev_a != dev_b || ino_a != ino_b) {
    if (staged_reopened) CloseHandle(staged_reopened);
    if (target_reopened) CloseHandle(target_reopened);
    free(staged_wide); free(target_wide);
    napi_throw_error(env, "SCOPED_FILE_CHANGED", "Scoped file changed before replacement"); return NULL;
  }
  CloseHandle(staged_reopened);
  CloseHandle(target_reopened);
  size_t rename_size = sizeof(FILE_RENAME_INFORMATION_L) + target_units * sizeof(wchar_t);
  rename_buffer = malloc(rename_size);
  FILE_RENAME_INFORMATION_L *rename = (FILE_RENAME_INFORMATION_L *)rename_buffer;
  if (!rename) { free(staged_wide); free(target_wide); throw_error(env, "Unable to replace scoped file"); return NULL; }
  ZeroMemory(rename, rename_size);
  rename->Flags.Flags = FILE_RENAME_FLAG_REPLACE_IF_EXISTS_L | FILE_RENAME_FLAG_POSIX_SEMANTICS_L | FILE_RENAME_FLAG_IGNORE_READONLY_ATTRIBUTE_L;
  rename->RootDirectory = parent;
  rename->FileNameLength = (ULONG)(target_units * sizeof(wchar_t));
  memcpy(rename->FileName, target_wide, target_units * sizeof(wchar_t));
  free(staged_wide);
  free(target_wide);
  NTSTATUS status = nt_set_information_file(staged_handle, &status_block, rename, (ULONG)rename_size, FileRenameInformationExClass);
  free(rename_buffer);
  if (!NT_SUCCESS(status)) { throw_error(env, "Unable to replace scoped file"); return NULL; }
  if (napi_get_undefined(env, &result) != napi_ok) return NULL;
  return result;
}

static napi_value remove_staged_child(napi_env env, napi_callback_info info) {
  napi_value args[2], result;
  size_t argc = 2;
  int32_t directory;
  char name[256];
  wchar_t *name_wide = NULL;
  size_t name_units = 0;
  HANDLE child = NULL;
  struct { ULONG Flags; } disposition;
  IO_STATUS_BLOCK_L status_block;
  int is_directory = 0;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 2 ||
      napi_get_value_int32(env, args[0], &directory) != napi_ok ||
      !child_name_valid(env, args[1], name, sizeof(name), &name_wide, &name_units) || !staging_name(name)) {
    free(name_wide);
    throw_error(env, "Unable to remove staged file"); return NULL;
  }
  HANDLE parent;
  if (fd_to_handle(directory, &parent) != 0) { free(name_wide); throw_error(env, "Unable to remove staged file"); return NULL; }
  child = open_child_by_name(parent, name_wide, name_units, 0, DELETE, FILE_OPEN_L, NULL);
  free(name_wide);
  if (!child || reject_reparse(child) != 0 ||
      query_is_directory(child, &is_directory) != 0 || is_directory) {
    if (child) CloseHandle(child);
    throw_error(env, "Unable to remove staged file"); return NULL;
  }
  disposition.Flags = FILE_DISPOSITION_FLAG_DELETE_L | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS_L;
  NTSTATUS status = nt_set_information_file(child, &status_block, &disposition, sizeof(disposition), FileDispositionInformationExClass);
  CloseHandle(child);
  if (!NT_SUCCESS(status)) { throw_error(env, "Unable to remove staged file"); return NULL; }
  if (napi_get_undefined(env, &result) != napi_ok) return NULL;
  return result;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_value function;
  if (napi_create_function(env, "openRootHandle", NAPI_AUTO_LENGTH, open_root_handle, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "openRootHandle", function) != napi_ok) {
    napi_throw_error(env, NULL, "Unable to initialize scoped file access");
    return NULL;
  }
  const struct { const char *name; napi_callback callback; } verbs[] = {
    { "statScoped", stat_scoped },
    { "readScoped", read_scoped },
    { "writeScoped", write_scoped },
    { "fsyncScoped", fsync_scoped },
    { "closeScoped", close_scoped },
  };
  for (size_t i = 0; i < sizeof(verbs) / sizeof(verbs[0]); i++) {
    if (napi_create_function(env, verbs[i].name, NAPI_AUTO_LENGTH, verbs[i].callback, NULL, &function) != napi_ok ||
        napi_set_named_property(env, exports, verbs[i].name, function) != napi_ok) {
      napi_throw_error(env, NULL, "Unable to initialize scoped file access");
      return NULL;
    }
  }
  const struct { const char *name; napi_callback callback; } contract[] = {
    { "openScopedDirectory", open_scoped_directory },
    { "openChild", open_child },
    { "replaceChild", replace_child },
    { "removeStagedChild", remove_staged_child },
  };
  for (size_t i = 0; i < sizeof(contract) / sizeof(contract[0]); i++) {
    if (napi_create_function(env, contract[i].name, NAPI_AUTO_LENGTH, contract[i].callback, NULL, &function) != napi_ok ||
        napi_set_named_property(env, exports, contract[i].name, function) != napi_ok) {
      napi_throw_error(env, NULL, "Unable to initialize scoped file access");
      return NULL;
    }
  }
  if (napi_create_function(env, "copyMetadata", NAPI_AUTO_LENGTH, copy_metadata, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "copyMetadata", function) != napi_ok) {
    napi_throw_error(env, NULL, "Unable to initialize metadata preservation");
    return NULL;
  }
  if (napi_create_function(env, "openScoped", NAPI_AUTO_LENGTH, open_scoped, NULL, &function) != napi_ok ||
      napi_set_named_property(env, exports, "openScoped", function) != napi_ok ||
      napi_create_function(env, "openScopedWrite", NAPI_AUTO_LENGTH, open_scoped, (void *)1, &function) != napi_ok ||
      napi_set_named_property(env, exports, "openScopedWrite", function) != napi_ok) {
    napi_throw_error(env, NULL, "Unable to initialize scoped file access");
    return NULL;
  }
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
