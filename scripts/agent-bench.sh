#!/usr/bin/env bash
# Autonomous benchmark of Mutter Agent on the Android emulator. Each task: reset state, give the
# instruction (as if typed in Mutter), wait for the agent loop to finish, then check the result
# against Android's own data, not the agent's word. Usage: scripts/agent-bench.sh [task ...]
ADB="${ADB:-$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe}"
SERVER="${SERVER:-http://10.0.2.2:4321}"
OUT="${OUT:-$TEMP/agent-bench-$(date +%H%M%S).tsv}"
R=$((RANDOM % 9000 + 1000))
sh() { MSYS_NO_PATHCONV=1 timeout 25 "$ADB" shell "$@" | tr -d "\r"; }
ui_has() { sh uiautomator dump /sdcard/b.xml >/dev/null 2>&1; sh cat /sdcard/b.xml | grep -qi -- "$1"; }

reset() { case "$1" in alarm|timer|stopwatch) sh pm clear com.google.android.deskclock >/dev/null;; esac; sh input keyevent KEYCODE_WAKEUP; sh input keyevent KEYCODE_HOME; for p in com.android.settings com.google.android.apps.messaging com.google.android.contacts com.google.android.deskclock com.google.android.dialer; do sh am force-stop $p; done; sleep 1; }

run() { # name, instruction, check-command...
  local name="$1" instr="$2"; shift 2
  reset "$name"; "$ADB" logcat -c
  MSYS_NO_PATHCONV=1 "$ADB" shell am start -n com.rewine.mutter.agent/.MainActivity --es command "'$instr'" --es baseUrl "$SERVER" --es token bench-token >/dev/null
  local line=""
  # Wait for this task's end (Done/Failed). An "Interrupted" line is the previous task being replaced, not this one.
  for i in $(seq 1 ${WAIT_HALF_SECONDS:-240}); do sleep 0.5; line=$("$ADB" logcat -d -s MutterAgent:D | grep -E "task (Done|Failed)" | tail -1); [ -n "$line" ] && break; done
  local said=$("$ADB" logcat -d -s MutterAgent:D | grep -E "status: (Done|Answering)" | tail -1 | sed 's/.*status: //')
  local result="FAIL"; if "$@"; then result="PASS"; fi
  local stats=$(echo "$line" | sed -E 's/.*task ([A-Za-z]+).*: ([0-9]+) actions, ([0-9]+) model calls, ([0-9.]+) s.*/\1\t\2\t\3\t\4/')
  [ -z "$line" ] && stats="Timeout\t-\t-\t-"
  printf "%s\t%s\t%b\t%s\n" "$name" "$result" "$stats" "${said:0:80}" | tee -a "$OUT"
  sleep "${PAUSE:-8}"
}

