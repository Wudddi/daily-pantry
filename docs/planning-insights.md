# Meal and training planning notes

Open **Weight progress** or **Training records** and choose Today or Tomorrow. Expand the evidence for dated sets, sleep comparisons and weight change. The app calculates the notes on the server when a view or planning tool reads the records. There is no scheduled job, separate import or stored profile. Apple Health contributes only the snapshots the user imported. A morning weigh-in reported to Chat takes precedence over a second weight imported for the same date.

## Chat workflow

1. Read the first page of `read_food_inventory` with `targetDate` for a new day or `read_food_plan_edit_context` for a change. Use `planningInsights` alongside the current preferences, actual reports and available stock. The first page of `read_planning_memory` also includes it.
2. Call `check_food_plan` with the proposed plan, patch or saved plan ID. Supply `trainingTime` only for a known local start. The optional `trainingMeals` response identifies the nearest remaining meal strictly before and after the start, in menu order for ties. Each side and each nutrient may be unknown. Check duration before describing the later meal as post-workout.
3. Before proposing training, call the first list page of `read_health_records` with the intended `targetDate`. List date filters limit the returned records. The analysis uses its own lookback. An exercise filter narrows comparisons without narrowing recovery history. Check the actual sets and how the user feels before discussing changes.

Menu checks and training reads accept an explicit `weightGoal` of `maintain`, `lose` or `gain` and an optional daily `foodKcalRange` excluding supplements. Omit either when unknown. These temporary inputs let Chat compare observed direction and food averages with the user's stated goals. The menu's separate `targets` can cover the entire day.

## Evidence and limits

The private, uncached GET route at `/api/planning-insights` uses the authenticated owner's inventory and health revisions. The cutoff is the earlier of today and the requested Toronto date. A future plan can guide timing and exercise selection. Future completed rows cannot establish progress. Missing sessions do not establish rest days. Failed reads, missing values and recorded zeros remain distinct.

- **Strength.** Compare the latest two completed dates in 84 days for the same normalized movement, equipment and load basis. Select one heaviest working set per day, using repetitions to break ties. Convert known pounds to kilograms and preserve per-hand loads. Exclude warmups, ambiguous loads and assisted movements. Conflicting load, repetition and effort changes give a mixed result. Show up to three comparisons with planned exercises first.
- **Recovery.** Flag sleep at least an hour below the prior 14-day median when four prior readings exist, a run of three training days ending today or yesterday, or declines in a majority of recent comparisons with at least two declines. Performance requires a latest observation within seven days and a previous one within 28 days. Two signals prompt a check-in. A single poor night never triggers an automatic training adjustment.
- **Energy.** Compare the two previous 14-day windows, excluding the day in progress. Count one complete food record per day. Exclude supplements, pending drafts, assumed meals, partial records and incomplete calorie totals. Show the coverage and count of days containing estimates. Require ten complete days in the recent window and a weight comparison to assess the pattern. Compare 14-day weight means with six weigh-ins per window, falling back to seven-day means with three each. Intake and activity deltas need ten observations per window for each metric. Only activity captured after the end of the recorded day counts.
- **Review thresholds.** Flag changes that meet both the absolute and relative thresholds. These are 0.5 kg and 1% for weight, 200 kcal and 10% for intake, 1,500 and 20% for steps, and 100 kcal and 20% for active energy. They are product display rules. They cannot establish a diagnosis, calorie requirement or optimal training load.

The analysis has no write path. It never adds workout calories to active energy, changes a target, saves a suggestion as a workout, posts actual food or settles stock.
