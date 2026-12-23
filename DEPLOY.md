# Publishing GasTrace on LUKSO

Everything GasTrace serves lives under **gastrace.chainintegrate.it**, on the same server as Cross_Chain and
account.chainintegrate.it: the admin page (static files, `admin/www`) and the relayer (`/gcr/`, a local
service on port 8789). The steps are in order; each says where it runs.

**Done for the demo on 2026-11-13** (steps 0 to 6; step 6, the extension's catalog, in extension 0.4.3): DNS `gastrace` →
the server's address; factory `0xA128e7162fa8Dc779bf31EF569F06B53a499A50e` (block 8774243) and register
implementation `0x3075ED17F09E0006cECC0D7e67Fe7E7A4Dc95b00`, both verified on the explorer; Argonia
Gas Tecnici's register `0xEae1a8B84977694e5c9925028a23599bc345b801` (block 8774282), owned by its
ChainIntegrate account `0xC335aFd1d95fA790DE419e9BCe482d9B8BC1D773`; relayer
`0xDC84b301024A4d1735Ad59616023e0C74F07f100` on port 8789; the site with its certificate, every check
of step 5 as expected; app release v0.2.0. The factory was then handed to ChainIntegrate's Universal
Profile `0x4a2605796e0d91A9667d6E30365aEEC384C48c27` (`transfer-factory`), and the operator page lists the
demo register. App release v0.2.1 followed, with the update notice: the relayer announces it from
`/etc/gcr-relayer/app-release.json` (`appReleaseFile` in its configuration). On 2026-11-14 and 15 the
external review's fixes were deployed ([docs/security-review-2026-11.md](docs/security-review-2026-11.md)):
app releases up to v0.2.4 (signed in the protected `release` environment), the relayer with its journal
in `/var/lib/gcr-relayer` (the systemd unit installed again), extension 0.5.1 on the owner's computer. On 2026-11-16 extension 0.6.0: the owner's requests are
confirmed only on an administrator computer of the account (the demo account has administrator keys
only).

**Version 2, online on 2026-11-20** (steps 8 and 9): factory `0xd60146C03f288fCeEEdB90731f162fF57F7ebdd2`
(block 8803983, 2026-11-17) and register implementation `0xaC0D8EffB68C5FE9F291dd34570dD2f6c53026af`,
verified and owned by ChainIntegrate's profile; the page, the guide and the relayer (`ffe5f52`, with the
handover watch from block 8803983) on the server; extension 0.6.1 with version 2 in its catalog; app
release v0.3.0. Version 1's factory and demo register are no longer used. Steps 2 to 7 below are the
first installation, kept as the procedure for a new server; on this server they are done.

**Since then**: the read proxy through ChainIntegrate's node and app 0.3.1 (step 10); the handover alert
addresses set from the operator page and the account's name in the page; on 2026-12-21 and 22 the
privacy notice (step 5), app 0.3.2 and 0.3.3 on Google Play with the demonstration register (step 11):
the review passed, closed testing open. On 2026-12-23 app 0.3.6 released, on Google Play's closed
testing, and announced in `/etc/gcr-relayer/app-release.json` (until then the file still said 0.3.1).

| Part | Where | Port |
|---|---|---|
| Admin page | nginx, root `/var/www/gas-cylinder-registry/admin/www` | none (static) |
| Relayer | systemd `gcr-relayer`, `127.0.0.1:8789`, nginx `/gcr/` | 8789 (local only) |
| Already on the server | Cross_Chain relayer 8787, sponsor service 8788, up-onboarding creation service 8811 | |

## 0. Checks on the server

```bash
sudo ss -ltnp | grep -E ':8789\b' || echo "8789 free"     # must print "8789 free"
sudo ss -ltnp                                              # what listens today, for reference
node -v                                                    # v20 or later, in /usr/bin (not under /root or /home)
nginx -v                                                   # 1.18 or later
```

