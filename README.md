# FaceGate — teacher dashboard

The teacher's site: students, attendance, fees, unknown faces, exam grades, and
enrolling a face from the laptop camera.

## Deploying it

Import this repository in Vercel and change nothing. Plain static site at the
root: no framework, no build command, no output directory, no environment
variables. The Google client id, when there is one, is set in
`assets/js/config.js`, not in Vercel.

## What this repository does not contain

No camera kiosk page. The kiosk is a separate site, and the two meet only
through Firebase.
