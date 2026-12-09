#!/usr/bin/with-contenv sh
# Home Assistant app (add-on) entry point.
#
# The base image starts this script through s6-overlay, which gives it an EMPTY environment unless it goes
# through with-contenv (the line above). Without it Tolle can't see SUPERVISOR_TOKEN or TOLLE_DATA_DIR,
# thinks it's a plain Docker container and keeps its data inside the container – which is thrown away on
# every update. /data is the app's persistent, backed-up folder, so it is set here as well, to be sure.
set -e
export TOLLE_DATA_DIR=/data
export TOLLE_PORT="${TOLLE_PORT:-8099}"
export TOLLE_ADDON=1
cd /app
echo "[Tolle] Starting – open it from the Home Assistant sidebar."
exec python3 -m server
