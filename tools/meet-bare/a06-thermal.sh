#!/bin/sh
# Logs the A06's CPU and battery temperature, thermal status and load every 10 s (dev only).
# Usage: sh tools/meet-bare/a06-thermal.sh <serial> <out.jsonl>
S=$1; OUT=$2
while true; do
  TH=$(adb -s "$S" shell dumpsys thermalservice)
  STATUS=$(echo "$TH" | awk -F': ' '/^Thermal Status/{print $2; exit}')
  CPU=$(echo "$TH" | grep -m1 'mName=CPU' | sed -E 's/.*mValue=([0-9.]+).*/\1/')
  BAT=$(adb -s "$S" shell dumpsys battery | awk '/^  temperature:/{print $2/10; exit}')
  LOAD=$(adb -s "$S" shell cat /proc/loadavg | cut -d' ' -f1)
  echo "{\"wall\":$(date +%s)000,\"cpuC\":${CPU:-null},\"batteryC\":${BAT:-null},\"thermalStatus\":${STATUS:-null},\"load1\":${LOAD:-null}}" >> "$OUT"
  sleep 10
done
