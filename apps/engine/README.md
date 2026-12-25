# Cirque Engine

Python 3.12+ + `uv` ML & mountain snow forecasting engine for Cirque.

## Setup

```bash
uv sync
```

## CLI

```bash
uv run cirque-engine --help
uv run cirque-engine train
uv run cirque-engine evaluate
uv run cirque-engine forecast alta
uv run cirque-engine publish --offline
```

## Colab notebooks

GPU experiments live in [`colab/`](colab/README.md). Notebook runs without a real data path
(`CIRQUE_ALTA_COLLINS_CSV`, `CIRQUE_CORPUS_PARQUET`) are synthetic smoke benchmarks: they write
`*.synthetic.json` weights that must never replace `artifacts/model_weights.json` or be uploaded
to R2. Always release the runtime afterwards (`colab stop --all && colab sessions` -> 0 active).

`tests/test_colab_notebooks.py` checks the notebooks offline on every `uv run pytest`: valid
nbformat 4 with cleared outputs, cells parse, `cirque_engine` imports/calls match the installed
package, pinned installs, seeds before training, no hard-coded `/content` or temp paths.
