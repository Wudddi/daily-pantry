# Apple Health in Daily Pantry

Open **Apple Health** in your signed-in pantry using iPhone Safari. Under **Set up the iPhone shortcut**, copy the setup link, download the shortcut, and open the file from Downloads. Review its actions. Paste the link when asked if you want to open the import page after each run. Leaving it blank enables clipboard-only use.

Run the shortcut on an unlocked iPhone. Allow read access to the categories you want. The shortcut replaces the local clipboard with up to two days of samples and requests a five-minute expiration. In your own pantry, choose **Paste and preview**, check the values, then **Confirm import**. Native paste and a local text file are also supported. Do not paste the raw sample text into a chat or a third-party service.

The shortcut contains no account identifier, token or built-in destination. The optional address must be an HTTPS site root followed by `#apple-health`. No health data travels in a link. Shortcuts reads Health on the phone. The web page processes samples locally, then sends only confirmed summaries through the existing signed-in, same-origin health route. There is no background upload. Missing or stale readings can be refreshed by running the shortcut again.

## How to interpret the values

- Today and yesterday use Toronto dates. Today may be incomplete. The latest recorded weight for a day is converted to kg. A separately logged weight takes precedence in the chart.
- Overlapping intervals for steps, active energy and exercise time are estimated, preferring Watch readings and then iPhone readings. Non-overlapping intervals still contribute. The shortcut cannot access the Health app's exact source priority. Compare the preview with Health on first use.
- Sleep includes overlapping asleep stages only once and excludes in-bed and awake samples. Stages separated by up to 90 minutes share a wake date. The earlier night's value is omitted when the rolling query may have missed its start.
- Exercise minutes cannot identify workouts or reconstruct sets. Keep detailed training records separately. Workout calories can already be included in active energy.
- A new snapshot replaces fields for its date. A missing reading retains its prior value and original capture time. A repeated submission cannot add a second copy. No food or supplement records change.

## Integration

If a previous shortcut is still processing individual readings, stop that run and install **Daily-Pantry-Health-v2.shortcut**. Wait for the new shortcut to finish before pasting. The setup link itself cannot be imported.

The v2 shortcut retrieves properties in batches from each Health query. Its clipboard text starts with `DP2|capture-time`. Each `|kind|count` block contains newline-separated lists with a line containing just `|` between columns. Weight has start and value. Sleep has start, end and stage. Activity has start, end, value and source. The query units are kg, count, kcal and minutes. Times include an offset. The parser checks column lengths and the `|END` marker before offering a preview. Device labels only influence overlap priority when their count matches. The original `DP1|capture-time` row format still works. The import page also accepts a JSON daily snapshot or an array of one to seven snapshots. The following example is fictional.

```json
{"date":"2025-03-17","capturedAt":"2025-03-17T18:00:00-04:00","weightKg":72.3,"steps":5320,"activeKcal":227,"exerciseMinutes":25,"sleepMinutes":420}
```

When Chat reads the first planning inventory page, `healthContext.appleHealth` includes up to seven recent imported dates. Check `capturedAt` and any field-specific `earlierAsOf` values. Use `read_health_records` for other dates. The integration reads the last confirmed import. It cannot query a phone directly.

The generic English and Chinese templates in `lib/apple-shortcut.json` were signed through [Shortcuty](https://github.com/Shortcuty/Signing-Server-API-Documentation). The installer serves the configured language as a downloadable file. No signing service receives user data when installing or running it. The test suite pins each asset's digest. Check the actions and import question against the source when replacing an asset, and validate on a physical iPhone before relying on the results.
