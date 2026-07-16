# OSS Release Upload Design

## Goal

Replace the legacy Tencent COS release upload script with an Alibaba Cloud OSS
upload script so the objects consumed by the generic Electron updater exist at
the configured `updates/` URL.

## Scope

- Rename the release upload script from `upload-to-cos.sh` to `upload-to-oss.sh`.
- Replace `coscli` with `ossutil`.
- Configure the bucket, region, endpoint, release directory, object prefix, and
  public domain through environment variables.
- Upload every Electron updater manifest and referenced release artifact to the
  same `updates/` prefix.
- Preserve the existing macOS signing and notarization preflight checks.
- Verify that the public `latest-mac.yml` and `latest.yml` URLs resolve after
  upload when their local manifest exists.

## Non-goals

- Change `electron-builder.yml`'s updater URL.
- Change release artifact names or the updater manifest format.
- Configure OSS credentials from the script; `ossutil` must already be
  authenticated with a principal permitted to upload to the target bucket.

## Configuration

The script uses the following environment variables:

- `OSS_BUCKET` (default: `zerone-agent`): target bucket name.
- `OSS_REGION` (default: `cn-hangzhou`): bucket region used by ossutil signing.
- `OSS_ENDPOINT` (default: `oss-cn-hangzhou-internal.aliyuncs.com`): upload endpoint.
- `OSS_PATH` (default: `updates`): object prefix consumed by the updater.
- `CDN_DOMAIN` (default: `zerone-agent.oss-accelerate.aliyuncs.com`): public
  domain used for post-upload checks and printed URLs.
- `RELEASE_DIR` (default: `release`): Electron Builder output directory.

## Validation

The script fails if `ossutil` is unavailable, release artifacts are absent,
signing or notarization checks fail, an upload fails, or an uploaded manifest
cannot be fetched from the configured public URL.