If 8789 is taken, pick another free port and use it in step 4 (`listen.port` in the relayer's config) and
step 5 (`proxy_pass` in the site file).

## 1. DNS

An `A` record (and `AAAA` if the server has IPv6) for `gastrace.chainintegrate.it`, pointing to the same
address as `crosschain-lukso.chainintegrate.it`.

## 2. Factory and register (on your computer, owner tools)

From a clone of this repository, with Node.js 20 or later: `npm ci`. ChainIntegrate's key file
(`chainintegrate.keystore.json`, see `docs/owner-tools.md`) needs a little LYX: the factory costs a few
million gas once, a register about half a million.

```bash
node scripts/owner.js deploy-factory --network lukso        # version 2 (--version 1 only for the old demo)
node scripts/owner.js create-registry --network lukso --name "<the company's name>" --symbol <SYMBOL> \
  --owner <the ChainIntegrate account's address>
```

- `--owner` is the address of the ChainIntegrate account that will manage the register from the page.
- No data password and no recovery code here: the supplier makes them at the first sign-in in the admin
  page (since review X-02; the demo register of 2026-11-13 was made the earlier way, with them).
- `gcr-registry.json` now holds the factory's address and block: they go into the page and the app (step 3).

### Publish the contracts' source on LUKSO's explorer (once, after the factory)

Anyone can then check that the deployed contracts are this repository's. It needs the development
dependencies (the compiler) in the owner tools' folder:

```bash
cd ~/gastrace-tools && git pull && npm ci
npx hardhat run --network luksoMainnet scripts/verify-lukso.js
```

It verifies the registry implementation and the factory (registries are clones of the implementation: the
explorer shows them as its proxies) and prints their explorer pages.

### Hand the factory to ChainIntegrate's profile (once, for the operator page)

```bash
cd ~/gastrace-tools && git pull
node scripts/owner.js transfer-factory 0x4a2605796e0d91A9667d6E30365aEEC384C48c27
```

It checks that the address is a Universal Profile and asks for its last six characters; the step is final.
From then on registers are created at `https://gastrace.chainintegrate.it/operator.html`, signed and paid
by ChainIntegrate's profile in its wallet (LUKSO's extension or UP Wallet); `create-registry` no longer
works with the key file.

## 3. The factory into the page and the app (in this repository)

`admin/admin-config.json`: `factory` and `factoryBlock` from `gcr-registry.json`. Then:

```bash
node scripts/build-admin.js     # admin/www, committed: the server serves it from its clone, with no build
git add admin && git commit -m "Admin page: LUKSO factory" && git push
```

`app/app-config.json` needs the factory too (`factory`: the app checks that a setup code's register is
one of its registers; the phone learns its register from the setup code); after this step a new app
release gives the drivers the APK that talks to gastrace.chainintegrate.it.

## 4. The relayer (on the server)

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin gcr-relayer
sudo git clone --filter=blob:none --no-checkout https://github.com/ChainIntegrate/gas-cylinder-registry.git /var/www/gas-cylinder-registry
cd /var/www/gas-cylinder-registry
sudo git sparse-checkout set --no-cone '/relayer/' '/shared/' '/admin/www/' '/tools/nginx/'
sudo git checkout main
cd relayer && sudo npm ci --omit=dev

sudo install -d -m 700 -o gcr-relayer -g gcr-relayer /etc/gcr-relayer
sudo -u gcr-relayer node /var/www/gas-cylinder-registry/relayer/relay.js new-key /etc/gcr-relayer/relayer.key   # prints the relayer's address
sudo install -m 600 -o gcr-relayer -g gcr-relayer /var/www/gas-cylinder-registry/relayer/config.example.json /etc/gcr-relayer/config.json
sudo nano /etc/gcr-relayer/config.json            # "factory": the address from step 2
```

The RPC: ChainIntegrate's node with an access key made for this service only (as up-onboarding's), in a file
only the service reads. The app and the pages read through the relayer's `/gcr/rpc`, which forwards
to this node (step 10): the public node (`https://rpc.mainnet.lukso.network`) works too, but leaves
availability, limits and the users' addresses to it.

