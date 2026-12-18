# FaceGate — the teacher's dashboard

This repository is the dashboard app itself, ready to serve.

- Entry: `index.html` (the dashboard). `/` serves it.
- Service worker cache: `facegate-admin-v16`
- **No camera and no face capture here, by design.** This tree contains no
  `face-engine.js`, no `.onnx` models and no `vendor/ort`: 15 MB of weights that
  no page here could use. A face is taken on the kiosk and nowhere else.

## Vercel

- Framework Preset: **Other**
- Build Command: `node build.mjs admin` (it writes `assets/js/env.js` from the
  environment and leaves the files alone, because this tree is already built)
- Output Directory: `.`
- Environment variables: none needed.

Firebase keys are not environment variables: they live in `assets/js/config.js`
and both apps read the same file, so the two projects talk to the same Firebase
project.

## What is in here

Students, groups (a name, a start time and weekdays, for organising students
and their counts — attendance is taken for every student the moment the camera
recognises him, at any hour), the month's attendance, fees, strangers, and exams
with a per-group marks grid. The store and its Firebase mirror are the same files the
kiosk uses.
