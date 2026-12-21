# Apple Health in Daily Pantry

Open **Apple Health** in your signed-in pantry using iPhone Safari. Under **Set up the iPhone shortcut**, copy the setup link, download the shortcut, and open the file from Downloads. Review its actions. Paste the link when asked if you want to open the import page after each run. Leaving it blank enables clipboard-only use.

Run the shortcut on an unlocked iPhone. Allow read access to the categories you want. The shortcut replaces the local clipboard with selected readings and requests a five-minute expiration. In your own pantry, choose **Paste and preview**, check the values, then **Confirm import**. Native paste and a local text file are also supported. Do not paste the raw sample text into a chat or a third-party service.

The shortcut contains no account identifier, token or built-in destination. The optional address must be an HTTPS site root followed by `#apple-health`. No health data travels in a link. Shortcuts reads Health on the phone. The web page processes samples locally, then sends only confirmed summaries through the existing signed-in, same-origin health route. There is no background upload. Missing or stale readings can be refreshed by running the shortcut again.

## How to interpret the values

- Daily imports cover today and yesterday in Toronto. The seven-day options include today and the six preceding Toronto dates. Today may be incomplete. The latest recorded weight for each day is converted to kg. A separately logged weight takes precedence in the chart. If an Apple reading is absent, the summary shows the separate weight with its own label.
- Overlapping steps are estimated, preferring Watch readings and then iPhone readings. Non-overlapping intervals still contribute.
- Versions 3 through 5 request daily totals for active energy and exercise minutes from Shortcuts. Totals may differ from Health when sources overlap. Compare them with Health, then use **Check or adjust activity** to change or skip a value before confirming. Each imported day must retain at least one reading.
- Sleep includes overlapping asleep stages only once and excludes in-bed and awake samples. Stages separated by up to 90 minutes share a wake date. The earlier night's value is omitted when the rolling query may have missed its start.
- If a sleep stage cannot be identified, the preview skips sleep for the entire import to prevent an incomplete night from replacing a saved reading. Other metrics remain available. You can classify a short, unfamiliar label on the device for that import only. Resolve all labels to recompute sleep. If unsure, leave them undecided. Raw labels and choices are kept out of the save request.
- Exercise minutes cannot identify workouts or reconstruct sets. Keep detailed training records separately. Workout calories can already be included in active energy.
- A new snapshot replaces fields for its date. A missing reading retains its prior value and original capture time. A repeated submission cannot add a second copy. No food or supplement records change.

## Integration

Install **Daily-Pantry-Health-v5.shortcut**. Choose **Sync all** for daily imports. **Skip exercise minutes** explicitly omits that query. Use **Fill weight and exercise (7 days)** to retry both metrics without querying steps, energy or sleep. Each reading stays on its original date. Check the preview before saving, as new values replace the same fields on matching dates.

If Shortcuts stops at Weight or Exercise Time, return to the import page within five minutes and paste the partial result. The shortcut saves a local checkpoint before each of these queries. If weight stops the run, **Exercise minutes only (7 days)** can still read exercise independently. Use **Weight only (7 days)** for the reverse case. An empty preview cannot be saved. When a category returns no data, check that it has recent readings in Health and that Shortcuts can read it. The importer cannot distinguish missing access from absent samples. [Manage Health access on iPhone](https://support.apple.com/guide/iphone/iph5ede58c3d/ios).

V5 adds a `DP5|capture-time|daily|steps energy sleep weight exercise` header or a `week` window with weight, exercise or both. The final field lists the selected categories. Only completed queries with readings add data blocks. A checkpoint replaces the final `|END` with `|PAUSE:weight` or `|PAUSE:exercise`. Selection, interruption state and raw samples stay local. The preview never substitutes a training session for Exercise Time, inserts a missing zero or copies a manual measurement into an Apple Health field.

Versions 3 and 4 use a `DP3|capture-time` header, one `|kind` per selected nonempty query and a final `|END`. The importer matches corresponding column lengths. There is no sample-count action. Daily energy and exercise blocks contain just the group start and value, without ending times or sources. A second total for the same metric and Toronto date fails validation. Weight, steps and sleep keep their v2 columns.

The v2 shortcut retrieves properties in batches from each Health query. Its clipboard text starts with `DP2|capture-time`. Each `|kind|count` block contains newline-separated lists with a line containing just `|` between columns. Weight has start and value. Sleep has start, end and stage. Activity has start, end, value and source. The query units are kg, count, kcal and minutes. Times include an offset. The parser checks column lengths and the `|END` marker before offering a preview. Device labels only influence overlap priority when their count matches. The original `DP1|capture-time` row format still works. The import page also accepts a JSON daily snapshot or an array of one to seven snapshots. The following example is fictional.

```json
{"date":"2025-03-17","capturedAt":"2025-03-17T18:00:00-04:00","weightKg":72.3,"steps":5320,"activeKcal":227,"exerciseMinutes":25,"sleepMinutes":420}
```

When Chat reads the first planning inventory page, `healthContext.appleHealth` includes up to seven recent imported dates. Check `capturedAt` and any field-specific `earlierAsOf` values. Use `read_health_records` for other dates. The integration reads the last confirmed import. It cannot query a phone directly.

The generic English and Chinese templates in `lib/apple-shortcut.json` were signed through [Shortcuty](https://github.com/Shortcuty/Signing-Server-API-Documentation). The installer serves the configured language as a downloadable file. No signing service receives user data when installing or running it. The test suite pins each asset's digest. Check the actions and import question against the source when replacing an asset, and validate on a physical iPhone before relying on the results.
