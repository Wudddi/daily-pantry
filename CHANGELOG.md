# Changelog

This log records application changes. Private inventory, health records and audit events are not release notes and are not published here.

## 2026-12-25

- Added mobile menu controls for editing amounts, replacing foods from inventory, removing a single ingredient and removing a recipe with a confirmation preview. Replacements start unchecked.
- Kept recorded portions separate from remaining recipe quantities during edits. Menu changes preserve actual reports, inventory balances and existing settlement receipts. Pending intake drafts and stale edits require review.
- Protected older intake when a line ID is reused for a different food or unit. New settlements recognize prior debits for removed and re-added foods without combining independent servings.
- Limited automatic food settlement to saved checks and explicit intake reports. Matching prior debits offset the confirmed quantity once. Unchecked, unreported menu lines have no effect on stock.
- Matched moved portions to reports under either their original meal or their displayed meal, including reports added after settlement.
- Added confirmation counts and a settlement basis to dated previews. Duplicate dates and unsubmitted intake drafts block automatic processing. Replacing a food clears its old check while changing the quantity preserves it.
- Updated the checklist, Chat guidance and settlement history to distinguish confirmed portions from older menu-based receipts. Existing receipts keep their original basis.
- Raised the shared inventory limit from 400 to 10,000 records. Current and historical views keep the same IDs, balances, labels, batch notes and accounting links. The header shows how many more records fit.
- Added searchable, paged history for depleted and archived foods and older activity. Restocks reuse matching products while newly prepared batches keep distinct records.
- Protected dated preparation batches with estimated nutrition from product restocks. Finished mochi desserts stay out of the baking ingredient list.
- Made current inventory the default for planning reads. Added targeted history and product searches, revision checks across pages and direct access to previous menu ingredients.
- Retained operation receipts beyond the recent 1,000 changes. Retries of extra consumption now reuse the original request. Conflicting retries, unverifiable old operations and unsafe backup replacements stop for review.

## 2026-12-21

- Added a compact Today/Tomorrow summary to weight and training records. Meal planning, menu edits, menu checks, planning memory and training reads now include fresh analysis from the same private records.
- Compared equivalent working sets, combined sleep and training signals, and reviewed two weeks of complete food reports against weight and activity trends. The review reports missing days and supports explicit goals without changing targets.
- Added remaining carbohydrate and protein amounts for the closest meals on either side of a known workout start. The analysis makes no changes to inventory, intake, training or settlement.
- Added a signed v5 iPhone shortcut with seven-day weight and exercise imports, individual retries and local checkpoints before each of those two queries. The preview distinguishes skipped, interrupted, out-of-window and missing readings. Saved and preview summaries label separately logged weights when Apple Health has no weight for that date.

- Recognize additional Simplified and Traditional Chinese sleep stages and HealthKit names. Unrecognized stages now leave existing sleep untouched while other readings can be reviewed. Users can classify unfamiliar labels locally for a single import.

- Fixed the iPhone shortcut's exercise query by using the stored Exercise Time type with its default unit. V4 can skip exercise or both activity queries, then fill in missing metrics with a separate import.

- Shortcut v3 requests active energy and exercise minutes by day and removes sample counting. It can run one category at a time or skip active energy if a query fails.
- Added editable activity totals before confirmation. Partial imports preserve other saved readings, and duplicate activity totals for the same day are rejected.

- Replaced individual iPhone sample loops with batch extraction in shortcut v2. The preview checks column counts and the end marker while still accepting the original format.
- Pasting the setup URL now shows instructions to finish running the shortcut instead of a date-format error.

- Added a signed iPhone shortcut and an Apple Health page with on-device preview of weight, steps, active energy, exercise minutes and sleep. The user confirms the daily totals before saving.
- Repeated imports update the same Toronto date. Missing values retain their previous reading times. Overlapping device intervals count once, and stale updates require review.
- Meal planning and weight trends include imported readings. Manual weights take precedence and exercise minutes stay separate from training sets, food intake and stock settlement.

## 2026-12-16

- A full menu save can restore an unused cancellation for today or a future date in Toronto under its original ID. Actual intake, supplement reports, historical days, pending drafts and stock settlements stay protected. Restoration changes no inventory.

## 2026-12-14

- Confirm checked portions or a whole meal from the checklist. The preview shows additional intake separately from stock movement. A check alone still changes no stock. Partial reports, unsaved edits and corrections stay in the same view.
- Confirmation uses the current menu, original meal lines, earlier reports and settled amounts. Retries, later meal completion and day-end settlement retain existing debits. A stale confirmation requires a fresh preview.
- Inventory discrepancies and pending item status now have separate lists. Users can explicitly retain a package count for weighed servings. Reports still contribute to nutrition, without guessing package fractions or charging old servings to a later purchase.
- Long product names and activity notes wrap within the mobile inventory page. Recent activity shows the latest changes first and identifies reviewed food without implying a new withdrawal.
- The inventory review list compares reported intake with posted credits by date. Confirmed, already-covered records can be closed with evidence without changing quantities or rewriting debits. Replayed reports stay covered, and changed historical facts reopen review.
- Meal totals now honor explicit skips and corrected quantities. Forecasts for later dates subtract only outstanding earlier meals. Changing a recipe portion and moving part of it to another meal have separate controls.
- Date-specific requests take precedence over temporary and long-term preferences. Recipe changes caused by insufficient stock are excluded from preference learning, and usable familiar meals rank ahead of unavailable combinations.
- The daily screen groups planning tools and settings, shows energy per recipe, and supports moving reported extras for display. Inventory search includes other categories and past products, with quicker access to counts, restocking and planning uses.

