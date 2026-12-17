# Make it sound — OP-XY MIDI studio

A one-button browser instrument companion for Teenage Engineering OP-XY. The home screen contains only the round **Make it sound** button; press and hold it to open settings.

## Run locally

```sh
npm install
npm run dev
```

Open the localhost URL printed by Vite in **desktop Google Chrome**. Run the production checks with `npm test` and `npm run build`.

## Desktop app and releases

Installers for Windows x64 and macOS (Intel x64 and Apple Silicon arm64) are published under the repository's **Releases**. Download the Windows `.exe` installer or the matching macOS `.dmg`/`.zip`.

The desktop app runs locally and does not require Chrome. On Windows it bundles and starts the WASAPI helper when you select 8-channel capture; set the OP-XY Line input as the Windows default recording device first. On macOS, audio channel availability depends on the OP-XY macOS audio driver and the channels exposed by the system input. Both desktop builds offer MIDI controller randomization and never generate or send notes.

Release builds are unsigned. Windows may show a SmartScreen warning; macOS may require confirming the app with Finder's **Open** command. Signed/notarized distribution requires platform signing credentials and is not configured in this repository.

To publish a new release, push a version tag such as `v0.1.11`. GitHub Actions runs tests and builds the Windows installer plus macOS Intel and Apple Silicon DMG/ZIP files, then attaches them to a GitHub Release.

## Connect an OP-XY

1. Connect the OP-XY to the computer using a data-capable USB-C cable.
2. Open the installed desktop app or the Vite localhost URL in desktop Chrome. Press and hold the app button; in settings, connect the OP-XY MIDI output.
3. Configure OP-XY System → USB for 8-channel audio and route each instrument track to its own USB channel. Refresh audio inputs, select the OP-XY input, and allow audio. On macOS, grant microphone access to Make it sound in System Settings → Privacy & Security → Microphone. Chrome's audio permission is separate from MIDI permission.
4. Confirm the settings show 8 input channels. If the device name was hidden before permission, refresh the input list after allowing audio. If no OP-XY input appears, check that the operating system lists it as an audio input; a MIDI connection alone does not provide audio capture.
5. Tap **Make it sound** to randomize and send MIDI controller values. The app never sends notes and does not alter sequencer steps.

Web MIDI is available only in supported browsers and secure contexts. This app checks for HTTPS or localhost and reports when Web MIDI or permission is unavailable. Desktop Chrome on Windows, macOS, and Linux is the target; browser and OS behavior can vary, so compatibility is not guaranteed without testing the connected setup.

On Windows, if Chrome reports only 2 channels even though the OP-XY Windows recording endpoint is configured for 8, run `powershell -NoProfile -ExecutionPolicy Bypass -File .\opxy-wasapi-bridge.ps1` from the repository folder. Keep that PowerShell window open, then choose **USE WINDOWS 8-CHANNEL CAPTURE** in Settings. The helper captures the Windows default recording endpoint through WASAPI and exposes only per-channel analysis measurements over `127.0.0.1:47831`; it binds to loopback and does not send audio over the network. Set OP-XY as the Windows default recording device before starting it. The packaged Windows app starts and stops this helper automatically.

The app analyzes audio input independently from MIDI output. It calculates RMS level, spectral centroid, low/mid/high balance, and 24 log-spaced frequency bands for each available input channel. Five full-screen visual layers map these measurements into separate frequency ranges; they stay still when no signal is being captured rather than inventing audio activity. The first tap attempts to start audio capture if it is not already active. On Windows desktop the app uses the WASAPI bridge; in Chrome it uses the selected or system-default input. On macOS, the app first requests exactly eight channels and falls back to the best available channel count; diagnostics include the track's reported channel range. Per-track CC values are randomized from that lane's measured spectrum, and the optional documented EQ control uses the average spectrum across channels. Without an audio stream, values are randomized without spectrum guidance. If Chrome exposes only a stereo input, it cannot separate eight tracks through Web Audio; use the Windows WASAPI helper above or a host OS audio path that exposes eight channels to the browser. If audio works in the host OS but not in an embedded preview, open the localhost URL directly in desktop Chrome, which needs its own permission to access the device.

The optional **Sound enhancer** in Settings offers Warm, Punch, and Bright presets using app-side compression, tone shaping, and soft saturation. It is off by default. When enabled, processed input is played through the computer's default audio output; use headphones and do not route that output back into the OP-XY input. In the Windows desktop app, eight-channel analysis remains on WASAPI while a separate browser audio stream handles the audible effect; if the operating system will not open a second input stream, analysis continues and the app reports that the enhancer could not start. This is local monitoring only: it does not change the synth's internal sound, modify projects, or send MIDI effect commands.

The visualizer accepts both the current 24-band WASAPI data and older bridge responses containing only low/mid/high levels. For older responses, its five layers are approximate and the analyzer stays connected instead of dropping the input.

If Chrome lists OP-XY but reports `NotReadableError` / “Could not start audio source”, the operating system or audio driver is refusing to open the input. Check that OP-XY works as an input in system sound settings, allow microphone access for desktop apps, close other audio applications, and disable exclusive-mode access for the device if enabled.

For joint troubleshooting, open Settings → Device diagnostics, run **START AUDIO TEST**, and use **COPY DIAGNOSTICS** to share the local report. It includes browser support, input labels, capture errors, actual channel count, signal levels, and MIDI output state; it does not include raw device IDs.

The active OP-XY project and sequencer steps are not read back over standard USB MIDI. The app sends controller messages only: it never generates notes, changes sequencer steps, or imports project files over MTP. MTP is a separate file-transfer mode, not the live MIDI transport.

## Track and MIDI details

- The eight lanes follow OP-XY's usual role layout: drums, drums, bass, pluck, lead, soft pluck, strings, pad. These are control lanes only; they do not generate note data.
- The default channel numbers are editable starting points, not a claim that OP-XY tracks map to those MIDI channels. Set them to match the OP-XY MIDI configuration.
- CC 7 volume and CC 10 pan are sent per lane. Each lane has four configurable CC slots, with CC 46 preselected as the documented generic track parameter. Other slots are user-configurable and only work when the chosen CC is supported by the device; they are not labeled as specific effects.
- The optional EQ control randomizes documented CC 90 on MIDI channels 1–4. Reserved volume, mute, pan, global OP-XY, and MIDI channel-mode CCs are blocked from per-track slots.
- The app does not inspect whether a project is empty or read/write its sequencer. It sends no note-on or note-off messages.

## References

- [OP-XY getting started](https://teenage.engineering/guides/op-xy/get-started) — track roles and sequencing.
- [OP-XY MIDI references](https://teenage.engineering/guides/op-xy/midi-references) — documented MIDI control changes.
- [OP-XY connectivity](https://teenage.engineering/guides/op-xy/com) — USB audio channel configuration and MIDI connectivity.
- [Web MIDI API](https://developer.mozilla.org/en-US/docs/Web/API/Web_MIDI_API) — permission and secure-context requirements.
- [Nodestar OP-XY Song Loader](https://github.com/Nodestar/music.nodestar.se) — example of dividing a MIDI song across eight roles.
- [euxy](https://github.com/brentvatne/euxy) — Web MIDI sequencer reference for scheduling and panic behavior.