check_dark_on()  { [ "$(sh cmd uimode night)" = "Night mode: yes" ]; }
check_dark_off() { [ "$(sh cmd uimode night)" = "Night mode: no" ]; }
check_timeout()  { [ "$(sh settings get system screen_off_timeout)" = "120000" ]; }
check_sms()      { sh content query --uri content://sms/sent --projection body | grep -q "bench $R"; }
check_contact()  { sh content query --uri content://com.android.contacts/data/phones --projection display_name | grep -q "Bench$R"; }
check_alarm()    { sh am start -a android.intent.action.SHOW_ALARMS >/dev/null; sleep 2; ui_has '6:10 AM'; }
check_timer()    { MSYS_NO_PATHCONV=1 timeout 25 "$ADB" shell dumpsys alarm | grep -q "deskclock.action.TIMER_EXPIRED" && "$ADB" logcat -d -s MutterAgent:D | grep -q "task Done"; } # a running timer (Clock was cleared first); its screen animates too fast to dump
check_answer()   { "$ADB" logcat -d -s MutterAgent:D | grep -E "status: (Done|Answering)" | grep -q "391"; }
check_mom()      { sh content query --uri content://sms/sent --projection address:body | grep -q "address=5554, body=.*[Bb]enchmark $R"; }
check_stopwatch(){ tail -80 "${DEMO_LOG:-$TEMP/demo.log}" | grep -qE 'Button "(Pause|Lap)"'; } # the agent's last look (its screen animates too fast to dump)
check_group()    { local s=$(sh content query --uri content://sms/sent --projection address:body); echo "$s" | grep -q "address=5552223333, body=[Hh]i" && echo "$s" | grep -q "address=5554445555, body=[Hh]i"; }
check_transfer() { sh content query --uri content://sms/sent --projection address:body | grep -qE "address=5554, body=.*(555[^0-9]{0,2}123[^0-9]?4567|5551234567)"; }
check_invite()   { sh content query --uri content://sms/sent --projection address:body | grep -iE "address=5559876543, body=" | grep -i "friday" | grep -q "8"; }
check_twelve()   { "$ADB" logcat -d -s MutterAgent:D | grep -E "status: (Done|Answering)" | grep -q "144"; }
check_apps()     { "$ADB" logcat -d -s MutterAgent:D | grep -E "status: (Done|Answering)" | grep -qiE "gmail|photos|youtube|chrome"; }
seed_contact()   { sh content query --uri content://com.android.contacts/data/phones --projection display_name | grep -q "$1" && return
  sh content insert --uri content://com.android.contacts/raw_contacts --bind account_type:s:null --bind account_name:s:null >/dev/null
  local id=$(sh content query --uri content://com.android.contacts/raw_contacts --projection _id | tail -1 | grep -oE "_id=[0-9]+" | cut -d= -f2)
  sh content insert --uri content://com.android.contacts/data --bind raw_contact_id:i:$id --bind mimetype:s:vnd.android.cursor.item/name --bind "data1:s:'$1'" >/dev/null
  sh content insert --uri content://com.android.contacts/data --bind raw_contact_id:i:$id --bind mimetype:s:vnd.android.cursor.item/phone_v2 --bind data1:s:$2 --bind data2:i:2 >/dev/null; }
seed_contact "Sarthak" 5552223333; seed_contact "Nancy" 5554445555

printf "task\tresult\toutcome\tactions\tcalls\tseconds\tagent said\n" | tee "$OUT"
want() { [ $# -eq 0 ] || [[ " $* " == *" $1 "* ]]; }
TASKS=("$@")
sel() { [ ${#TASKS[@]} -eq 0 ] && return 0; for t in "${TASKS[@]}"; do [ "$t" = "$1" ] && return 0; done; return 1; }

sel dark_on   && { sh cmd uimode night no >/dev/null; run dark_on "turn on dark theme" check_dark_on; }
sel dark_off  && { sh cmd uimode night yes >/dev/null; run dark_off "turn off dark theme" check_dark_off; }
sel timeout   && { sh settings put system screen_off_timeout 600000; run timeout "set the screen timeout to 2 minutes" check_timeout; sh settings put system screen_off_timeout 1800000; }
sel answer    && run answer "what is 17 times 23?" check_answer
sel sms       && run sms "text Aman Verma saying bench $R" check_sms
sel mom       && run mom "tell Mom on Messages that the benchmark $R is running" check_mom
sel contact   && run contact "add a new contact named Bench$R with phone number 5550001111" check_contact
sel alarm     && run alarm "set an alarm for 6:10 AM" check_alarm
sel timer     && run timer "start a 3 minute timer" check_timer
sel stopwatch && run stopwatch "open the clock and start the stopwatch" check_stopwatch
# From the user's own logs
sel group     && run group "text sarthak and nancy hi" check_group
sel transfer  && run transfer "look up the phone number of Aman Verma and text it to Mom" check_transfer
# Skydive / Stardive demo kinds: write a message, a number question, describe the screen
sel invite    && run invite "write Priya Patel a short message inviting her to dinner at 8 on Friday and send it" check_invite
sel twelve    && run twelve "what is 12 times 12" check_twelve
sel apps      && run apps "what apps are on my home screen?" check_apps
echo "results: $OUT"
