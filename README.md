# TourWallet

**Plan Together. Spend Smarter.**

TourWallet is a mobile-first PWA for trip budgeting, expense splitting, advances, payment tracking and day-by-day itineraries.

## Accounts and trip data

- Create a username and password or continue as a guest. Each account and the guest workspace have their own trips and preferences in this browser. Use **Settings & Backup** to switch between them.
- Password verification uses a salted PBKDF2 verifier on the device. Accounts and passwords do not travel across devices. Export a JSON backup to move trip records to another browser or account.
- Open **Trip Overview → Delete trip** to remove a trip and its records from your workspace. Keep a separate backup if you need to restore it later.

## Cross-device group invitations

1. In an organizer’s trip, open **Members & Invitations → Share trip invitation**. Copy the link or download the invitation file and send it privately to the traveler.
2. The traveler opens the link or imports the file from **Join Trip**. They enter their name and save a trip copy in their account or guest workspace.
3. In their copy, they open **Members & Invitations → Send join reply** and send the link or file back to the organizer.
4. The organizer opens that reply in the workspace they used to invite the traveler and accepts it. The traveler then appears in the organizer’s member list and can be included in new expense splits.

The invitation carries the itinerary, membership list, shared expenses, payment records and organizer UPI ID if set. It excludes personal expenses, receipts, expense notes and payment QR images. Each device edits its own copy. The join reply is the only update applied to the organizer’s copy through this exchange. Links use a URL fragment. Larger invitations can be sent as files.

## Run locally or publish

Use Node.js 24.

```sh
npm ci
npm test
npm run dev
```

Run `npm run build` and `npm run preview` to check the production PWA. Open it once online before testing offline reload or using the browser’s install option. The GitHub Actions workflow builds and publishes the static app on pushes to `main` when GitHub Pages uses GitHub Actions as its publishing source.

## Money and exports

- Shared expenses count toward the trip budget and create balances between travelers. Group-fund expenses use the fund and do not create debts to the organizer. Personal expenses stay out of trip spending and settlements.
- Confirmed advances fund the trip. Reported payments reserve their amount until the recipient confirms receipt.
- UPI opens the user’s payment app when configured. TourWallet records the payment status separately. Amounts use integer paise.
- **Settings & Backup** supports a JSON backup, CSV ledger and PDF report.