```bash
sudo install -m 600 -o gcr-relayer -g gcr-relayer /dev/null /etc/gcr-relayer/rpc-url
sudo nano /etc/gcr-relayer/rpc-url                # one line: the RPC URL
sudo install -m 600 -o gcr-relayer -g gcr-relayer /etc/crosschain-relayer/smtp.env /etc/gcr-relayer/smtp.env
sudo cp /var/www/gas-cylinder-registry/relayer/gcr-relayer.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now gcr-relayer
sudo journalctl -u gcr-relayer -n 5               # "relayer 0x… on chain 42, …, mail on", "listening on http://127.0.0.1:8789"
# the unit makes /var/lib/gcr-relayer (StateDirectory) for the relayer's journal
curl -s http://127.0.0.1:8789/gcr/info
```

Send the relayer's address a few LYX (it pays every operation; it e-mails when below 0.5 LYX).

## 5. The site (on the server)

Certificate first: nginx refuses an `ssl` server without it, so first the port 80 block alone.

```bash
sudo sed -n '/^server {/,/^}/p;/^}/q' /var/www/gas-cylinder-registry/tools/nginx/gastrace.chainintegrate.it.conf | sudo tee /etc/nginx/sites-available/gastrace.chainintegrate.it
sudo ln -sf /etc/nginx/sites-available/gastrace.chainintegrate.it /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/gas-cylinder-registry/admin/www -d gastrace.chainintegrate.it

sudo cp /var/www/gas-cylinder-registry/tools/nginx/gastrace-security-headers.conf /etc/nginx/snippets/
sudo cp /var/www/gas-cylinder-registry/tools/nginx/gastrace.chainintegrate.it.conf /etc/nginx/sites-available/gastrace.chainintegrate.it
sudo nginx -t && sudo systemctl reload nginx
```

Checks (from the server, through nginx on the machine itself):

```bash
R="--resolve gastrace.chainintegrate.it:443:127.0.0.1 --resolve gastrace.chainintegrate.it:80:127.0.0.1"
curl -sI $R https://gastrace.chainintegrate.it/ | grep -i -E "^HTTP|content-security-policy|x-frame"   # 200
curl -s  $R https://gastrace.chainintegrate.it/gcr/info                                               # the relayer's info
for u in /.git/config /admin-config.json /../relayer/relay.js; do curl -s $R -o /dev/null -w "$u %{http_code}\n" https://gastrace.chainintegrate.it$u; done   # 404 each
curl -s $R -o /dev/null -w "%{http_code} %{redirect_url}\n" http://gastrace.chainintegrate.it/      # 301 to https
```

**The privacy notice** (`privacy.html`, `privacy-en.html`, the URL given to Google Play): the holder's
name is added by nginx from a file on the server only, never in the repository. Without the file the page
says just "ChainIntegrate".

```bash
sudo cp /var/www/gas-cylinder-registry/tools/nginx/gastrace-privacy.example.conf /etc/nginx/snippets/gastrace-privacy.conf
sudo nano /etc/nginx/snippets/gastrace-privacy.conf     # the real name in place of "First Last"
sudo nginx -t && sudo systemctl reload nginx
curl -s $R https://gastrace.chainintegrate.it/privacy.html | grep -o "<p>ChainIntegrate[^.]*"
```

The notice states 14 days for the access logs: Ubuntu's default `/etc/logrotate.d/nginx` (`rotate 14`);
change the page if that changes.

## 6. The extension's catalog (up-onboarding, in its own conversation)

In `extension/shared/catalog.js`, project `gas-cylinders`: `CYLINDER_FACTORY` = the factory's address and
`sites: ["gastrace.chainintegrate.it"]`; then a release of the extension (a released version never changes)
and its update on the owner's computer. Done in extension 0.4.3 (2026-11-13) for version 1, in extension
0.6.1 (2026-11-20) for version 2 (its factory, domain and requests).

## 7. First use

