#!/bin/sh
# Real (virtual) audio devices for the end-to-end test, instead of Chrome's fake devices (which replace the tab
# picker's audio too) and its fake prompt (which stops tab capture from starting). PulseAudio with:
#   speakers   the default output: what the browser plays (the test records its monitor);
#   micfeed    a sink the test plays tests/fixtures/me-mic.wav into;
#   mic        the default input: micfeed's monitor as a real source (Chrome lists no monitor sources).
# The socket is outside /tmp: the browser runs in a jail with its own /tmp here (PULSE_SERVER points to it).
set -e
mkdir -p "${PULSE_DIR:-/home/user/.pulse}"
pulseaudio --check 2>/dev/null || pulseaudio -D --exit-idle-time=-1
mods=$(pactl list short modules)
echo "$mods" | grep -q "sink_name=speakers" || pactl load-module module-null-sink sink_name=speakers sink_properties=device.description=speakers >/dev/null
echo "$mods" | grep -q "sink_name=micfeed" || pactl load-module module-null-sink sink_name=micfeed sink_properties=device.description=micfeed >/dev/null
echo "$mods" | grep -q "source_name=mic " || echo "$mods" | grep -q "source_name=mic$" || pactl load-module module-remap-source master=micfeed.monitor source_name=mic source_properties=device.description=mic >/dev/null
echo "$mods" | grep -q "socket=${PULSE_DIR:-/home/user/.pulse}/native" || pactl load-module module-native-protocol-unix socket="${PULSE_DIR:-/home/user/.pulse}/native" auth-anonymous=1 >/dev/null
pactl set-default-sink speakers
pactl set-default-source mic
echo "audio: speakers (output), mic (input, fed through micfeed), socket ${PULSE_DIR:-/home/user/.pulse}/native"
