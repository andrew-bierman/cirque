#!/bin/sh
# usage: drive2.sh WINDOW REPO SUFFIX   runs prepared cases through the forecast code in REPO, 8 shards
W=$1; R=$2; S=$3; export CANDS="{}"; export PATH=/root/.bun/bin:$PATH
cd /content
[ -f cases_$W.jsonl.gz ] || python3 build_cases.py $W || exit 1
cd $R/apps/engine/experiments/forecast-accuracy
for k in 0 1 2 3 4 5 6 7; do bun run.ts /content/cases_$W.jsonl.gz /content/res_${W}_${S}_$k.jsonl $k/8 2>>/content/harness_${W}_$S.log & done
wait
cat /content/res_${W}_${S}_?.jsonl | gzip > /content/res_${W}_$S.jsonl.gz && rm /content/res_${W}_${S}_?.jsonl
echo FINISHED $W $S $(zcat /content/res_${W}_$S.jsonl.gz | wc -l) >> /content/harness_${W}_$S.log
