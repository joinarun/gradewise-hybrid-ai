#!/bin/sh
set -eu

source_bundle="${SRCROOT}/../../dist-mobile"
app_resources="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/Web"
if [ ! -r "${source_bundle}/index.html" ]; then
  echo "error: Run npm run build:mobile from the GradeWise project root before building the iOS app." >&2
  exit 1
fi

/bin/mkdir -p "$app_resources"
/usr/bin/rsync -a --delete "${source_bundle}/" "${app_resources}/"
