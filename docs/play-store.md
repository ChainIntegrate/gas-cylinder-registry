# The drivers' app on Google Play

How the GasTrace app is published on Google Play (internal testing first), and the answers for the Play
Console's declarations. The Play Console account is ChainIntegrate's (a personal developer account, the
same that hosts the ChainIntegrate Account app). The APK on GitHub stays as an alternative.

| | |
|---|---|
| App name | **GasTrace** |
| Package name | **`it.chainintegrate.gascylinders`** (the same as the APK already installed: final) |
| Default language | Italian (it-IT) |
| Type, price | App, free |
| Files | `gastrace-v<version>.aab` attached to each release (from 0.3.2), signed with the release key |

## Signing (before uploading any file)

Google must hold **the same key** as the APK's (the release key, a PKCS#12 file, alias `gascylinders`), so
that the Play Store's app installs over the APK the drivers already have: Play Console → Test and release →
App integrity → App signing → "Change key" (while installs are 0%) → "Provide a copy of the app signing
key". On the computer that holds the `.p12`, with Java:

```bash
keytool -list -v -keystore gascylinders.p12 -storetype PKCS12        # alias and SHA-256
java -jar pepk.jar --keystore=gascylinders.p12 --alias=gascylinders --output=output.zip \
  --include-cert --rsa-aes-encryption --encryption-key-path=encryption_public_key.pem
```

Upload `output.zip`, **Save** once it shows as uploaded, then check that the "classic key" SHA-256 on the
page is the `.p12`'s; delete `output.zip`. The `.aab` is signed in CI with the same key (the `release`
environment's secrets), so the upload key is the signing key.

## Internal testing

Test and release → Internal testing → Create a new release → upload `gastrace-v<version>.aab` → Save and
publish; Testers: the drivers' Google accounts (the phones' accounts), then the **join link** for them.
Until the store listing and review are complete the app shows as "it.chainintegrate.gascylinders
(unreviewed)"; the first time the Play Store may say "Item not found" for up to a couple of hours.

An app installed from Google Play is updated by it: from 0.3.2 the app reads its installer (`DeviceKey`
plugin, `installer`) and shows no update notice when it is `com.android.vending`. Phones with the APK
keep the notice.

## Declarations (App content)

**Permissions.** Internet only. The barcode scanner is Google's code scanner (ML Kit through Google Play
services): the app has no camera permission. No location, no contacts, no storage permission.

**Data safety** (what leaves the phone):

| Data type (Play's category) | Collected | Shared | Why | Notes |
|---|---|---|---|---|
| Email address (Personal info) | Yes | No | App functionality | The addresses a document's e-mail goes to (the customer's, the company's, up to three typed), sent to ChainIntegrate's service, which sends the e-mail; kept in its journal until sent (at most 7 days), then only "sent to n recipients" |
| Other user-generated content (App activity) | Yes | No | App functionality | The documents (cylinders, movements, customer): encrypted on the phone and recorded encrypted on a public blockchain (LUKSO); the e-mail's facts (company, customer's name, cylinders) sent in plain text to ChainIntegrate's service to write the e-mail |
| Device or other IDs | Yes | No | App functionality | The phone's own key's public address: it signs the documents and is public on the blockchain |
| Diagnostics (App info and performance) | Yes | Yes (Google) | Analytics | Google's ML Kit scanner sends diagnostic data to Google |

- Encrypted in transit: **Yes** (HTTPS to ChainIntegrate's service; the documents are also encrypted end to
  end).
- No location, no financial information, no contacts, no photos or files, no health data.
- Deletion: the documents recorded on the blockchain cannot be deleted (they are encrypted; only the
  company's data password opens them); the service's journal deletes itself after 7 days. The answer to
  "Do you provide a way for users to request that their data is deleted?" is the supplier's and
  ChainIntegrate's decision, with the privacy notice (P-01).
- The app has no ads and no in-app purchases; it creates no account (a phone is set up by the company,
  with a setup code from its admin page).

**Other questions.** Ads: no. Financial features: none (no balances, no payments, no cryptocurrency
exchange: the company never holds LYX). Government app: no. Health: no. Target audience: 18 and over
(company drivers). Content rating questionnaire: a business tool with no user-generated public content
(expected PEGI 3 / Everyone).

**Privacy policy URL.** `https://gastrace.chainintegrate.it/privacy.html` (English:
`privacy-en.html`): GasTrace's notice (P-01), the holder's name added on the server ([DEPLOY.md](../DEPLOY.md#5-the-site-on-the-server)).

**App access** (needed before closed testing and production, not for internal testing). The app works only
on a phone set up with a register's setup code and authorized by its owner. Google's reviewers need
instructions that work without contacting anyone: a demonstration register with sample data, a phone
setup code that stays valid, and a register owner that authorizes new phones automatically, or a
reviewer phone already authorized. To prepare before closed testing. The Console's form cannot be saved
without ticking "the access details give full access", so it waited for the demonstration code (app
0.3.3, [docs/app.md](app.md#setting-up-a-phone-once-with-the-owner)):

1. The demonstration register: a register with sample data only, never a customer's.
2. `node scripts/owner.js demo-code <its setup code>` (the data password asked and checked): authorize
   the phone code it prints from that register's admin page (Phones), never revoke it.
3. `"demoRegistry": "<address>"` in `app/app-config.json` (built into the app: a release), and in the
   relayer's `config.json` `"demoRegistries": { "<address>": { "perDay": 30, "mailTo": ["info@chainintegrate.it"] } }`.
4. The Console's access details, in English: name "Demonstration phone", no user name or password, and
   in "any other information": *"No account. Open GasTrace, tap "or type it" under step 1, paste this
   demonstration code and tap Confirm: the phone opens a test register with sample data, ready to use
   (no fingerprint needed). Try Stock count, Delivery / collection, Check a cylinder (e.g. AR-300).
   Code: GCRDEMO1:…"*; tick the box.

**Status (2026-12-22).** Store listing, declarations and access details (the demonstration code, app
0.3.3) done; the review passed and the **closed test (Alpha)** is open. Testers join from
`https://play.google.com/apps/testing/it.chainintegrate.gascylinders` with a Google account on the
closed test's list ("Become a tester", then "Download it on Google Play"); internal testing stays
available, its list separate.

**Closed testing before production.** A new personal developer account needs a closed test with at least
12 testers for 14 days in a row before production (check in the Console for this app).
