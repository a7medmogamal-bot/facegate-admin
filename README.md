# FaceGate — teacher dashboard

The teacher's site: students, attendance, fees, unknown faces, exam grades, and
enrolling a face from the laptop camera.

## Deploying it

Import this repository in Vercel and change nothing. Plain static site at the
root: no framework, no build command, no output directory, no environment
variables.

## Sign-in

Firebase Authentication's own Google provider. There is no OAuth client id to
set: the site's domain only has to be listed in the Firebase project under
Authentication → Settings → Authorized domains.

## What this repository does not contain

No camera kiosk page. The kiosk is a separate site, and the two meet only
through Firebase.
