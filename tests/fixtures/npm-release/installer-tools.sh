#!/bin/sh
# Every external tool of install.test.ts, selected by the name it is started as.
# One installer run starts about ten of them. Starting Node for each would take
# most of the test's time. No request leaves the machine.
set -eu
# A test can hide tools from the installer, but not from this file.
PATH=/usr/bin:/bin

json() {
  case $1 in
    *[\\\"]*) printf '"%s"' "$(printf %s "$1" | sed 's/[\\"]/\\&/g')" ;;
    *) printf '"%s"' "$1" ;;
  esac
}
json_args() {
  list=
  for arg; do list="$list${list:+,}$(json "$arg")"; done
  printf '[%s]' "$list"
}
# Print key=VARIABLE pairs as an object, without the variables that are unset.
json_env() {
  fields=
  for pair; do
    value=$(printenv "${pair#*=}") || continue
    fields="$fields${fields:+,}\"${pair%%=*}\":$(json "$value")"
  done
  printf '{%s}\n' "$fields"
}

case ${0##*/} in
  uname) if [ "$1" = -s ]; then echo "$FAKE_OS"; else echo "$FAKE_ARCH"; fi ;;
  curl)
    url=$2
    printf '%s\n' "$url" >> "$URLS"
    if [ -n "$FAIL_DOWNLOAD" ]; then exit 22; fi
    case $url in
      https://api.github.com/*)
        file=$RELEASE_PAGES/${url##*page=}.json
        [ -f "$file" ] || exit 22
        ;;
      */checksums.txt) file=$CHECKSUMS ;;
      *) file=$BINARY ;;
    esac
    cp "$file" "$4"
    ;;
  volta)
    printf '%s\n' "$(json_args "$@")" >> "$VOLTA_CALLS"
    [ "$#:$*" = '4:list --format plain @browserbridge/bbx' ] || exit 2
    if [ -n "$FAIL_VOLTA_LIST" ]; then exit 1; fi
    printf %s "$VOLTA_LIST"
    ;;
  npm)
    printf '%s\n' "$(json_args "$@")" >> "$NPM_CALLS"
    echo "npm $1" >> "$EVENTS"
    if [ "$1" = root ]; then
      if [ -n "$FAIL_NPM_ROOT" ]; then exit 1; fi
      printf '%s\n' "$NPM_ROOT"
      exit 0
    fi
    [ "$#:$*" = '3:uninstall --global @browserbridge/bbx' ] || exit 2
    if [ -n "$FAIL_NPM_UNINSTALL" ]; then exit 1; fi
    rm -rf "$NPM_ROOT/@browserbridge/bbx"
    ;;
  bbx)
    if [ "$1 ${2:-}" = 'update status' ]; then
      json_env autoUpdate=BBX_AUTO_UPDATE home=BROWSER_BRIDGE_HOME remote=BBX_REMOTE \
        extensionId=BROWSER_BRIDGE_EXTENSION_ID >> "$PROBE_CALLS"
      if [ -n "$FAIL_DISCOVERY" ]; then exit 1; fi
      printf '{"runningVersion":"%s"' "${BOOTSTRAP_VERSION:-9.0.0}"
      if [ -n "$DETECTED_EXTENSION" ]; then
        printf ',"installedExtensionVersion":"%s"' "$DETECTED_EXTENSION"
      elif [ -z "$LEGACY_DISCOVERY" ]; then
        printf ',"installedExtensionVersion":null'
      fi
      echo '}'
      exit 0
    fi
    printf '{"args":%s,"autoUpdate":%s}\n' "$(json_args "$@")" "$(json "$BBX_AUTO_UPDATE")" >> "$CALLS"
    json_env browser=BBX_BROWSER extensionId=BROWSER_BRIDGE_EXTENSION_ID >> "$CALL_ENV"
    echo "bbx $1" >> "$EVENTS"
    if [ "$1" = "$FAIL_COMMAND" ]; then exit 1; fi
    if [ "$1" = install-self ]; then
      while [ "$1" != --bin-dir ]; do shift; done
      mkdir -p "$2"
      cp "$0" "$2/bbx"
      chmod 700 "$2/bbx"
    fi
    ;;
  *) exit 2 ;;
esac
