# TourWallet

**Plan Together. Spend Smarter.**

TourWallet is a guest-first, mobile-first PWA for trip budgets, advances, expense splitting, UPI settlement tracking and itineraries.

## Run locally

Use Node.js 24. From this folder run:

```sh
npm ci
npm test
npm run dev
```

To test PWA installation and offline reload, run `npm run build` and `npm run preview`. Open the preview while online so the service worker can cache the app. Installation uses the browser's install option when supported. The welcome screen opens on a first visit and remains available at `#/welcome`. Start as a guest to create a trip, or explore the optional Ooty sample trip. The sample lives only on your device and can be removed from its trip overview.

Local mode stores trips, receipts, payment records and settings in IndexedDB. In local mode, you can add travelers when creating the trip or from **Members & Invitations**. Their shares and settlements are tracked on your device. Cross-device invitations, live sync and Google sign-in require shared mode. To remove a local trip, open its **Trip Overview**, select **Delete trip**, and confirm. This removes the itinerary, expenses, receipts and payment records from that device. The JSON backup includes local trip records and cached attachments. Restoring a backup adds missing trips to that device and keeps any existing trip with the same ID. It does not publish the restored records.

## Enable shared trips

1. Use a dedicated Supabase project. Apply `supabase/migrations/202612060001_tourwallet.sql` using the Supabase SQL editor or CLI.
2. Enable Anonymous Sign-ins in Supabase Authentication. Set appropriate signup rate limits before opening guest access to the public.
3. Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Use the browser-safe publishable key. Start or rebuild the app after changing either value.
4. For Google support, configure the Google Auth provider, enable manual identity linking and add the full deployed site URL, including the repository subpath and trailing slash, to the allowed redirect URLs. Set the Google OAuth callback URL to the one shown in your Supabase Google provider settings. Existing guests can link from Settings. On a fresh device, choose **Sign in with Google** to access trips from a previously linked profile.
5. Start a new shared trip after configuring the backend. Invite another browser profile using the generated code or link. The organizer can set their UPI QR and ID from **Members & invitations → Payment profile**.

The migration enables trip membership policies, private Storage for QR codes and receipts, and Realtime for trip changes. The app queues edits in IndexedDB and retries on reconnect or from Settings. A valid shared invitation requires connectivity to join the first time.

## Publish to GitHub Pages

Push the contents of this folder to the root of a GitHub repository with a `main` branch. Under **Settings → Pages**, select **GitHub Actions** as the source. For shared mode, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` as repository Actions variables. The included Pages workflow installs dependencies, runs the finance tests, builds and deploys the static site. Without the variables, it deploys in local mode.

## Financial behavior

- Budget spending includes shared and group-fund expenses. Personal expenses are kept in expense history and do not affect the trip budget or settlements.
- Confirmed advances are tracked as contributions. They are never travel expenses. When an expense uses the group fund, it reduces the available fund without generating a personal debt to the organizer.
- The sender reports a payment or the recipient records cash. A reported payment reserves its amount. The recipient confirms it before it changes the contribution or settlement balance.
- The organizer can record their own advance directly as own funds. An uploaded UPI QR image belongs to its recipient. Android UPI redirection uses the recipient's configured UPI ID with the entered amount. A return from a payment app changes no payment state.
- Settlements are recommendations based on confirmed payments and shared expenses. All ledger and split amounts use integer paise.

## Exports

Use **Settings & backup** to download a JSON backup, a trip PDF or a CSV with expenses and payment history.
