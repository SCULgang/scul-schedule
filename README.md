# SCUL Schedule

For now, this is a hello world page that tests GitHub Pages and signing in with scul.org. It shows
the signed-in pilot's name, and forgets it when the page is reloaded.

It only reads scul.org's signed reply, without checking the signature. That's fine for showing a
name, but nothing may rely on it.

## Setup

1. **Pages:** in this repository's **Settings → Pages**, set the source to **GitHub Actions** and
   the custom domain to `schedule.scul.org`.
2. **DNS:** add a `CNAME` record from `schedule` to `sculgang.github.io`. Turn on **Enforce
   HTTPS** in the Pages settings once GitHub has issued the certificate.
3. **scul.org:** sign-in works once scul.org's `/graphql/sso` is live and has its signing key. It
   works out where to send pilots from the app's name, so `schedule` needs no registration.

Changes are published when they reach `main`. Sign-in always returns to
`https://schedule.scul.org/auth/callback`, so it can't be tested from another address. Publishing
copies `site/index.html` there.
