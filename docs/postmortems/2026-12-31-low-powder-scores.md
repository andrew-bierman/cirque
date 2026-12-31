# Low powder scores during storms (December 31, 2026)

Alta showed a very low powder score going into a storm. The cause was mostly a training-data mistake that our evals shared, plus two bugs in hand-written code. No test or eval compared a score with a real powder day.

## What went wrong

| Part | Trained or written by hand | Problem | Effect | Fixed in |
|---|---|---|---|---|
| Powder score | Hand-written | Guessed rain from how little snow fell per mm of precipitation, without checking temperature | Cold storms took the 1.8-point rain penalty. Alta mid scored 2.7 instead of 4.4 | #905 |
| Live correction | Fitted from checked forecasts | Meant to use 90 days. A 2,000-row limit left about 2.5 days, all dry at Alta | Storm snow cut by 25%, the most allowed, and weight moved to the driest weather model | #909 |
| Snow amount | Trained (`cirque-3.0-conus`) | Learned from change in snow depth, which is lower than snowfall because snow settles | Forecasts flattened near 14 to 18 cm however big the storm | This change |

## Was it bad training?

Yes, for the snow amount. The US model was trained on 79,421 SNOTEL storm days. The label was how much the snowpack got deeper, and days where it did not get deeper by at least 1.5 cm were dropped (`apps/engine/scripts/colab_train_hrrr_phase2.py`).

People measure new snow on a cleared board, so settling does not hide it. Over 5,394 station-days near Alta and Brighton, depth change caught about 60% of hand-measured storm snow. It read about zero on 17% of days with 5 cm or more.

Days grouped by what the weather models and snow physics forecast, a day ahead, at stations near nine US resorts:

| Physics forecast | Days | Physics | Trained model | Measured by hand |
|---|---:|---:|---:|---:|
| 10 to 15 cm | 87 | 11.7 | 9.3 | 12.4 |
| 15 to 20 cm | 43 | 17.1 | 11.3 | 17.0 |
| 20 to 30 cm | 40 | 23.4 | 13.7 | 22.2 |
| 30 cm or more | 23 | 36.6 | 17.7 | 34.2 |

The trained model made big storms worse than the physics it replaced.

## Was it bad evals?

Yes. They had the information to raise a flag, but not to see the cause.

- **CirqueBench** held out a full unseen winter (11,654 storms), so the split was sound. But it graded against the same settled depth the model learned from. The model looked better than NOAA's forecast because both the label and the grade were too low.
- **It reported averages.** Most days are small. The one storm number, the share of 30 cm days inside the forecast range, was 40% against a target of 80%. The model was promoted anyway.
- **Live verification** does compare each forecast with SNOTEL, using the same depth change. It inherited the same error, and then fed it back through the live correction.
- **The weekly verification job** runs `cirque-engine evaluate` with no data file, which scores made-up storms.
- **Nothing checked the powder score** against a day people would call a powder day.

## What changed

- US storm forecasts move from the trained median to the physics total between 5 and 15 cm. The trained model still sets small snowfalls and the relative width of the range.
- The live correction reads one forecast per day across the season, and counts new snow from the station's water gain as well as its depth.
- `packages/weather-core/evals/powder-days` replays 351 real station days from three winters at seven resorts through the production code. It runs with the package tests on every change. `powder-days.yml` repeats it every Monday in winter on the last 60 days.

On the code before this change the new eval fails: days of 15 cm or more were forecast at 42% of what fell, and 52% of them scored below 4. After it, 66% and 37%.

## Still open

- **Big days are still forecast low.** Picking days by what fell makes any forecast look low, but Jackson Hole, Aspen and Jay Peak are clearly weak: their stations averaged under half of what fell.
- **The model needs retraining** on hand-measured snowfall, or on water gain. The storm lift is a correction, not a cure.
- **Tested one day ahead only, in the US.** The same lift applies to forecasts further out, where it is untested.
- **`noaa_gfs` is HRRR for the first two days** in the US (`gfs_seamless`), so HRRR counts twice. Using real GFS made no measurable difference in this backtest.
- **The score looks forward only.** It ignores snow already on the ground, so it can be low on a morning after a big storm.
- **The eval does not cover** the live correction or wind-blown summit snow. The correction has its own tests.

## Follow-up the same day: outside the US and storm ranges

The lift only ran for US weights, so elsewhere the headline was about half of its own hourly rows (#927). Storm ranges were also broken (#928): the lift multiplied the trained low, middle and high by one factor, turning 0 / 15 / 36 cm into 0 / 60 / 143.

The lift now applies to every model, and as it takes over, the range takes its shape from the hourly physics range, held between 0.3 and 0.5 times the middle below and 1.8 and 2 times above. The limits were set from US days, then checked on 1,876 station days of measured new snow in Japan, Switzerland and Austria (day-ahead, 2023-24 and 2024-25):

| Outside the US | Before | After |
|---|---:|---:|
| Snow forecast for days forecast at 15 cm or more, as a share of what fell | 58% | 79% |
| Snow forecast for days of 15 cm or more, as a share of what fell | 51% | 63% |
| Mean error on days with 10 cm or more of physics snow | 9.0 cm | 8.0 cm |
| Range holds what fell, same days | 76% | 83% |

On US 2024-25 days the change was neutral. Canada, Scandinavia and the southern hemisphere were not checked. `tests/storm-consistency.test.ts` fails if a headline falls below its hourly rows or a storm range is flat or starts at zero.
