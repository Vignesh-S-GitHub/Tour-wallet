# TourWallet

**Plan Together. Spend Smarter.**

TourWallet is a mobile-first PWA for trip budgeting, expense splitting, advances, payment tracking and day-by-day itineraries.

## Accounts and trip data

- Create a username and password or continue as a guest. Each account and the guest workspace have their own trips and preferences in this browser. Use **Settings & Backup** to switch between them.
- Password verification uses a salted PBKDF2 verifier on the device. Accounts and passwords do not travel across devices. Export a JSON backup to move trip records to another browser or account.
- Open **Trip Overview → Delete trip** to remove a trip and its records from your workspace. Keep a separate backup if you need to restore it later.

## Cross-device group invitations

1. In an organizer’s trip, open **Members & Invitations → Share trip invitation** and send the short link or trip code privately to your travelers.
2. Each traveler can join from a username account or guest workspace. A short invite connects the whole trip across devices. Members who open the trip online see the same trip details, names, shared expenses, splits, advances, payment status, and itinerary edits.
3. For existing short-link trips, the organizer opens the trip once to activate full sync. Travelers with an offline invitation can open the short link to connect their local copy. Older device memberships without a write credential can read the live trip and can use a new workspace to join with editing access. If a traveler has earlier local entries that differ from the shared trip, TourWallet keeps a separate local copy in My Trips.
4. Online changes are pushed to open devices. The app checks for missed changes after reconnecting or returning to the foreground. Existing shared trips can be read offline. Shared edits require a connection. Trips created for offline use remain editable on the device.

Cloudflare Workers and D1 store the encrypted baseline, roster, changes and shared payment profiles. A Durable Object signals open browsers when there is a change. Each group edit is saved in order and checked against its authenticated traveler. Passwords, personal expenses, receipts and expense notes stay on the device. Deleting the organizer’s trip online closes the invitation and clears the shared records and QR photos from the service. Travelers keep their saved copies.

For offline sharing, use **Download file**. Travelers can then send a join reply, which the organizer can accept from **Members & Invitations**.

## Run locally or publish

Use Node.js 24.

```sh
npm ci
npm test
npm run dev
```

Run `npm run build` and `npm run preview` to check the production PWA. Open it once online before testing offline reload or using the browser’s install option. The GitHub Actions workflow builds and publishes the static app on pushes to `main` when GitHub Pages uses GitHub Actions as its publishing source.

The roster API runs from `worker/roster.mjs` with the D1 schema in `worker/schema.sql`. Bind the database as `DB`, set `APP_ORIGIN` to the exact Pages origin, and configure a write rate-limit binding named `WRITE_LIMIT`. Bind the SQLite Durable Object class `TripEvents` as `TRIP_EVENTS`. To use a different Worker, set `VITE_ROSTER_API` to its base URL when building the frontend.

## Money and exports

- Shared expenses count toward the trip budget and create balances between travelers. Group-fund expenses use the fund and do not create debts to the organizer. Personal expenses stay out of trip spending and settlements.
- Confirmed advances fund the trip. Reported payments reserve their amount until the recipient confirms receipt.
- Open **Members & Invitations → QR Setup (Payments)** to upload and preview a UPI QR photo. Save it to keep it with the trip. Organizers and travelers who join with a device payment credential can share their QR with travelers in a live trip. Older traveler memberships can save and download their own photo on their device.
- Members can save a QR image with its original format extension and scan it in a UPI app. **Open UPI app** uses the recipient’s UPI ID when provided. TourWallet records the payment status separately. Amounts use integer paise.
- **Settings & Backup** supports a JSON backup, CSV ledger and PDF report.
