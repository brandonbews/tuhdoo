#!/bin/sh
set -eu

if [ "$#" -eq 0 ]; then
    set -- tuhdoo serve --hosted
elif [ "${1#-}" != "$1" ]; then
    set -- tuhdoo serve --hosted "$@"
fi

# Fly Volumes mount freshly formatted ext4 filesystems as root:root 0755; fix
# ownership on boot before dropping privileges to the non-root tuhdoo user.
if [ "$(id -u)" = "0" ]; then
    config_dir="${TUHDOO_CONFIG_DIR:-/data/config}"
    data_dir="${TUHDOO_DATA_DIR:-/data/state}"
    mkdir -p -- /data "$config_dir" "$data_dir"
    chown -R tuhdoo:tuhdoo -- /data "$config_dir" "$data_dir"
    exec gosu tuhdoo "$@"
fi

exec "$@"