0. The supplier opens https://gastrace.chainintegrate.it/ with its account: "GasTrace non è ancora attivo"
   and "Richiedi l'attivazione" (an e-mail to info@chainintegrate.it with the account's address).
   ChainIntegrate creates the register from the operator page and adds its alert address (step 9, 5).
1. https://gastrace.chainintegrate.it/ → "Accedi con ChainIntegrate Account". The first time: "Prepara i
   dati del registro" (the data password, the 24 words written down, both confirmed); afterwards, the data
   password.
2. **Settings**: the company's name and the supplier's e-mails. **Customers**: the customers and refill plants.
3. **Phones**: the driver's app scans the setup QR, shows its code; authorize it; type the data password on the phone.

## 8. Version 2 of the contracts (on your computer, owner tools)

The factory of version 2 ([DESIGN.md §6](DESIGN.md)) was deployed on its own, with its own config file;
the version 1 factory and the demo register stayed as they were.

```bash
cd ~/gastrace-tools && git pull && npm ci
node scripts/owner.js deploy-factory --version 2 --network lukso --config gcr-v2.json
FACTORY=<the address it prints> npx hardhat run --network luksoMainnet scripts/verify-lukso.js
node scripts/owner.js transfer-factory 0x4a2605796e0d91A9667d6E30365aEEC384C48c27 --config gcr-v2.json
```

- The deployment is about 5.6 million gas, paid by ChainIntegrate's key (`chainintegrate.keystore.json`):
  well under 1 LYX.
- `deploy-factory` refuses a config file that already has a factory, so `gcr-registry.json` (version 1)
  is never overwritten. `gcr-v2.json` holds the new factory's address, block and version.
- `verify-lukso.js` recognises version 2 (`VERSION()`) and verifies `GasCylinderRegistryV2` and
  `GasCylinderRegistryFactoryV2`.
- `transfer-factory` hands the factory to ChainIntegrate's profile, as for version 1 (it asks for the last
  six characters of the address).

Tried on 2026-11-17 against a local chain with the same commands (deploy, a second deploy refused,
transfer to a Universal Profile).

