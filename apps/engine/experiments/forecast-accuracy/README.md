# Forecast accuracy on winters nothing had been tested on

Issue #915. The question was whether the day-ahead snowfall forecast can be made more accurate, and
how to test that without waiting for `conus-2027-h1`.

## What changed in the forecast

1. **The trained snowfall layer is off for US resorts.** The forecast is the weather-model blend
   with the existing terrain and snow-ratio steps (`usesTrainedSnowLayer` in
   `packages/weather-core/src/forecast.ts`). Resorts outside the US are untouched.
2. **The low-high range is as wide as measured snowfall scatters**
   (`widenSnowRangeToMeasuredScatter` in `packages/weather-core/src/physics.ts`). For a total of
   `m` cm the high end is at least `m + 2.4 * sqrt(m)` and the low end is at most
   `m * 0.3 * clamp((m - 4) / 12, 0, 1)`. The middle number does not move.

Both were fixed, with their pass bars, in a comment on #915 before the two test winters were
scored. Both passed.

## Result on the two test winters, scored once

78,550 day-ahead station-days at 642 stations with hand-measured snowfall, 1,370 of them with
15 cm or more. Full output: `results-archive-winters.txt`.

| | 2021-22 (57,075 days) | Nov 2022 - Jan 2023 (21,475 days) | Both |
|---|---|---|---|
| Typical miss, served | 0.770 cm | 0.945 cm | 0.818 cm |
| Typical miss, changed | 0.763 cm | 0.937 cm | 0.810 cm |
| Miss on 15 cm+ days, served | 8.54 cm | 11.86 cm | 9.52 cm |
| Miss on 15 cm+ days, changed | 8.33 cm | 11.69 cm | 9.33 cm |
| Range held the measured total, served | 56.8% | 53.2% | 55.7% |
| Range held the measured total, changed | 88.4% | 85.2% | 87.4% |
| Measured total below the low end, served | 31.6% | 31.3% | 31.5% |
| Measured total below the low end, changed | 3.2% | 3.0% | 3.1% |

"Range held" counts days with 1 cm or more forecast. The range is meant to hold 8 days in 10.

- Typical miss, changed minus served, both winters: -0.008 cm, 95% range -0.011 to -0.005
  (stations resampled 1,000 times). The bar was "not above zero". This is a 1% gain: removing the
  layer costs nothing and the point forecast is not meaningfully more accurate.
- Range score (pinball loss at the low, middle and high numbers), changed minus served: -0.051
  (95% -0.057 to -0.044) and -0.061 (95% -0.070 to -0.053). The bar was "below zero in each
  winter, and the range holds 75% to 90%".
- At the 7 stations that sit at resorts (1,262 days, too few to be a bar): typical miss 1.551 to
  1.525 cm and 2.801 to 2.761 cm; range held 55.7% to 82.1% and 52.7% to 79.5%.

## What was tried on the development winters and did not clearly help

Jan-Apr 2024 and winter 2024-25: 106,150 station-days, 727 stations.

- Changing the blend weights: 1% or less on the typical miss. A fitted blend had the lowest miss
  and caught less of the big-day snow (57% against 62%).
- Real GFS in place of `gfs_seamless`, which is a copy of HRRR for the first two days: better at
  low stations, worse at the 7 resort stations (correlation 0.803 to 0.791).
- Median of the models instead of the weighted mean: lower typical miss, worse on big days.
- Correcting each model's precipitation for the height gap between its terrain and the station,
  fitted on SNOTEL gauge liquid (165,810 station-days, 812 sites): correlation up by 0.001 to
  0.007.
- A fixed site factor learned from the previous winter: site bias carries over only weakly
  (correlation 0.42 between winters).
- Scaling the forecast up where it runs low (west above 2,200 m gets 90% of measured snow): the
  big-day miss falls and the typical miss rises by about the same share.

Where the error is: with the measured liquid in place of the forecast liquid the typical miss
falls from 1.18 to 0.73 cm. Most of the miss is how much precipitation the models put at the
station. Day-ahead correlation with measured snowfall is 0.75 to 0.84 across the four winters,
and no combination of these four sources moved it by more than 0.01.

## Limits

- 25 to 36 hours ahead only. The range rule is also applied to 48 hour, 7 day and later daily
  totals, where it has not been measured; it can only widen them.
- ECMWF in the test winters is the 00/12 UTC run at 6 hour steps from WeatherBench2. Production
  has hourly data from four runs a day.
- The test ran on the source list served until 2027-01-01 (ECMWF, HRRR, NBM and `gfs_seamless`).
  #946 then swapped in real GFS and added the Canadian and German models. Those two are not in
  the archives used here. On the development winters with real GFS in the blend the trained layer
  still made it worse (-0.015 and -0.010 cm, 95% ranges below zero).
- Labels are volunteer and NWS hand measurements, mostly below resort elevation.
- Nothing here was measured outside the US.
- `ecmwf_ifs` (9 km) and `gfs_global` are servable from Open-Meteo but have no multi-winter
  day-ahead archive; they can only be judged going forward.
- Both test winters are now spent. `conus-2027-h1` was not touched.

## Data and how to rerun

All inputs are public. Forecast runs 25 to 30 hours ahead (ECMWF 25 to 36) are read at each
station from HRRR, GFS and NBM GRIB2 on AWS (`noaa-hrrr-bdp-pds`, `noaa-gfs-bdp-pds`,
`noaa-nbm-grib2-pds`), ECMWF IFS 0.25 degree from WeatherBench2 (to January 2023) and ECMWF open
data (2024 on). Labels are ACIS daily snowfall and liquid with the observation hour, and SNOTEL
daily precipitation from AWDB.

The archive pipeline was checked against the stored Open-Meteo responses behind the old 80-station
corpus: on 10,964 shared station-days the blend correlates 0.989 with the Open-Meteo blend and
scores the same (2.04 against 2.01 cm).

```sh
python3 labels.py                                   # ACIS labels by state and window
python3 points.py                                   # points.json
python3 extract.py hrrr 2021-11-15 2022-04-10       # also gfs, nbm, ifs (ifsod from 2024)
sh drive.sh 2021-11-15_2022-04-10 /path/to/main main
sh drive.sh 2021-11-15_2022-04-10 /path/to/branch cand
python3 score.py "2021-22=res_..._main.jsonl.gz,res_..._cand.jsonl.gz"
```

`run.ts` feeds each station-day to `generateResortForecast` as an Open-Meteo response, so what is
scored is the code that serves. NBM GRIB2 stores alternate rows reversed
(`alternativeRowScanning`); `extract.py` undoes that. `results-sha256.txt` holds the hashes of
the four scored result files.
