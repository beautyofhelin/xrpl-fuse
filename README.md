# XRPL 14-Day Fuse

A live view of amendment voting on the XRP Ledger, and of the 14-day wait before a change goes live.

Validators vote on each proposed change to the XRP Ledger. Once an amendment has yes votes from at least 80% of trusted validators, the ledger records the time. It turns on 14 days later, and only if that majority holds the whole time. If support drops below the threshold, the majority is cleared and the clock starts over.

This page reads that state straight from a public mainnet node and shows it as it is.

![XRPL 14-Day Fuse on a computer screen](docs/desktop.png)

<p>
  <img src="docs/phone.png" alt="XRPL 14-Day Fuse on a phone" width="260">
</p>

## What you can see

- **Consensus bar.** The latest validated ledger, the majority threshold (yes votes needed out of trusted validations), and how many amendments are in the 14-day window, still voting, or already enabled.
- **The 14-Day Fuse.** Every amendment that currently holds a majority, with a countdown that ticks every second, validator support, when the majority started, and the estimated activation time in UTC and in your own time zone. If nothing holds a majority, the section says so and lists the amendments closest to the threshold.
- **Validator flip simulator.** Pick an amendment and move yes votes up or down. It shows whether the amendment would be above or below the threshold, and, for an amendment in its 14-day window, that losing enough votes to fall below the threshold resets the clock to zero. Nothing is sent anywhere.
- **Amendment explorer.** Filter by All, 14-Day Window, Voting, Enabled or Vetoed, search by name or 64-character hash, and sort. Click any amendment for its full hash, vote bar, status and the majority math.
- **Verify the data yourself.** A panel with the node used, response times, the validated ledger and the raw JSON responses.

## Where the data comes from

- Ledger data: the public [xrplcluster.com](https://xrplcluster.com) node, using `server_info`, `feature`, `ledger` and `ledger_entry` (the Amendments object, which holds the `Majorities` list).
- Yes-vote counts: validator vote tallies published by [XRPScan](https://xrpscan.com/amendments). Public nodes answer the `feature` method without vote counts, because vote details are admin-only.
- Amendment descriptions: the [XRP Ledger Known Amendments](https://xrpl.org/resources/known-amendments) page. An amendment without a description there is shown by name and hash only.

If the live node can't be reached, the page shows the saved snapshot in `data/snapshot.json` and the badge changes from "Live" to "Saved snapshot".

The page refreshes about once a minute and when you press Refresh.

## Check the numbers yourself

```
node scripts/snapshot.mjs --check
```

This saves a fresh `data/snapshot.json` from xrplcluster.com, then reads Ripple's public node `s1.ripple.com` and compares the enabled amendment list and the `Majorities` list. It also checks that the vote tallies agree with the ledger on which amendments hold a majority. It needs Node.js 18 or newer and no packages.

You can also query the ledger directly:

```
curl -s https://xrplcluster.com -H 'Content-Type: application/json' \
  -d '{"method":"ledger_entry","params":[{"amendments":true,"ledger_index":"validated"}]}'
```

The `CloseTime` in `Majorities` counts seconds since 1 January 2000 (the Ripple epoch). Add 946,684,800 to get a Unix time, and add 1,209,600 seconds (14 days) to get the earliest activation time.

## Notes

- The activation time is an estimate. An amendment is enabled by the first flag ledger after the 14 days are over, and flag ledgers are 256 ledgers apart, so it can switch on a few minutes later.
- Yes votes for amendments that are already enabled are the figures recorded around activation, so they can show an older validator count.
- Obsolete amendments are ones newer servers no longer vote for.

## Run it on your computer

No build step and nothing to install. Any static file server works:

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

Tests: `npm test`

## Licence

MIT, see [LICENSE](LICENSE). The Inter and IBM Plex Mono fonts are under the SIL Open Font License; their licences are in `vendor/fonts/`.

Thanks to the operators of the public XRPL nodes (xrplcluster.com and Ripple's s1/s2) and to XRPScan for publishing vote tallies.

Not affiliated with Ripple or the XRPL Foundation. Not financial advice.

Made by [@beautyofhelin](https://x.com/beautyofhelin).
