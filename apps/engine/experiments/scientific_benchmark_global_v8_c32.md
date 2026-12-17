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
      "id": "b7c250a0",
      "cell_type": "markdown",
      "source": "# Cirque-3.2-Edge-Global (3-Family Teacher on 10-Winter v6) vs Cirque-3.0-Edge-Global\n\n- **Dataset `v6_10yr`**: `151,976` rows across `292` stations\n- **Best Seed**: `208` (cal pinball `1.66127`)\n- **Artifact Size**: `271.06 KB`\n- **Promote Gate**: `HOLD`\n\n| Benchmark | Model | CRPS (cm) | MAE (cm) | 80% Cov |\n| --- | --- | ---: | ---: | ---: |\n| v4 (n=11,886) | Cirque-3.0-Edge-Global | 3.3147 | 4.9749 | 80.9% |\n| v4 (n=11,886) | Cirque-3.2-Edge-Global | 3.3148 | 4.9713 | 81.2% |\n| v5 (n=15,074) | Cirque-3.0-Edge-Global | 3.1465 | 4.7508 | 81.6% |\n| v5 (n=15,074) | Cirque-3.2-Edge-Global | 3.1429 | 4.7459 | 81.4% |\n| v6 (n=15,074) | Cirque-3.0-Edge-Global | 3.1465 | 4.7508 | 81.6% |\n| v6 (n=15,074) | Cirque-3.2-Edge-Global | 3.1429 | 4.7459 | 81.4% |",
      "metadata": {}
    }
  ]
}