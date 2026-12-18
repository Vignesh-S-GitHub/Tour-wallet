# TourWallet

**Plan Together. Spend Smarter.**

TourWallet is a mobile-first PWA for trip budgeting, expense splitting, advances, payment tracking and day-by-day itineraries.

## Accounts and trip data

- Create an account with a display name, username and password, or continue as a guest. Your username and display name work across devices. Private trips, preferences and guest data stay in each browser. Export a JSON backup to move private trips.
- Cloudflare D1 stores account records, protected password verifiers, recovery code digests and hashes of session tokens. Save the recovery code shown at signup. **Settings & Backup → Password recovery** generates a replacement after confirming your password. **Forgot password?** accepts a recovery code from any device, issues a replacement and revokes previous sign-in sessions.
- New passwords use 15–128 characters, and the account form asks you to confirm what you typed.
- From **Settings & Backup → Delete account**, confirm your password to erase your own online credentials and revoke sessions. This closes shared trips you organize, removes your shared payment profile and clears your account workspace on the current device. Other travelers keep the trip history they received.
- All sign-ins use Cloudflare D1. Guest mode is available without creating an account.
- Open **Trip Overview → Delete trip** to remove a trip and its records from your workspace. Keep a separate backup if you need to restore it later.

## Cross-device group invitations

1. In an organizer’s trip, open **Members & Invitations → Share trip invitation** and send the short link or trip code privately to your travelers.
2. Each traveler signs in or creates an account before opening and joining a live invitation. On a new device, sign in and reopen the invitation to connect to the shared trip under the same member name. Organizers can still create private trips as guests. Members who open a shared trip online see the same trip details, names, shared expenses, splits, advances, payment status and itinerary edits.
3. Online changes are pushed to open devices. Saved trips catch up automatically after reconnecting or returning to the foreground. Shared trips can be read offline and edited when connected. Local trips remain editable offline.
4. Travelers who already joined before account-only invitations can keep using their saved membership on that browser.

The organizer can pin a meetup in **Itinerary**. The location and optional time appear in the Home itinerary preview. Each traveler can set their own RSVP in **Members**, where the group sees the live totals. In **Settlements**, use **Copy summary** to share an outstanding-balance list.

Cloudflare Workers and D1 store the encrypted baseline, roster, changes and shared payment profiles. A Durable Object signals open browsers when there is a change. Each group edit is saved in order and checked against its authenticated traveler. The browser sends a PBKDF2-derived proof over HTTPS. The Worker protects its verifier with a per-account salt and a Worker secret. Personal expenses, receipts and expense notes stay on the device. An active account session is required for shared reads, live events, payment photos and edits made by signed-in travelers. Password reset revokes those sessions. Guest organizers use a separate room credential. Exported backups keep local trip records without live invitation credentials. Deleting the organizer’s trip online closes the invitation and clears the shared records and QR photos from the service. Travelers keep their saved copies.

For offline sharing, use **Download file**. Travelers can then send a join reply, which the organizer can accept from **Members & Invitations**.

## Run locally or publish

Use Node.js 24.

```sh
npm ci
npm test
npm run dev
```

Run `npm run build` and `npm run preview` to check the production PWA. Open it once online before testing offline reload or using the browser’s install option. The GitHub Actions workflow builds and publishes the static app on pushes to `main` when GitHub Pages uses GitHub Actions as its publishing source.

The roster and account API runs from `worker/roster.mjs` and imports `worker/accounts.mjs`. Apply `worker/schema.sql`, `worker/accounts.sql`, and `worker/account-lifecycle.sql` to D1 in that order. Bind the database as `DB`, set `APP_ORIGIN` to the exact Pages origin, and configure the rate-limit binding `WRITE_LIMIT`. Set `AUTH_PEPPER` to a randomly generated secret of at least 32 bytes and preserve it across deployments. Bind the SQLite Durable Object class `TripEvents` as `TRIP_EVENTS`. To use a different Worker, set `VITE_ROSTER_API` to its base URL when building the frontend.

## Money and exports

- Shared expenses count toward the trip budget and create balances between travelers. Group-fund expenses use the fund and do not create debts to the organizer. Personal expenses stay out of trip spending and settlements.
- Confirmed advances fund the trip. Reported payments reserve their amount until the recipient confirms receipt.
- Open **Members & Invitations → QR Setup (Payments)** to upload and preview a UPI QR photo. Save it to keep it with the trip. Organizers and travelers who join with a device payment credential can share their QR with travelers in a live trip. Older traveler memberships can save and download their own photo on their device.
- Members can save a QR image with its original format extension and scan it in a UPI app. **Open UPI app** uses the recipient’s UPI ID when provided. TourWallet records the payment status separately. Amounts use integer paise.
- **Settings & Backup** supports a JSON backup, CSV ledger and PDF report.
