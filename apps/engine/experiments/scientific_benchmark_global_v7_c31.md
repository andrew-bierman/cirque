{
  "nbformat": 4,
  "nbformat_minor": 5,
  "metadata": {
    "jupytext": {
      "notebook_metadata_filter": "-all",
      "cell_metadata_filter": "-all",
      "text_representation": {
        "extension": ".md",
        "format_name": "markdown"
      }
    },
    "kernelspec": {
      "name": "python3",
      "language": "python",
      "display_name": "Python 3 (ipykernel)"
    }
  },
  "cells": [
    {
      "id": "2259d74b",
      "cell_type": "markdown",
      "source": "# Cirque-3.1-Edge-Global (10-Winter ARCO-ERA5 v6) vs Cirque-3.0-Edge-Global\n\n- **Dataset `v6_10yr`**: `151,976` rows across `292` stations\n- **Best Seed**: `314` (cal pinball `1.66378`)\n- **Artifact Size**: `271.47 KB`\n- **Promote**: `False`\n\n| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |\n| --- | --- | ---: | ---: | ---: |\n| v4 (n=11,886) | Cirque-3.0-Edge-Global | 3.31 | 4.97 | 80.9% |\n| v4 (n=11,886) | Cirque-3.1-Edge-Global | 3.32 | 4.97 | 81.0% |\n| v5 (n=15,074) | Cirque-3.0-Edge-Global | 3.15 | 4.75 | 81.6% |\n| v5 (n=15,074) | Cirque-3.1-Edge-Global | 3.14 | 4.74 | 81.3% |\n| v6 (n=15,074) | Cirque-3.0-Edge-Global | 3.15 | 4.75 | 81.6% |\n| v6 (n=15,074) | Cirque-3.1-Edge-Global | 3.14 | 4.74 | 81.3% |",
      "metadata": {}
    }
  ]
}