Done on LUKSO mainnet on 2026-11-17: factory [`0xd60146C03f288fCeEEdB90731f162fF57F7ebdd2`](https://explorer.execution.mainnet.lukso.network/address/0xd60146C03f288fCeEEdB90731f162fF57F7ebdd2) (block 8803983), register implementation
[`0xaC0D8EffB68C5FE9F291dd34570dD2f6c53026af`](https://explorer.execution.mainnet.lukso.network/address/0xaC0D8EffB68C5FE9F291dd34570dD2f6c53026af), both sources verified; owned by ChainIntegrate's profile
`0x4a2605796e0d91A9667d6E30365aEEC384C48c27` (checked on the explorer: `owner`, `VERSION` 2,
`registryCount` 0).

## 9. Version 2 online (on the server, then GitHub and the extension)

The page, the app 0.3.0 and the relayer work with version 2 only: once the server is updated, the version
1 demo register no longer opens in the page. Done on 2026-11-20 (steps 1 to 3; the configuration was
copied to `config.json.v1` before the change). In this order:

**1. The server**: the page and the relayer, with the version 2 factory.

```bash
cd /var/www/gas-cylinder-registry && sudo git pull --ff-only
(cd relayer && sudo npm ci --omit=dev)
sudo nano /etc/gcr-relayer/config.json
```

In the file: `"factory": "0xd60146C03f288fCeEEdB90731f162fF57F7ebdd2"`, and two new entries,
`"watchFromBlock": 8803983` (where the handover watch starts) and `"handoverAlerts": {}` (filled in step
5). Then:

```bash
sudo systemctl restart gcr-relayer
sudo journalctl -u gcr-relayer -n 5 --no-pager      # "factory 0xd601…", mail on
curl -s https://gastrace.chainintegrate.it/gcr/info  # "factory": "0xd60146C0…"
```

**2. The extension**: ChainIntegrate Account 0.6.1 or later (up-onboarding's `extension-v0.6.1`, with
version 2 in its catalog) on the supplier's computers; with an older one the page's requests are
refused.

**3. The app**: publish the release `v0.3.0` on GitHub (the "release" job signs the APK after approval),
then announce it to the phones in `/etc/gcr-relayer/app-release.json` (version `0.3.0` and the APK's
link; no restart needed).

**4. A trial** with a test register of sample data (the operator page, then the page and a phone),
before the supplier's.

**5. The supplier's register**, after their activation request (the page's "Request activation"
e-mail): create it from the operator page for the account address in the e-mail; the page then asks, as
its last step, the e-mail for the handover alerts (the one the request came from, or the one they give),
signed in the profile's wallet. The list of registers shows what each still needs (the alerts, the
supplier's first sign-in, a phone). Then answer the request: "GasTrace is active".

## 10. The read proxy and app 0.3.1

From app 0.3.1 and the page of the same commit, the app and the pages read the chain only through the
relayer (`/gcr/rpc`), which forwards to the node in `/etc/gcr-relayer/rpc-url`. On the server:

```bash
cd /var/www/gas-cylinder-registry && sudo git pull --ff-only
(cd relayer && sudo npm ci --omit=dev)
sudo nano /etc/gcr-relayer/rpc-url        # one line: ChainIntegrate's node URL with its token for GasTrace
sudo systemctl restart gcr-relayer
sleep 5; sudo journalctl -u gcr-relayer -n 3 --no-pager
curl -s -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' https://gastrace.chainintegrate.it/gcr/rpc
# {"jsonrpc":"2.0","id":1,"result":"0x2a"}
```

Then publish the release `v0.3.1` and announce it in `/etc/gcr-relayer/app-release.json`. Phones with
0.3.0 keep reading LUKSO's public node until they update. A phone still set up on the version 1 demo
register shows "Register no longer in use" and "Set up again".

## 11. Google Play, the privacy notice and app 0.3.3

Done on 2026-12-21 and 22 ([docs/play-store.md](docs/play-store.md)): the app on Google Play with the same
release key (Play App Signing from the `.p12`, PEPK), internal testing with 0.3.2, then 0.3.3; the store
listing, the declarations and the privacy notice's URL; the review passed and closed testing is open.

On the server, once:

```bash
cd /var/www/gas-cylinder-registry && sudo git pull --ff-only
sudo cp tools/nginx/gastrace.chainintegrate.it.conf /etc/nginx/sites-available/gastrace.chainintegrate.it
sudo tee /etc/nginx/snippets/gastrace-privacy.conf > /dev/null <<'SNIP'
sub_filter '<!--holder-->' ' (<the holder's name>)';
sub_filter_once on;
SNIP
sudo nginx -t && sudo systemctl reload nginx
```

The demonstration register (sample data only, `0x934B10e6f505FFCc8e77e66D7a0118Ae14cfD37f`): in
`/etc/gcr-relayer/config.json`, `"demoRegistries": { "0x934B…D37f": { "perDay": 30, "mailTo":
["info@chainintegrate.it"] } }`, then `sudo systemctl restart gcr-relayer`. Its demonstration code was made
with `node scripts/owner.js demo-code <setup code>` (in `~/gastrace-tools`), its phone authorized from that
register's admin page, the code given only in the Play Console's access details.

## Every update

```bash
cd /var/www/gas-cylinder-registry && sudo git pull --ff-only
(cd relayer && sudo npm ci --omit=dev) && sudo systemctl restart gcr-relayer      # when relayer/ or shared/ changed
sudo cp relayer/gcr-relayer.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl restart gcr-relayer   # when the unit changed
sudo git log -1 --format="%h %s"                  # the clone belongs to root: git needs sudo here
```

The page is served from the clone (`admin/www`) with `Cache-Control: no-cache`: a pull is enough.

After an app release (its build attached the APK and the `.aab`): upload the `.aab` to the Play Console's
testing track, then write the version and the APK link in `/etc/gcr-relayer/app-release.json` (from
0.3.5 every phone shows the notice: those from Google Play open the Play Store, the others download the APK) ([relayer/README.md](relayer/README.md#announce-a-new-app-release)).
The first time, also add `"appReleaseFile": "/etc/gcr-relayer/app-release.json"` to
`/etc/gcr-relayer/config.json` and restart the relayer.