- Daily Meals now shows recent menu changes, familiar meals and a menu check. The library uses reported meals from the past 90 days, retains dish portions and distinguishes favorites from hidden combinations.
- Each saved food, recipe portion or time adjustment records a before-and-after comparison. Repeat changes across separate dates can become reviewable suggestions. Pantry shortages, checkmarks, display moves and intake reports do not establish preferences. Users can accept, dismiss or forget feedback.
- Chat can read date-specific planning guidance and store an explicit reason with an edit for one day, a temporary period, ongoing use or a specific ingredient. Inventory items can be set aside for a dish, prioritized, marked for preparation, paused or limited to explicit requests.
- A read-only draft check compares remaining quantities with stock and earlier debits, flags conflicting food uses and previous changes, and checks meal spacing, missing nutrition and optional training times and nutrition ranges. Saving a draft still leaves balances untouched.

## 2026-12-08

- Recognize yellow sugar and plain gelatine labelled with the flavour after the product name.

- Split baking ingredients, pickled vegetables, spices and dried goods into inventory categories. Existing products can be grouped by name or alias and categorized in the editor.
- Added available baking ingredients to the first inventory planning page and to recipe searches when editing meals. The assistant can match a familiar recipe to current stock and scale ingredient nutrition to the planned portion.

## 2026-11-26

- Added a revision-checked, explicit-date settlement path for the current Toronto day from 19:00. It uses the latest saved menu and adjusts prior debits by the difference. Earlier dates and unsubmitted intake drafts are excluded from this path.
- Updated the Daily Meals settings to show when scheduled settlement is allowed. The timing comes from the scheduled task.

## 2026-11-06

- Exposed current personal food checkmarks as read-only advisory context in targeted Chat reads, with canonical row identities, saved timestamps and display-meal placement. Explicit requests to settle selected foods still use actual records and prior accounting credits; checkmarks alone never record intake or deduct stock, and unchecked food is not treated as uneaten.

- Added whole-recipe half, whole and custom portions with an absolute ingredient basis.
- Added transfers of a fraction of a recipe's remaining ingredients between meals, preserving daily totals and dish grouping.
- Added a searchable inventory picker to each meal, with quantity entry and nutrition preview.
- Preserved saved intake drafts when adding food; planning actions remain stock-neutral.
- Added English source copy, project documentation and demo materials, plus a Chinese UI for the owner's private instance. Public exports default to English; both interfaces use the same calculations and accounting. Existing stored units and original user records remain backward compatible.
- Localized displayed units and storage labels without changing saved identifiers. Public export enforces its English default while preserving the private Chinese configuration.
- Added a repeatable checked public-source export, an English copy check, GitHub CI and a standing release process that preserves public commit history.
- Kept canonical calendar keys independent of display language so Chinese meal and training views always receive valid YYYY-MM-DD dates.
- Clarified that checklist calories describe planned food only, while daily nutrition uses reported intake, retained menu portions and counted supplements. Added a read-only comparison for actual-food adjustments, supplement calories and incomplete or historical evidence; personal checks and stock accounting are unchanged.
- Added preview-and-apply food-plan sync. Supported completed meals align to existing actual food, amounts and frozen nutrition; partial meals retain unreported planned food. Unreported meals, actual history, personal checks, supplements, stock and prior accounting remain unchanged.
- Sync previews retain reliable recipe links and warn before removing ambiguous groups. Unsupported meals are left unchanged while independent supported changes can proceed. A pending intake draft requires review, and revision/fingerprint checks plus stable retries prevent stale or duplicate updates.
- Removed the redundant daily-nutrition comparison panel from the checklist. Planned-food labels, checked and unchecked plan totals, and explicit plan sync remain; nutrition calculations and inventory accounting are unchanged.
- Added actual-recipe groups tied to exact reported entry IDs, independent of planned recipes. Two dishes can share an ingredient without moving that ingredient into the wrong dish; unanchored reports stay separate instead of inheriting a recipe from a matching food name or SKU.
- Actual recipes retain their own portion labels and collapsed ingredient lists. Metadata-only grouping preserves original intake, frozen nutrition, personal checks, supplements and stock accounting; plan sync carries proven actual membership into the corresponding planned rows.
- Added a reserved actual-recipe metadata adapter to the existing menu-patch tool for clients with cached tool catalogs. It accepts one isolated grouping patch, validates exact actual-entry membership and retains planned recipes, intake, pending drafts and stock accounting.
- Added saved meal arrangement for individual foods and whole recipes, including checked reminders and already reported food. Arrangement preserves the original food rows, quantities, reports, sources, nutrition snapshots and stock accounting, and keeps pending intake drafts unsubmitted.
- Arranged meal views place each original nutrition contribution exactly once. Proven actual links follow a moved planned row; unrelated reports never move merely because they share a product. Split recipe fragments do not claim the whole recipe's portion, and personal checks keep their original source identities.

## 2026-11-02

- Added named, expandable recipe groups to meal overviews, checklists and nutrition details.
- Preserved ingredient-level quantities, snapshots, actual records and independent side foods.

## 2026-11-01

- Protected later physical inventory counts from historical automatic settlement.
- Kept accounting issues isolated by ingredient and retained differential settlement and retry safety.

## 2026-10-22

- Separated saving and adopting menus from reporting actual intake and stock consumption.
- Preserved food menus when supplements are checked or reported.
- Added shared projection of legacy nested drafts without rewriting original intake or accounting history.
