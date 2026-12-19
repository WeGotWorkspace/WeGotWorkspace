#!/bin/sh
# Logs a phone's CPU and battery temperature, thermal status, load and battery
# (level, charge counter in µAh, current, USB power) every 10 s. Dev only.
# Battery drain only means something with the cable out (adb over WiFi).
# Usage: sh tools/meet-bare/a06-thermal.sh <serial or ip:port> <out.jsonl>
S=$1; OUT=$2
while true; do
  TH=$(adb -s "$S" shell dumpsys thermalservice)
  STATUS=$(echo "$TH" | awk -F': ' '/^Thermal Status/{print $2; exit}')
  CPU=$(echo "$TH" | grep -m1 'mName=CPU' | sed -E 's/.*mValue=([0-9.]+).*/\1/')
  BATT=$(adb -s "$S" shell dumpsys battery)
  BAT=$(echo "$BATT" | awk '/^  temperature:/{print $2/10; exit}')
  LEVEL=$(echo "$BATT" | awk '/^  level:/{print $2; exit}')
  CC=$(echo "$BATT" | awk -F': ' '/^  Charge counter:/{print $2; exit}')
  CUR=$(echo "$BATT" | awk -F': ' '/^  current now:/{print $2; exit}')
  USB=$(echo "$BATT" | awk -F': ' '/^  USB powered:/{print $2; exit}')
  LOAD=$(adb -s "$S" shell cat /proc/loadavg | cut -d' ' -f1)
  echo "{\"wall\":$(date +%s)000,\"cpuC\":${CPU:-null},\"batteryC\":${BAT:-null},\"thermalStatus\":${STATUS:-null},\"load1\":${LOAD:-null},\"level\":${LEVEL:-null},\"chargeUah\":${CC:-null},\"currentNow\":${CUR:-null},\"usb\":${USB:-null}}" >> "$OUT"
  sleep 10
done
