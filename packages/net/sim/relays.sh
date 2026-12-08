#!/usr/bin/env bash
# Start (or stop) the simulation's three relays inside WSL: strfry 1.1.3, each its own database and settings,
# like three independent operators. Usage (from Windows): wsl -d Ubuntu-24.04 -- bash relays.sh start|stop|status|wipe
set -u
BIN=/opt/sim/strfry/strfry
ROOT=/opt/sim/relays
cmd=${1:-status}
for i in 1 2 3; do
  d=$ROOT/r$i; port=$((7700+i))
  case $cmd in
    start)
      mkdir -p $d/db
      # Operator differences: r2 accepts smaller events, r3 forgets events after 3 days (short retention).
      size=65536; [ $i = 2 ] && size=32768
      sed -e "s|^db = .*|db = \"$d/db/\"|" -e "s|port = 7777|port = $port|" -e "s|maxEventSize = 65536|maxEventSize = $size|" \
          -e "s|name = \"strfry default\"|name = \"sim relay $i\"|" /opt/sim/strfry/strfry.conf > $d/strfry.conf
      if pgrep -f "strfry --config=$d/strfry.conf" >/dev/null; then echo "r$i already up"; continue; fi
      setsid nohup $BIN --config=$d/strfry.conf relay >> $d/relay.log 2>&1 < /dev/null &
      sleep 1; echo "r$i started on 127.0.0.1:$port" ;;
    stop) pkill -f "strfry --config=$d/strfry.conf" && echo "r$i stopped" ;;
    wipe) pkill -f "strfry --config=$d/strfry.conf"; rm -rf $d/db; echo "r$i wiped" ;;
    status) pgrep -f "strfry --config=$d/strfry.conf" >/dev/null && echo "r$i up" || echo "r$i down" ;;
    prune3d) [ $i = 3 ] && $BIN --config=$d/strfry.conf delete --age=259200 ;;
  esac
done
