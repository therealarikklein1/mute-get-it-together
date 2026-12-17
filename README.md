# MUTE — Get It Together

One-tap 3D stacking game: rebuild a MUTE shampoo bottle slice by slice on a real shower ledge.

- Play: https://therealarikklein1.github.io/mute-get-it-together/
- Site: `docs/index.html` (single self-contained file, built from `src/`)
- Build: `npm install && VITE_PUBLIC_URL=https://therealarikklein1.github.io/mute-get-it-together/ npx vite build --outDir build-pages`, then copy `build-pages/index.html` to `docs/`.
- Backend: Supabase project `mute-get-it-together`, edge function in `supabase/functions/game`.
- Discount code: table `settings`, key `discount_code`.
- Music: add `docs/audio/the-flakers-i-got-your-back-bro.mp3` to enable the soundtrack.
